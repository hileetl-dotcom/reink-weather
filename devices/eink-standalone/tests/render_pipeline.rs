use std::path::PathBuf;

use reink_standalone::model::{
    ConfidenceLevel, DateRange, LocationRef, SegmentSourceType, SummaryFocusDay, SummaryMode,
    SynthesizedForecastResponse, SynthesizedForecastSegment, SynthesizedForecastSummary,
    SynthesizedForecastSummaryFocus, SynthesizedPrecipitation, SynthesizedTemperature,
    WeatherCondition,
};
use reink_standalone::render::boot_guard_svg::{
    BootGuardRenderOptions, compute_boot_guard_hitboxes, render_boot_guard_svg,
};
use reink_standalone::render::weather_svg::{
    WeatherRenderOptions, consolidate_display_segments, render_weather_svg,
};
use reink_standalone::render::{
    DisplaySpec, FooterStatus, Orientation, load_fonts, render_boot_guard_png, render_weather_png,
};

fn bundled_font_paths() -> Vec<String> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("assets")
        .join("fonts");
    vec![
        root.join("NotoSansCJKtc-Subset-Medium.otf")
            .display()
            .to_string(),
        root.join("NotoSansCJKtc-Subset-Bold.otf")
            .display()
            .to_string(),
    ]
}

fn sample_forecast() -> SynthesizedForecastResponse {
    let loc = LocationRef {
        id: "tw-taipei-daan".to_string(),
        name: "臺北市大安區".to_string(),
        country_code: "TW".to_string(),
        county: "臺北市".to_string(),
        township: Some("大安區".to_string()),
        lat: Some(25.0264),
        lon: Some(121.5435),
    };

    SynthesizedForecastResponse {
        generated_at: "2026-12-14T21:15:00+08:00".to_string(),
        date_range: DateRange {
            start: "2026-12-14T21:00:00+08:00".to_string(),
            end: "2026-12-15T21:00:00+08:00".to_string(),
        },
        resolved_by: "default".to_string(),
        summary: SynthesizedForecastSummary {
            headline: "臺北市大安區｜16°–22°C｜有雨，最高降雨機率 60%".to_string(),
            location_label: "臺北市大安區".to_string(),
            temp_min_c: 16.0,
            temp_max_c: 22.0,
            apparent_temp_min_c: Some(15.0),
            apparent_temp_max_c: Some(21.0),
            max_rain_probability: 60,
            primary_condition: WeatherCondition::Rain,
            umbrella_recommended: true,
            advisories: vec![
                "明天白天有短暫雨，外出建議攜帶雨具。".to_string(),
                "早晚偏涼，建議洋蔥式穿搭。".to_string(),
            ],
            confidence: ConfidenceLevel::Medium,
            has_divergence: true,
            focus: Some(SynthesizedForecastSummaryFocus {
                mode: SummaryMode::SmartDay,
                target_day: SummaryFocusDay::Tomorrow,
                label: "明天重點".to_string(),
                start_time: "2026-12-15T06:00:00+08:00".to_string(),
                end_time: "2026-12-16T00:00:00+08:00".to_string(),
                excluded_overnight: true,
                segment_count: 6,
            }),
        },
        segments: vec![
            SynthesizedForecastSegment {
                location: loc.clone(),
                source_type: SegmentSourceType::Default,
                matched_event_title: None,
                start_time: "2026-12-14T21:00:00+08:00".to_string(),
                end_time: "2026-12-15T00:00:00+08:00".to_string(),
                sources: vec!["cwa".to_string(), "open-meteo".to_string()],
                source_details: Vec::new(),
                temperature: SynthesizedTemperature {
                    min_c: 17.0,
                    max_c: 19.0,
                    apparent_c: Some(17.0),
                    spread_min_max_c: None,
                },
                precipitation: SynthesizedPrecipitation {
                    probability: 20,
                    probability_spread: None,
                },
                condition: WeatherCondition::Cloudy,
                weather_text: "多雲時陰".to_string(),
                confidence: ConfidenceLevel::High,
            },
            // Overnight slot 1 (00:00-03:00) -> should merge with 03:00-06:00
            SynthesizedForecastSegment {
                location: loc.clone(),
                source_type: SegmentSourceType::Default,
                matched_event_title: None,
                start_time: "2026-12-15T00:00:00+08:00".to_string(),
                end_time: "2026-12-15T03:00:00+08:00".to_string(),
                sources: vec!["cwa".to_string()],
                source_details: Vec::new(),
                temperature: SynthesizedTemperature {
                    min_c: 16.0,
                    max_c: 17.0,
                    apparent_c: Some(15.5),
                    spread_min_max_c: None,
                },
                precipitation: SynthesizedPrecipitation {
                    probability: 10,
                    probability_spread: None,
                },
                condition: WeatherCondition::Cloudy,
                weather_text: "陰天".to_string(),
                confidence: ConfidenceLevel::High,
            },
            // Overnight slot 2 (03:00-06:00)
            SynthesizedForecastSegment {
                location: loc.clone(),
                source_type: SegmentSourceType::Default,
                matched_event_title: None,
                start_time: "2026-12-15T03:00:00+08:00".to_string(),
                end_time: "2026-12-15T06:00:00+08:00".to_string(),
                sources: vec!["cwa".to_string(), "open-meteo".to_string()],
                source_details: Vec::new(),
                temperature: SynthesizedTemperature {
                    min_c: 15.0,
                    max_c: 16.0,
                    apparent_c: Some(14.5),
                    spread_min_max_c: None,
                },
                precipitation: SynthesizedPrecipitation {
                    probability: 30,
                    probability_spread: None,
                },
                condition: WeatherCondition::Rain,
                weather_text: "短暫雨".to_string(),
                confidence: ConfidenceLevel::Medium,
            },
            // Daytime slot with low-confidence divergence warning
            SynthesizedForecastSegment {
                location: loc.clone(),
                source_type: SegmentSourceType::Default,
                matched_event_title: None,
                start_time: "2026-12-15T06:00:00+08:00".to_string(),
                end_time: "2026-12-15T09:00:00+08:00".to_string(),
                sources: vec!["cwa".to_string(), "open-meteo".to_string()],
                source_details: Vec::new(),
                temperature: SynthesizedTemperature {
                    min_c: 17.0,
                    max_c: 20.0,
                    apparent_c: Some(18.0),
                    spread_min_max_c: None,
                },
                precipitation: SynthesizedPrecipitation {
                    probability: 60,
                    probability_spread: Some([20, 65]),
                },
                condition: WeatherCondition::Rain,
                weather_text: "陰短暫雨".to_string(),
                confidence: ConfidenceLevel::Low,
            },
            SynthesizedForecastSegment {
                location: loc,
                source_type: SegmentSourceType::Default,
                matched_event_title: None,
                start_time: "2026-12-15T09:00:00+08:00".to_string(),
                end_time: "2026-12-15T12:00:00+08:00".to_string(),
                sources: vec!["cwa".to_string(), "open-meteo".to_string()],
                source_details: Vec::new(),
                temperature: SynthesizedTemperature {
                    min_c: 20.0,
                    max_c: 22.0,
                    apparent_c: Some(21.0),
                    spread_min_max_c: None,
                },
                precipitation: SynthesizedPrecipitation {
                    probability: 20,
                    probability_spread: None,
                },
                condition: WeatherCondition::PartlyCloudy,
                weather_text: "晴時多雲".to_string(),
                confidence: ConfidenceLevel::High,
            },
        ],
    }
}

#[test]
fn loads_bundled_tc_subset_fonts_and_rejects_missing_paths() {
    let fonts = load_fonts(&bundled_font_paths()).expect("bundled subset fonts should load");
    assert_eq!(fonts.loaded_faces, 2);
    assert!(
        fonts
            .families
            .iter()
            .any(|f| f.contains("Noto Sans CJK TC")),
        "expected Noto Sans CJK TC family, got {:?}",
        fonts.families
    );

    let err = load_fonts(&["/nonexistent/path/font.otf".to_string()])
        .expect_err("missing font paths must error");
    assert!(err.contains("No usable fonts loaded"));
}

#[test]
fn consolidates_adjacent_overnight_slots() {
    let forecast = sample_forecast();
    let consolidated = consolidate_display_segments(&forecast.segments, 480);
    assert_eq!(consolidated.len(), 4);
    assert!(!consolidated[0].is_overnight_merged);
    assert!(consolidated[1].is_overnight_merged);
    assert_eq!(consolidated[1].segment.start_time, "2026-12-15T00:00:00+08:00");
    assert_eq!(consolidated[1].segment.end_time, "2026-12-15T06:00:00+08:00");
    assert_eq!(consolidated[1].segment.temperature.min_c, 15.0);
    assert_eq!(consolidated[1].segment.temperature.max_c, 17.0);
    assert_eq!(consolidated[1].segment.precipitation.probability, 30);
    assert_eq!(consolidated[1].segment.condition, WeatherCondition::Rain);
}

#[test]
fn renders_weather_svg_and_png_for_clara_2e_orientations() {
    let fonts = load_fonts(&bundled_font_paths()).expect("bundled fonts");
    let forecast = sample_forecast();
    let clara_spec = DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None);

    // 1. Device-rotated landscape-right (1072x1448)
    let opts = WeatherRenderOptions {
        orientation: Orientation::LandscapeRight,
        preview: false,
        spec: clara_spec.clone(),
        font_family: fonts.css_font_family.clone(),
        footer: Some(FooterStatus {
            mode_label: Some("Standalone".to_string()),
            battery_level: Some(88),
            is_charging: Some(true),
            next_wake_at: Some("2026-12-15T07:00:00+08:00".to_string()),
            next_refresh_seconds: Some(3600),
        }),
        timezone_offset_minutes: 480,
    };
    let svg = render_weather_svg(&forecast, &opts);
    assert_eq!((svg.width, svg.height), (1072, 1448));
    assert!(svg.rotated_for_device);
    assert!(svg.svg.contains("rotate(90)"));
    assert!(svg.svg.contains("臺北市大安區"));
    assert!(svg.svg.contains("⚠ 分歧 20–65%"));
    assert!(svg.svg.contains("Standalone · 電量 88%（充電中） · 下次 07:00"));
    assert!(svg.svg.contains("深夜合併"));

    let rendered = render_weather_png(&forecast, opts, &fonts).expect("png render should succeed");
    assert_eq!((rendered.width, rendered.height), (1072, 1448));
    assert!(rendered.rotated_for_device);
    assert!(rendered.png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(
        rendered.png.len() > 20_000,
        "expected rich non-blank PNG, got {} bytes",
        rendered.png.len()
    );

    // 2. Preview landscape (1448x1072, not rotated)
    let preview_opts = WeatherRenderOptions {
        orientation: Orientation::LandscapeRight,
        preview: true,
        spec: clara_spec.clone(),
        font_family: fonts.css_font_family.clone(),
        footer: None,
        timezone_offset_minutes: 480,
    };
    let preview_png = render_weather_png(&forecast, preview_opts, &fonts).expect("preview png");
    assert_eq!((preview_png.width, preview_png.height), (1448, 1072));
    assert!(!preview_png.rotated_for_device);

    // 3. Portrait (1072x1448, not rotated)
    let portrait_opts = WeatherRenderOptions {
        orientation: Orientation::Portrait,
        preview: false,
        spec: clara_spec,
        font_family: fonts.css_font_family.clone(),
        footer: None,
        timezone_offset_minutes: 480,
    };
    let portrait_png = render_weather_png(&forecast, portrait_opts, &fonts).expect("portrait png");
    assert_eq!((portrait_png.width, portrait_png.height), (1072, 1448));
    assert!(!portrait_png.rotated_for_device);
}

#[test]
fn does_not_orphan_trailing_percent_in_headline_wrap() {
    let mut forecast = sample_forecast();
    forecast.summary.headline = "臺北市大安區｜18°C｜有雨，降雨機率 30%".to_string();
    let opts = WeatherRenderOptions::default();
    let svg = render_weather_svg(&forecast, &opts);
    assert!(
        svg.svg.contains(">臺北市大安區｜18°C｜有雨，降雨機率 30%</text>"),
        "expected headline to keep trailing 30% on the same line"
    );
    assert!(!svg.svg.contains(">%</text>"));
}

#[test]
fn renders_boot_guard_png_and_validates_framebuffer_hitboxes() {
    let fonts = load_fonts(&bundled_font_paths()).expect("bundled fonts");
    let clara_spec = DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None);

    let opts = BootGuardRenderOptions {
        orientation: Orientation::LandscapeRight,
        preview: false,
        spec: clara_spec.clone(),
        font_family: fonts.css_font_family.clone(),
        location_name: "臺北市大安區".to_string(),
        countdown_total_seconds: 30,
        countdown_remaining_seconds: 25,
        countdown_step_seconds: 5,
        restore_hold_seconds: 3,
        restore_hold_progress_seconds: 1.5,
        restore_flag_path: "/mnt/onboard/.kobo/reink-restore".to_string(),
        battery_level: Some(92),
        is_charging: Some(false),
    };

    let svg = render_boot_guard_svg(&opts);
    assert_eq!((svg.width, svg.height), (1072, 1448));
    assert!(svg.svg.contains("長按 3 秒退出並還原"));
    assert!(svg.svg.contains("立即進入天氣模式"));
    assert!(svg.svg.contains(".kobo/reink-restore"));
    assert!(svg.svg.contains("1.5 / 3.0 秒"));

    let rendered = render_boot_guard_png(opts, &fonts).expect("boot guard png");
    assert_eq!((rendered.width, rendered.height), (1072, 1448));
    assert!(rendered.png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(rendered.png.len() > 20_000);

    // Verify framebuffer hitboxes are in-bounds and non-overlapping for all orientations
    for orientation in [
        Orientation::LandscapeRight,
        Orientation::LandscapeLeft,
        Orientation::Portrait,
    ] {
        let hb = compute_boot_guard_hitboxes(&clara_spec, orientation, false);
        for btn in [hb.restore_button, hb.enter_now_button] {
            assert!(btn.x >= 0.0 && btn.y >= 0.0);
            assert!(btn.x + btn.width <= clara_spec.portrait_width as f64 + 0.5);
            assert!(btn.y + btn.height <= clara_spec.portrait_height as f64 + 0.5);
            assert!(btn.width > 150.0 && btn.height > 150.0);
        }
        let overlap_x = hb.restore_button.x < hb.enter_now_button.x + hb.enter_now_button.width
            && hb.enter_now_button.x < hb.restore_button.x + hb.restore_button.width;
        let overlap_y = hb.restore_button.y < hb.enter_now_button.y + hb.enter_now_button.height
            && hb.enter_now_button.y < hb.restore_button.y + hb.restore_button.height;
        assert!(
            !(overlap_x && overlap_y),
            "buttons must not overlap for {:?}",
            orientation
        );
    }
}
