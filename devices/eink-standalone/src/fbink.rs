use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use crate::config::DevicePlatform;

const KOBO_FRONTLIGHT_SYSFS: &str = "/sys/class/backlight/mxc_msp430.0/brightness";
const KOBO_WARMTH_SYSFS: &str = "/sys/class/leds/aw99703-bl_FL1/color";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeviceBatteryInfo {
    pub level: Option<u8>,
    pub is_charging: Option<bool>,
    pub usb_online: Option<bool>,
}

pub(crate) fn read_trimmed(path: &str) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

pub(crate) fn parse_online_flag(raw: Option<String>) -> Option<bool> {
    let trimmed = raw?.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    // Kobo Rohm bd71827-power PMIC reports "2" (not "1") when USB/AC is plugged in!
    if let Ok(val) = trimmed.parse::<i32>() {
        return Some(val > 0);
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "true" | "yes" | "online" => Some(true),
        "false" | "no" | "offline" => Some(false),
        _ => None,
    }
}

/// Best-effort read of Kobo / Linux power_supply sysfs battery telemetry.
/// Returns all `None` gracefully on macOS or environments without sysfs.
pub fn read_device_battery() -> DeviceBatteryInfo {
    let level = read_trimmed("/sys/class/power_supply/battery/capacity")
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|&v| v <= 100);

    let usb_online_raw = parse_online_flag(read_trimmed("/sys/class/power_supply/usb/online"));
    let ac_online_raw = parse_online_flag(read_trimmed("/sys/class/power_supply/ac/online"));
    let status = read_trimmed("/sys/class/power_supply/battery/status")
        .map(|s| s.to_ascii_lowercase());
    let any_power_online = match (usb_online_raw, ac_online_raw) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (Some(false), Some(false)) => {
            if status.as_deref() == Some("charging") {
                Some(true)
            } else {
                Some(false)
            }
        }
        _ => {
            if status.as_deref() == Some("charging") {
                Some(true)
            } else {
                usb_online_raw.or(ac_online_raw)
            }
        }
    };

    let is_charging = match status.as_deref() {
        Some("charging") => Some(true),
        Some("full") if any_power_online == Some(true) => Some(true),
        Some(s) if !s.is_empty() => Some(false),
        _ => None,
    };

    DeviceBatteryInfo {
        level,
        is_charging,
        usb_online: any_power_online,
    }
}

/// Best-effort frontlight and ComfortLight warmth control on Kobo sysfs.
/// Only writes when the user explicitly configured a non-null level.
pub fn apply_frontlight_if_configured(frontlight: Option<u8>, warmth: Option<u8>) {
    if let Some(level) = frontlight {
        let clamped = level.min(100);
        if Path::new(KOBO_FRONTLIGHT_SYSFS).exists() {
            let _ = fs::write(KOBO_FRONTLIGHT_SYSFS, format!("{clamped}\n"));
        }
    }
    if let Some(level) = warmth {
        let clamped = level.min(10);
        if Path::new(KOBO_WARMTH_SYSFS).exists() {
            let _ = fs::write(KOBO_WARMTH_SYSFS, format!("{clamped}\n"));
        }
    }
}

/// Invoke `FBInk` to paint a PNG image directly to the e-ink framebuffer (Kobo flags).
/// - `full_refresh = true`: `-q -c -f -g file=<path>` (clear + full GC16 flash, best for weather updates)
/// - `full_refresh = false`: `-q -g file=<path>` (fast partial/normal update, useful for countdown ticks)
pub fn refresh_screen_with_fbink(
    fbink_bin: &str,
    png_path: &Path,
    full_refresh: bool,
) -> Result<Duration, String> {
    refresh_screen_with_fbink_for_platform(fbink_bin, png_path, full_refresh, DevicePlatform::Kobo)
}

/// Build the platform-specific FBInk CLI argument list for painting a PNG image.
pub fn build_fbink_image_args(
    png_path: &Path,
    full_refresh: bool,
    platform: DevicePlatform,
) -> Vec<String> {
    let file_arg = format!("file={}", png_path.display());
    let mut args = vec!["-q".to_string()];
    if full_refresh {
        args.push("-c".to_string());
        args.push("-f".to_string());
    }
    if platform == DevicePlatform::Kindle {
        args.push("-a".to_string());
        if full_refresh {
            args.push("-W".to_string());
            args.push("GC16".to_string());
        }
    }
    args.push("-g".to_string());
    args.push(file_arg);
    args
}

/// Invoke `FBInk` with platform-appropriate flags to paint a PNG image to the framebuffer.
pub fn refresh_screen_with_fbink_for_platform(
    fbink_bin: &str,
    png_path: &Path,
    full_refresh: bool,
    platform: DevicePlatform,
) -> Result<Duration, String> {
    let bin_path = Path::new(fbink_bin);
    if !bin_path.exists() {
        return Err(format!(
            "FBInk binary not found at \"{fbink_bin}\". Verify device.fbinkBin in config.json."
        ));
    }

    let args = build_fbink_image_args(png_path, full_refresh, platform);
    let mut cmd = Command::new(bin_path);
    cmd.args(&args);

    let start = Instant::now();
    let output = cmd
        .output()
        .map_err(|err| format!("Failed to execute FBInk (\"{fbink_bin}\"): {err}"))?;
    let elapsed = start.elapsed();

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!(
            "FBInk exited with status {:?}{}",
            output.status.code(),
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }

    Ok(elapsed)
}

/// Read peak resident set size (`VmHWM`) in KiB from `/proc/self/status` on Linux.
/// Returns `None` on non-Linux hosts.
pub fn read_peak_rss_kb() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmHWM:") {
            let num = rest.split_whitespace().next()?;
            return num.parse::<u64>().ok();
        }
    }
    None
}

/// Best-effort centered full-screen ASCII status message via FBInk (for immediate restore feedback).
pub fn show_fbink_centered_message(fbink_bin: &str, message: &str) {
    show_fbink_centered_message_for_platform(fbink_bin, message, DevicePlatform::Kobo);
}

pub fn show_fbink_centered_message_for_platform(
    fbink_bin: &str,
    message: &str,
    platform: DevicePlatform,
) {
    let bin_path = Path::new(fbink_bin);
    if !bin_path.exists() {
        return;
    }
    let mut cmd = Command::new(bin_path);
    cmd.args(["-q", "-c", "-f", "-m", "-M"]);
    if platform == DevicePlatform::Kindle {
        cmd.arg("-p");
    }
    cmd.arg(message);
    let _ = cmd.output();
}

/// Best-effort single-line footer status via FBInk (non-clearing, fast partial update).
pub fn show_fbink_footer_message(fbink_bin: &str, message: &str) {
    show_fbink_footer_message_for_platform(fbink_bin, message, DevicePlatform::Kobo);
}

pub fn show_fbink_footer_message_for_platform(
    fbink_bin: &str,
    message: &str,
    platform: DevicePlatform,
) {
    let bin_path = Path::new(fbink_bin);
    if !bin_path.exists() {
        return;
    }
    let mut cmd = Command::new(bin_path);
    cmd.args(["-q", "-x", "1", "-y", "-1"]);
    if platform == DevicePlatform::Kindle {
        cmd.arg("-p");
    }
    cmd.arg(message);
    let _ = cmd.output();
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::config::DevicePlatform;

    use super::{build_fbink_image_args, parse_online_flag};

    #[test]
    fn parses_kobo_bd71827_power_online_values() {
        assert_eq!(parse_online_flag(Some("0".to_string())), Some(false));
        assert_eq!(parse_online_flag(Some("1".to_string())), Some(true));
        // Kobo Clara 2E bd71827-power PMIC outputs "2" when USB/AC is plugged in
        assert_eq!(parse_online_flag(Some("2".to_string())), Some(true));
        assert_eq!(parse_online_flag(Some(" 2\n".to_string())), Some(true));
        assert_eq!(parse_online_flag(None), None);
    }

    #[test]
    fn builds_platform_specific_fbink_image_args() {
        let png = Path::new("/tmp/weather.png");
        assert_eq!(
            build_fbink_image_args(png, true, DevicePlatform::Kobo),
            vec!["-q", "-c", "-f", "-g", "file=/tmp/weather.png"]
        );
        assert_eq!(
            build_fbink_image_args(png, true, DevicePlatform::Kindle),
            vec![
                "-q",
                "-c",
                "-f",
                "-a",
                "-W",
                "GC16",
                "-g",
                "file=/tmp/weather.png"
            ]
        );
        assert_eq!(
            build_fbink_image_args(png, false, DevicePlatform::Kindle),
            vec!["-q", "-a", "-g", "file=/tmp/weather.png"]
        );
    }
}
