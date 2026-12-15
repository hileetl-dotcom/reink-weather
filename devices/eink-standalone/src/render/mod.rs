pub mod boot_guard_svg;
pub mod icons;
pub mod weather_svg;

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use resvg::tiny_skia::{Color, Pixmap, Transform};
use resvg::usvg::{self, fontdb};

use crate::model::SynthesizedForecastResponse;
use crate::render::boot_guard_svg::{BootGuardRenderOptions, render_boot_guard_svg};
use crate::render::weather_svg::{DEFAULT_FONT_FAMILY, WeatherRenderOptions, render_weather_svg};

pub const BASE_PORTRAIT_WIDTH: u32 = 1236;
pub const BASE_PORTRAIT_HEIGHT: u32 = 1648;
pub const BASE_LANDSCAPE_WIDTH: u32 = 1648;
pub const BASE_LANDSCAPE_HEIGHT: u32 = 1236;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Orientation {
    LandscapeRight,
    LandscapeLeft,
    Portrait,
}

impl Orientation {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "landscape-right" => Ok(Self::LandscapeRight),
            "landscape-left" => Ok(Self::LandscapeLeft),
            "portrait" => Ok(Self::Portrait),
            other => Err(format!(
                "Unsupported orientation \"{other}\" (expected landscape-right, landscape-left, or portrait)"
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::LandscapeRight => "landscape-right",
            Self::LandscapeLeft => "landscape-left",
            Self::Portrait => "portrait",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplaySpec {
    pub profile_id: String,
    pub device_label: String,
    pub portrait_width: u32,
    pub portrait_height: u32,
    pub landscape_width: u32,
    pub landscape_height: u32,
}

impl DisplaySpec {
    pub fn from_dimensions(
        width: u32,
        height: u32,
        profile_id: &str,
        device_label: Option<&str>,
    ) -> Self {
        let portrait_width = width.min(height);
        let portrait_height = width.max(height);
        let label = device_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| default_device_label(profile_id));
        Self {
            profile_id: profile_id.to_string(),
            device_label: label,
            portrait_width,
            portrait_height,
            landscape_width: portrait_height,
            landscape_height: portrait_width,
        }
    }
}

fn default_device_label(profile_id: &str) -> String {
    match profile_id {
        "kobo-clara-2e" => "Kobo Clara 2E".to_string(),
        "kobo-libra-2" => "Kobo Libra 2".to_string(),
        "kindle-pw5" => "Kindle PW5".to_string(),
        "eink-6in-300" => "E-Ink 6\"".to_string(),
        "eink-8in-300" => "E-Ink 8\"".to_string(),
        other if !other.trim().is_empty() => other.to_string(),
        _ => "Standalone E-Ink".to_string(),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FooterStatus {
    pub mode_label: Option<String>,
    pub battery_level: Option<u8>,
    pub is_charging: Option<bool>,
    pub next_wake_at: Option<String>,
    pub next_refresh_seconds: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct RenderedSvg {
    pub svg: String,
    pub width: u32,
    pub height: u32,
    pub orientation: Orientation,
    pub rotated_for_device: bool,
}

#[derive(Debug, Clone)]
pub struct LoadedFonts {
    pub db: Arc<fontdb::Database>,
    pub loaded_faces: usize,
    pub families: Vec<String>,
    pub css_font_family: String,
    pub default_family: String,
}

#[derive(Debug, Clone)]
pub struct RenderedPng {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub orientation: Orientation,
    pub rotated_for_device: bool,
    pub loaded_font_faces: usize,
    pub loaded_families: Vec<String>,
}

pub fn escape_xml(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn build_fitted_transform(
    base_w: u32,
    base_h: u32,
    target_w: u32,
    target_h: u32,
) -> Option<String> {
    if base_w == target_w && base_h == target_h {
        return None;
    }
    let scale = (target_w as f64 / base_w as f64).min(target_h as f64 / base_h as f64);
    let offset_x = (target_w as f64 - base_w as f64 * scale) / 2.0;
    let offset_y = (target_h as f64 - base_h as f64 * scale) / 2.0;
    Some(format!(
        "translate({offset_x:.2}, {offset_y:.2}) scale({scale:.6})"
    ))
}

pub(crate) fn wrap_svg_for_device(
    body: String,
    spec: &DisplaySpec,
    orientation: Orientation,
    preview: bool,
    fit_transform: Option<String>,
) -> RenderedSvg {
    if orientation == Orientation::Portrait {
        let w = spec.portrait_width;
        let h = spec.portrait_height;
        let svg = match fit_transform {
            Some(fit) => format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
                 <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#FFFFFF\"/>\n\
                 <g transform=\"{fit}\">\n\
                 {body}\n\
                 </g>\n\
                 </svg>"
            ),
            None => format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
                 {body}\n\
                 </svg>"
            ),
        };
        return RenderedSvg {
            svg,
            width: w,
            height: h,
            orientation,
            rotated_for_device: false,
        };
    }

    if preview {
        let w = spec.landscape_width;
        let h = spec.landscape_height;
        let svg = match fit_transform {
            Some(fit) => format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
                 <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#FFFFFF\"/>\n\
                 <g transform=\"{fit}\">\n\
                 {body}\n\
                 </g>\n\
                 </svg>"
            ),
            None => format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
                 {body}\n\
                 </svg>"
            ),
        };
        return RenderedSvg {
            svg,
            width: w,
            height: h,
            orientation,
            rotated_for_device: false,
        };
    }

    let w = spec.portrait_width;
    let h = spec.portrait_height;
    let rotate_transform = match orientation {
        Orientation::LandscapeRight => format!("translate({w}, 0) rotate(90)"),
        Orientation::LandscapeLeft => format!("translate(0, {h}) rotate(-90)"),
        Orientation::Portrait => unreachable!(),
    };

    let svg = match fit_transform {
        Some(fit) => format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
             <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#FFFFFF\"/>\n\
             <g transform=\"{rotate_transform}\">\n\
             <g transform=\"{fit}\">\n\
             {body}\n\
             </g>\n\
             </g>\n\
             </svg>"
        ),
        None => format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">\n\
             <g transform=\"{rotate_transform}\">\n\
             {body}\n\
             </g>\n\
             </svg>"
        ),
    };

    RenderedSvg {
        svg,
        width: w,
        height: h,
        orientation,
        rotated_for_device: true,
    }
}

/// Load external `.ttf`/`.otf`/`.ttc` font files (or directories) configured in `device.fontPaths`.
/// Automatically discovers their family names so custom user sideloaded fonts work out-of-the-box.
pub fn load_fonts(font_paths: &[String]) -> Result<LoadedFonts, String> {
    let mut db = fontdb::Database::new();
    let mut tried: Vec<String> = Vec::new();
    let mut load_errors: Vec<String> = Vec::new();

    for raw_path in font_paths {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            continue;
        }
        tried.push(trimmed.to_string());
        let path = Path::new(trimmed);
        if !path.exists() {
            continue;
        }
        if path.is_dir() {
            match fs::read_dir(path) {
                Ok(entries) => {
                    let mut files: Vec<_> = entries
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| {
                            p.is_file()
                                && p.extension()
                                    .and_then(|e| e.to_str())
                                    .is_some_and(|ext| {
                                        matches!(
                                            ext.to_ascii_lowercase().as_str(),
                                            "ttf" | "otf" | "ttc" | "otc"
                                        )
                                    })
                        })
                        .collect();
                    files.sort();
                    for file in files {
                        match fs::read(&file) {
                            Ok(bytes) => db.load_font_data(bytes),
                            Err(err) => {
                                load_errors.push(format!("{}: {err}", file.display()));
                            }
                        }
                    }
                }
                Err(err) => load_errors.push(format!("{trimmed}: {err}")),
            }
        } else {
            match fs::read(path) {
                Ok(bytes) => db.load_font_data(bytes),
                Err(err) => load_errors.push(format!("{trimmed}: {err}")),
            }
        }
    }

    let loaded_faces = db.len();
    if loaded_faces == 0 {
        let mut msg = format!(
            "No usable fonts loaded from fontPaths: [{}]",
            tried.join(", ")
        );
        if !load_errors.is_empty() {
            msg.push_str(&format!(" (errors: {})", load_errors.join("; ")));
        }
        return Err(msg);
    }

    let mut seen = HashSet::new();
    let mut families = Vec::new();
    for face in db.faces() {
        for (name, _) in &face.families {
            if seen.insert(name.clone()) {
                families.push(name.clone());
            }
        }
    }

    let default_family = families
        .first()
        .cloned()
        .unwrap_or_else(|| "Noto Sans CJK TC".to_string());
    db.set_sans_serif_family(&default_family);

    let css_font_family = if families.is_empty() {
        DEFAULT_FONT_FAMILY.to_string()
    } else {
        let mut quoted: Vec<String> = families
            .iter()
            .map(|f| format!("'{}'", f.replace('\'', "")))
            .collect();
        quoted.push("sans-serif".to_string());
        quoted.join(", ")
    };

    Ok(LoadedFonts {
        db: Arc::new(db),
        loaded_faces,
        families,
        css_font_family,
        default_family,
    })
}

/// Rasterize an SVG document into an opaque white-background PNG via pure-Rust `resvg` + `tiny-skia`.
pub fn render_svg_to_png(svg: &str, fonts: &LoadedFonts) -> Result<(Vec<u8>, u32, u32), String> {
    let options = usvg::Options {
        font_family: fonts.default_family.clone(),
        fontdb: Arc::clone(&fonts.db),
        ..usvg::Options::default()
    };

    let tree = usvg::Tree::from_str(svg, &options)
        .map_err(|err| format!("Failed to parse rendered SVG with usvg: {err}"))?;

    let size = tree.size().to_int_size();
    let width = size.width();
    let height = size.height();

    let mut pixmap = Pixmap::new(width, height)
        .ok_or_else(|| format!("Failed to allocate pixmap ({width}x{height})"))?;
    pixmap.fill(Color::WHITE);

    resvg::render(&tree, Transform::default(), &mut pixmap.as_mut());

    let png = pixmap
        .encode_png()
        .map_err(|err| format!("Failed to encode PNG: {err}"))?;

    Ok((png, width, height))
}

pub fn render_weather_png(
    forecast: &SynthesizedForecastResponse,
    mut options: WeatherRenderOptions,
    fonts: &LoadedFonts,
) -> Result<RenderedPng, String> {
    options.font_family = fonts.css_font_family.clone();
    let rendered_svg = render_weather_svg(forecast, &options);
    let (png, width, height) = render_svg_to_png(&rendered_svg.svg, fonts)?;
    Ok(RenderedPng {
        png,
        width,
        height,
        orientation: rendered_svg.orientation,
        rotated_for_device: rendered_svg.rotated_for_device,
        loaded_font_faces: fonts.loaded_faces,
        loaded_families: fonts.families.clone(),
    })
}

pub fn render_boot_guard_png(
    mut options: BootGuardRenderOptions,
    fonts: &LoadedFonts,
) -> Result<RenderedPng, String> {
    options.font_family = fonts.css_font_family.clone();
    let rendered_svg = render_boot_guard_svg(&options);
    let (png, width, height) = render_svg_to_png(&rendered_svg.svg, fonts)?;
    Ok(RenderedPng {
        png,
        width,
        height,
        orientation: rendered_svg.orientation,
        rotated_for_device: rendered_svg.rotated_for_device,
        loaded_font_faces: fonts.loaded_faces,
        loaded_families: fonts.families.clone(),
    })
}
