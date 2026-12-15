use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use reink_standalone::config::StandaloneConfig;
use reink_standalone::evdev::{
    ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_SLOT, ABS_MT_TRACKING_ID, ABS_X, ABS_Y, BTN_TOUCH,
    BootGuardTouchMachine, EV_ABS, EV_KEY, EV_SYN, InputEvent, SYN_REPORT, TouchCalibration,
    TouchDecision,
};
use reink_standalone::kobo::{
    AgentLogger, install_udev_autostart, perform_safe_restore, render_udev_boot_script,
    render_udev_rule,
};
use reink_standalone::render::boot_guard_svg::compute_boot_guard_hitboxes;
use reink_standalone::render::{DisplaySpec, Orientation};

fn unique_tmp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("time")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("reink-lifecycle-test-{tag}-{nanos}"));
    fs::create_dir_all(&dir).expect("create tmp dir");
    dir
}

fn clara_calibration() -> TouchCalibration {
    TouchCalibration {
        fb_width: 1072,
        fb_height: 1448,
        raw_min_x: 0,
        raw_max_x: 1447,
        raw_min_y: 0,
        raw_max_y: 1071,
        swap_axes: true,
        mirror_x: true,
        mirror_y: false,
    }
}

fn fb_to_clara_raw(fb_x: f64, fb_y: f64) -> (i32, i32) {
    let raw_x = fb_y.round() as i32;
    let raw_y = (1071.0 - fb_x).round() as i32;
    (raw_x, raw_y)
}

fn mt_events(slot: i32, tid: i32, x: Option<i32>, y: Option<i32>) -> Vec<InputEvent> {
    let mut evs = vec![
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_MT_SLOT,
            value: slot,
        },
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_MT_TRACKING_ID,
            value: tid,
        },
    ];
    if let Some(rx) = x {
        evs.push(InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_MT_POSITION_X,
            value: rx,
        });
    }
    if let Some(ry) = y {
        evs.push(InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_MT_POSITION_Y,
            value: ry,
        });
    }
    evs.push(InputEvent {
        timestamp_us: 0,
        ev_type: EV_SYN,
        code: SYN_REPORT,
        value: 0,
    });
    evs
}

#[test]
fn boot_guard_touch_machine_works_across_all_orientations_with_ghost_noise() {
    let spec = DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None);
    let cal = clara_calibration();

    for orientation in [
        Orientation::LandscapeRight,
        Orientation::LandscapeLeft,
        Orientation::Portrait,
    ] {
        let hitboxes = compute_boot_guard_hitboxes(&spec, orientation, false);
        let mut machine = BootGuardTouchMachine::new(cal, hitboxes, 3, 150);

        // Center of restore button
        let rc_x = hitboxes.restore_button.x + hitboxes.restore_button.width / 2.0;
        let rc_y = hitboxes.restore_button.y + hitboxes.restore_button.height / 2.0;
        let (r_raw_x, r_raw_y) = fb_to_clara_raw(rc_x, rc_y);

        // Start genuine hold on slot 0 while ghost noise fires on slot 1 outside the button
        for ev in mt_events(0, 100, Some(r_raw_x), Some(r_raw_y)) {
            assert_eq!(machine.process_event(ev, 5000), TouchDecision::None);
        }
        let (ghost_x, ghost_y) = fb_to_clara_raw(10.0, 10.0);
        for ev in mt_events(1, 101, Some(ghost_x), Some(ghost_y)) {
            assert_eq!(machine.process_event(ev, 6000), TouchDecision::None);
        }
        for ev in mt_events(1, -1, None, None) {
            assert_eq!(machine.process_event(ev, 6050), TouchDecision::None);
        }

        // Slot 0 hold must survive unrelated ghost noise on slot 1 and trigger at +3000ms
        assert!(machine.is_holding_restore());
        assert_eq!(machine.tick(7950), TouchDecision::None);
        assert_eq!(
            machine.tick(8000),
            TouchDecision::RestoreTriggered,
            "restore hold failed for orientation {:?}",
            orientation
        );

        // Fresh machine: sustained 500ms hold on EnterNow triggers even before lift
        let mut machine2 = BootGuardTouchMachine::new(cal, hitboxes, 3, 150);
        let ec_x = hitboxes.enter_now_button.x + hitboxes.enter_now_button.width / 2.0;
        let ec_y = hitboxes.enter_now_button.y + hitboxes.enter_now_button.height / 2.0;
        let (e_raw_x, e_raw_y) = fb_to_clara_raw(ec_x, ec_y);

        for ev in mt_events(0, 200, Some(e_raw_x), Some(e_raw_y)) {
            assert_eq!(machine2.process_event(ev, 1000), TouchDecision::None);
        }
        assert_eq!(machine2.tick(1450), TouchDecision::None);
        assert_eq!(
            machine2.tick(1500),
            TouchDecision::EnterNowTriggered,
            "enter-now hold failed for orientation {:?}",
            orientation
        );
    }
}

#[test]
fn single_touch_protocol_fallback_works_for_legacy_devices() {
    let spec = DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None);
    let hitboxes = compute_boot_guard_hitboxes(&spec, Orientation::LandscapeRight, false);
    let cal = clara_calibration();
    let mut machine = BootGuardTouchMachine::new(cal, hitboxes, 3, 150);

    let rc_x = hitboxes.restore_button.x + hitboxes.restore_button.width / 2.0;
    let rc_y = hitboxes.restore_button.y + hitboxes.restore_button.height / 2.0;
    let (raw_x, raw_y) = fb_to_clara_raw(rc_x, rc_y);

    let down_events = [
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_X,
            value: raw_x,
        },
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_ABS,
            code: ABS_Y,
            value: raw_y,
        },
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_KEY,
            code: BTN_TOUCH,
            value: 1,
        },
        InputEvent {
            timestamp_us: 0,
            ev_type: EV_SYN,
            code: SYN_REPORT,
            value: 0,
        },
    ];
    for ev in down_events {
        assert_eq!(machine.process_event(ev, 1000), TouchDecision::None);
    }
    assert!(machine.is_holding_restore());
    assert_eq!(machine.tick(4000), TouchDecision::RestoreTriggered);
}

#[test]
fn safe_restore_removes_udev_rule_wipes_key_and_clears_escape_flag() {
    let dir = unique_tmp_dir("safe-restore");
    let cfg_path = dir.join("config.json");
    let udev_path = dir.join("99-reink-standalone.rules");
    let script_path = dir.join("reink-standalone-boot.sh");
    let flag_path = dir.join("reink-restore");
    let log_path = dir.join("standalone.log");
    let bin_path = dir.join("reink-standalone");

    let secret = "CWA-DEMO-SECRET-XYZ-42";
    let mut cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
        .expect("example config");
    cfg.providers.cwa.api_key = secret.to_string();
    cfg.boot_guard.restore_flag_path = flag_path.display().to_string();
    cfg.boot_guard.udev_rule_path = udev_path.display().to_string();
    cfg.boot_guard.boot_script_path = script_path.display().to_string();

    fs::write(
        &cfg_path,
        serde_json::to_string_pretty(&cfg).expect("serialize"),
    )
    .expect("write config");
    fs::write(&flag_path, "restore").expect("write escape flag");
    install_udev_autostart(
        &udev_path,
        &script_path,
        &bin_path,
        &cfg_path,
        &cfg.boot_guard.restore_flag_path,
    )
    .expect("install udev");

    let logger = AgentLogger::new(Some(log_path.clone()), Some(secret.to_string()), 480, false);
    let report = perform_safe_restore(
        &cfg_path,
        Some(&cfg),
        "boot_guard_long_press",
        false,
        true,
        None,
        &logger,
    );

    assert!(report.udev_rule_removed);
    assert!(report.cwa_api_key_wiped);
    assert!(report.restore_flag_removed);
    assert!(!udev_path.exists());
    assert!(!flag_path.exists());

    let scrubbed_cfg = fs::read_to_string(&cfg_path).expect("read scrubbed config");
    assert!(!scrubbed_cfg.contains(secret));
    let parsed_after = StandaloneConfig::parse_json(&scrubbed_cfg).expect("still valid JSON");
    assert!(parsed_after.providers.cwa.api_key.is_empty());

    let log_text = fs::read_to_string(&log_path).expect("read log");
    assert!(!log_text.contains(secret));
    assert!(log_text.contains("SAFE RESTORE COMPLETE"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn checked_in_udev_assets_match_generated_templates() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("udev");
    let checked_rule = fs::read_to_string(root.join("99-reink-standalone.rules"))
        .expect("checked-in udev rule");
    let checked_script = fs::read_to_string(root.join("reink-standalone-boot.sh"))
        .expect("checked-in boot script");

    assert_eq!(
        checked_rule,
        render_udev_rule("/usr/local/reink-weather/bin/reink-standalone-boot.sh")
    );
    assert_eq!(
        checked_script,
        render_udev_boot_script(
            "/usr/local/reink-weather/bin/reink-standalone",
            "/mnt/onboard/.adds/reink-weather/config.json",
            "/mnt/onboard/.kobo/reink-restore",
            "/etc/udev/rules.d/99-reink-standalone.rules",
        )
    );
}

#[test]
fn trial_mode_clamps_sleep_against_wall_clock_deadline() {
    use chrono::{Duration, TimeZone, Utc};
    use reink_standalone::daemon::compute_clamped_sleep_seconds;

    let started = Utc.with_ymd_and_hms(2026, 12, 14, 12, 0, 0).unwrap();

    // Unlimited duration preserves planned sleep (min 15s)
    assert_eq!(
        compute_clamped_sleep_seconds(1800, started, started + Duration::seconds(100), None),
        Some(1800)
    );
    assert_eq!(
        compute_clamped_sleep_seconds(5, started, started + Duration::seconds(10), None),
        Some(15)
    );

    // 10-minute trial (600s): 520s elapsed => 80s remaining => clamps 300s down to 80s
    assert_eq!(
        compute_clamped_sleep_seconds(300, started, started + Duration::seconds(520), Some(600)),
        Some(80)
    );

    // Within 4s of deadline => returns None so daemon restores immediately
    assert_eq!(
        compute_clamped_sleep_seconds(60, started, started + Duration::seconds(596), Some(600)),
        None
    );

    // Past deadline => returns None
    assert_eq!(
        compute_clamped_sleep_seconds(60, started, started + Duration::seconds(650), Some(600)),
        None
    );
}

#[test]
fn trial_report_round_trips_as_camel_case_json() {
    use reink_standalone::daemon::{TrialReport, write_trial_report};

    let dir = std::env::temp_dir().join(format!(
        "reink-trial-report-test-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    let report_path = dir.join("trial-result.json");

    let report = TrialReport {
        status: "passed".to_string(),
        passed: true,
        started_at: "2026-12-14T12:00:00Z".to_string(),
        finished_at: Some("2026-12-14T12:02:15Z".to_string()),
        cycles_completed: 2,
        cycles_succeeded: 2,
        cycles_target: Some(2),
        max_duration_seconds: Some(600),
        rtc_mem_sleep_count: 1,
        wifi_reconnect_seconds: vec![0, 8],
        peak_rss_kb: Some(20120),
        exit_reason: "max_cycles".to_string(),
        last_error: None,
        restored: true,
        profile_id: "kobo-clara-2e".to_string(),
    };

    write_trial_report(&report_path, &report).expect("write trial report");
    let raw = fs::read_to_string(&report_path).expect("read trial report");
    assert!(raw.contains("\"cyclesCompleted\": 2"));
    assert!(raw.contains("\"rtcMemSleepCount\": 1"));
    assert!(raw.contains("\"maxDurationSeconds\": 600"));
    let parsed: TrialReport = serde_json::from_str(&raw).expect("parse trial report");
    assert_eq!(parsed, report);

    let _ = fs::remove_dir_all(&dir);
}

static RELOAD_SIGNAL_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[test]
fn kindle_example_config_and_hot_reload_in_place_work_safely() {
    let _guard = RELOAD_SIGNAL_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    reink_standalone::kobo::reset_reload_flag();

    use reink_standalone::config::DevicePlatform;
    use reink_standalone::daemon::reload_config_in_place;
    use reink_standalone::platform::ConfigReloadWatcher;

    let dir = unique_tmp_dir("kindle-hot-reload");
    let cfg_path = dir.join("config.json");
    let log_path = dir.join("standalone.log");

    let initial_raw = include_str!("../config.kindle.example.json");
    fs::write(&cfg_path, initial_raw).expect("write kindle example config");

    let mut cfg = StandaloneConfig::load_from_path(&cfg_path).expect("load kindle config");
    assert_eq!(cfg.device.effective_platform(), DevicePlatform::Kindle);
    assert!(!cfg.device.effective_platform().supports_autostart());
    assert_eq!(cfg.device.width, 1236);
    assert_eq!(cfg.device.height, 1648);
    assert!(cfg.sync.reload_on_config_change);

    let mut spec = DisplaySpec::from_dimensions(cfg.device.width, cfg.device.height, &cfg.device.profile_id, None);
    let mut orientation = Orientation::parse(&cfg.device.orientation).expect("orientation");
    let mut watcher = ConfigReloadWatcher::new(cfg_path.clone(), None, true);
    let logger = AgentLogger::new(Some(log_path), None, 480, false);

    // 1. Update location + orientation + scheduleFile and hot-reload
    let mut updated = cfg.clone();
    updated.location.id = "tw-hsinchu-east".to_string();
    updated.location.name = "新竹市東區".to_string();
    updated.device.orientation = "portrait".to_string();
    updated.sync.schedule_file = Some(dir.join("schedule.json").display().to_string());
    fs::write(&cfg_path, serde_json::to_string_pretty(&updated).expect("serialize"))
        .expect("write updated config");

    assert_eq!(watcher.check_reload_trigger().as_deref(), Some("config_modified"));
    assert!(reload_config_in_place(
        &cfg_path,
        &mut cfg,
        &mut spec,
        &mut orientation,
        false,
        &mut watcher,
        "config_modified",
        &logger,
    ));
    assert_eq!(cfg.location.id, "tw-hsinchu-east");
    assert_eq!(orientation, Orientation::Portrait);
    assert!(cfg.sync.schedule_file.is_some());

    // 2. Corrupt config.json temporarily => reload fails safely without clobbering active config
    fs::write(&cfg_path, "{ invalid json").expect("write broken config");
    assert!(!reload_config_in_place(
        &cfg_path,
        &mut cfg,
        &mut spec,
        &mut orientation,
        false,
        &mut watcher,
        "sighup",
        &logger,
    ));
    assert_eq!(cfg.location.id, "tw-hsinchu-east");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sleep_loop_interrupts_promptly_on_usb_awake_reload_trigger() {
    let _guard = RELOAD_SIGNAL_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    use reink_standalone::config::DevicePlatform;
    use reink_standalone::fbink::DeviceBatteryInfo;
    use reink_standalone::kobo::{request_reload, reset_reload_flag, reset_termination_flag};
    use reink_standalone::platform::{
        ConfigReloadWatcher, PlatformBackend, PlatformSleepOutcome, sleep_until_next_with_platform,
    };

    struct MockUsbAwakeKindle;
    impl PlatformBackend for MockUsbAwakeKindle {
        fn platform(&self) -> DevicePlatform {
            DevicePlatform::Kindle
        }
        fn supports_fbink_env_probe(&self) -> bool {
            false
        }
        fn read_battery(&self) -> DeviceBatteryInfo {
            DeviceBatteryInfo {
                level: Some(95),
                is_charging: Some(true),
                usb_online: Some(true),
            }
        }
        fn apply_frontlight(&self, _frontlight: Option<u8>, _warmth: Option<u8>) {}
        fn stop_native_ui(&mut self, _keep_gui: bool, _logger: &AgentLogger) {}
        fn restore_native_ui(&mut self, _fbink_bin: &str, _banner: &str, _logger: &AgentLogger) -> bool {
            true
        }
        fn is_native_ui_running(&self) -> bool {
            false
        }
        fn is_wifi_powered_off(&self) -> bool {
            false
        }
        fn wifi_power_off(&mut self, _logger: &AgentLogger) {}
        fn wifi_power_on(&mut self, _logger: &AgentLogger) {}
        fn ensure_wifi_connected(&mut self, _timeout_secs: u64, _logger: &AgentLogger) -> Result<u64, String> {
            Ok(0)
        }
        fn disable_autostart(
            &self,
            _config: Option<&StandaloneConfig>,
            _logger: &AgentLogger,
        ) -> Result<bool, String> {
            Ok(false)
        }
    }

    reset_termination_flag();
    reset_reload_flag();

    let dir = unique_tmp_dir("sleep-reload");
    let cfg_path = dir.join("config.json");
    let flag_path = dir.join("reink-restore");
    let stop_path = dir.join("STOP");
    let log_path = dir.join("standalone.log");
    fs::write(&cfg_path, "{}").expect("write dummy cfg");

    let mut watcher = ConfigReloadWatcher::new(cfg_path, None, true);
    let mut backend = MockUsbAwakeKindle;
    let logger = AgentLogger::new(Some(log_path), None, 480, false);

    request_reload();
    let outcome = sleep_until_next_with_platform(
        20,
        &mut backend,
        &flag_path,
        &stop_path,
        &mut watcher,
        false,
        &logger,
    );

    assert!(matches!(
        outcome,
        PlatformSleepOutcome::ReloadRequested { slept_seconds, ref reason }
            if reason == "sighup" && slept_seconds < 5
    ));

    let _ = fs::remove_dir_all(&dir);
}
