use crate::render::icons::{render_enter_now_icon, render_restore_icon};
use crate::render::{
    BASE_LANDSCAPE_HEIGHT, BASE_LANDSCAPE_WIDTH, BASE_PORTRAIT_HEIGHT, BASE_PORTRAIT_WIDTH,
    DisplaySpec, Orientation, RenderedSvg, build_fitted_transform, escape_xml,
    wrap_svg_for_device,
};
use crate::render::weather_svg::{DEFAULT_FONT_FAMILY, truncate_text};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CanvasRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl CanvasRect {
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px <= self.x + self.width && py >= self.y && py <= self.y + self.height
    }
}

/// Deterministic touch hitboxes in physical framebuffer coordinates (`0..width`, `0..height`)
/// for Slice 3 `evdev` touch event hit-testing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BootGuardHitboxes {
    pub restore_button: CanvasRect,
    pub enter_now_button: CanvasRect,
}

// Logical button rects in landscape base canvas (1648x1236)
const LANDSCAPE_RESTORE_BTN: CanvasRect = CanvasRect::new(56.0, 740.0, 748.0, 320.0);
const LANDSCAPE_ENTER_BTN: CanvasRect = CanvasRect::new(844.0, 740.0, 748.0, 320.0);

// Logical button rects in portrait base canvas (1236x1648)
const PORTRAIT_RESTORE_BTN: CanvasRect = CanvasRect::new(56.0, 880.0, 1124.0, 270.0);
const PORTRAIT_ENTER_BTN: CanvasRect = CanvasRect::new(56.0, 1184.0, 1124.0, 270.0);

#[derive(Debug, Clone)]
pub struct BootGuardRenderOptions {
    pub orientation: Orientation,
    pub preview: bool,
    pub spec: DisplaySpec,
    pub font_family: String,
    pub location_name: String,
    pub countdown_total_seconds: u32,
    pub countdown_remaining_seconds: u32,
    pub countdown_step_seconds: u32,
    pub restore_hold_seconds: u32,
    /// Optional active hold progress (0.0..=restore_hold_seconds) when user is pressing the restore button.
    pub restore_hold_progress_seconds: f64,
    pub restore_flag_path: String,
    pub battery_level: Option<u8>,
    pub is_charging: Option<bool>,
}

impl Default for BootGuardRenderOptions {
    fn default() -> Self {
        Self {
            orientation: Orientation::LandscapeRight,
            preview: false,
            spec: DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None),
            font_family: DEFAULT_FONT_FAMILY.to_string(),
            location_name: "臺北市大安區".to_string(),
            countdown_total_seconds: 30,
            countdown_remaining_seconds: 30,
            countdown_step_seconds: 5,
            restore_hold_seconds: 3,
            restore_hold_progress_seconds: 0.0,
            restore_flag_path: "/mnt/onboard/.kobo/reink-restore".to_string(),
            battery_level: None,
            is_charging: None,
        }
    }
}

fn map_base_rect_to_framebuffer(
    rect: CanvasRect,
    base_w: u32,
    base_h: u32,
    spec: &DisplaySpec,
    orientation: Orientation,
    preview: bool,
) -> CanvasRect {
    let (target_w, target_h) = if orientation == Orientation::Portrait {
        (spec.portrait_width as f64, spec.portrait_height as f64)
    } else {
        (spec.landscape_width as f64, spec.landscape_height as f64)
    };
    let bw = base_w as f64;
    let bh = base_h as f64;
    let scale = (target_w / bw).min(target_h / bh);
    let offset_x = (target_w - bw * scale) / 2.0;
    let offset_y = (target_h - bh * scale) / 2.0;

    let x0 = rect.x * scale + offset_x;
    let y0 = rect.y * scale + offset_y;
    let x1 = (rect.x + rect.width) * scale + offset_x;
    let y1 = (rect.y + rect.height) * scale + offset_y;

    if preview || orientation == Orientation::Portrait {
        return CanvasRect::new(x0, y0, x1 - x0, y1 - y0);
    }

    match orientation {
        Orientation::LandscapeRight => {
            // translate(portrait_w, 0) rotate(90): (tx, ty) -> (portrait_w - ty, tx)
            let pw = spec.portrait_width as f64;
            CanvasRect::new(pw - y1, x0, y1 - y0, x1 - x0)
        }
        Orientation::LandscapeLeft => {
            // translate(0, portrait_h) rotate(-90): (tx, ty) -> (ty, portrait_h - tx)
            let ph = spec.portrait_height as f64;
            CanvasRect::new(y0, ph - x1, y1 - y0, x1 - x0)
        }
        Orientation::Portrait => CanvasRect::new(x0, y0, x1 - x0, y1 - y0),
    }
}

/// Compute exact touch hitboxes in physical framebuffer coordinates (or preview coords when `preview=true`).
pub fn compute_boot_guard_hitboxes(
    spec: &DisplaySpec,
    orientation: Orientation,
    preview: bool,
) -> BootGuardHitboxes {
    if orientation == Orientation::Portrait {
        BootGuardHitboxes {
            restore_button: map_base_rect_to_framebuffer(
                PORTRAIT_RESTORE_BTN,
                BASE_PORTRAIT_WIDTH,
                BASE_PORTRAIT_HEIGHT,
                spec,
                orientation,
                preview,
            ),
            enter_now_button: map_base_rect_to_framebuffer(
                PORTRAIT_ENTER_BTN,
                BASE_PORTRAIT_WIDTH,
                BASE_PORTRAIT_HEIGHT,
                spec,
                orientation,
                preview,
            ),
        }
    } else {
        BootGuardHitboxes {
            restore_button: map_base_rect_to_framebuffer(
                LANDSCAPE_RESTORE_BTN,
                BASE_LANDSCAPE_WIDTH,
                BASE_LANDSCAPE_HEIGHT,
                spec,
                orientation,
                preview,
            ),
            enter_now_button: map_base_rect_to_framebuffer(
                LANDSCAPE_ENTER_BTN,
                BASE_LANDSCAPE_WIDTH,
                BASE_LANDSCAPE_HEIGHT,
                spec,
                orientation,
                preview,
            ),
        }
    }
}

fn format_short_escape_flag(path: &str) -> String {
    if let Some(idx) = path.find(".kobo/") {
        path[idx..].to_string()
    } else {
        path.to_string()
    }
}

fn format_battery_tag(level: Option<u8>, is_charging: Option<bool>) -> Option<String> {
    let pct = level?;
    if is_charging == Some(true) {
        Some(format!("電量 {pct}%（充電中）"))
    } else {
        Some(format!("電量 {pct}%"))
    }
}

fn render_landscape_boot_guard(opts: &BootGuardRenderOptions) -> String {
    let w = BASE_LANDSCAPE_WIDTH;
    let h = BASE_LANDSCAPE_HEIGHT;
    let ff = opts.font_family.as_str();
    let total = opts.countdown_total_seconds.max(1);
    let remaining = opts.countdown_remaining_seconds.min(total);
    let step = opts.countdown_step_seconds.max(1);
    let hold_target = opts.restore_hold_seconds.max(1);
    let hold_progress = opts
        .restore_hold_progress_seconds
        .clamp(0.0, hold_target as f64);
    let is_holding = hold_progress > 0.01;

    let mut parts: Vec<String> = Vec::with_capacity(64);
    parts.push(format!(
        r##"<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>"##
    ));

    // ===== 1. Header =====
    parts.push(format!(
        r##"<text x="56" y="108" font-family="{ff}" font-size="48" font-weight="700" fill="#000000">ReInk Weather · Standalone 獨立模式</text>"##
    ));
    let loc_label = truncate_text(&opts.location_name, 12.0);
    let right_meta = match format_battery_tag(opts.battery_level, opts.is_charging) {
        Some(batt) => format!("{loc_label} · {} · {batt}", opts.spec.device_label),
        None => format!("{loc_label} · {}", opts.spec.device_label),
    };
    parts.push(format!(
        r##"<text x="1592" y="106" text-anchor="end" font-family="{ff}" font-size="26" font-weight="500" fill="#444444">{}</text>"##,
        escape_xml(&right_meta)
    ));
    parts.push(
        r##"<line x1="56" y1="146" x2="1592" y2="146" stroke="#000000" stroke-width="4"/>"##
            .to_string(),
    );

    // ===== 2. Countdown Hero Card =====
    parts.push(
        r##"<rect x="56" y="182" width="1536" height="516" rx="24" fill="#F6F6F6" stroke="#000000" stroke-width="3.5"/>"##
            .to_string(),
    );

    // Left badge inside card
    parts.push(
        r##"<rect x="104" y="226" width="270" height="50" rx="25" fill="#000000"/>"##.to_string(),
    );
    parts.push(format!(
        r##"<text x="239" y="260" text-anchor="middle" font-family="{ff}" font-size="25" font-weight="700" fill="#FFFFFF">冷開機安全緩衝</text>"##
    ));

    parts.push(format!(
        r##"<text x="104" y="346" font-family="{ff}" font-size="46" font-weight="700" fill="#000000">即將自動進入獨立天氣看板</text>"##
    ));
    parts.push(format!(
        r##"<text x="104" y="400" font-family="{ff}" font-size="28" font-weight="500" fill="#444444">倒數歸零後將自動連線抓取最新預報並進入省電休眠循環；</text>"##
    ));
    parts.push(format!(
        r##"<text x="104" y="440" font-family="{ff}" font-size="28" font-weight="500" fill="#444444">日常 RTC 休眠喚醒時會直接靜默更新，不顯示此畫面。</text>"##
    ));

    // Big countdown box on right side of hero card
    parts.push(
        r##"<rect x="1186" y="218" width="356" height="252" rx="22" fill="#FFFFFF" stroke="#000000" stroke-width="3.5"/>"##
            .to_string(),
    );
    parts.push(format!(
        r##"<text x="1364" y="274" text-anchor="middle" font-family="{ff}" font-size="26" font-weight="700" fill="#444444">自動進入倒數</text>"##
    ));
    parts.push(format!(
        r##"<text x="1364" y="392" text-anchor="middle" font-family="{ff}" font-size="112" font-weight="700" fill="#000000">{remaining}</text>"##
    ));
    parts.push(format!(
        r##"<text x="1364" y="444" text-anchor="middle" font-family="{ff}" font-size="26" font-weight="700" fill="#444444">秒（每 {step} 秒更新）</text>"##
    ));

    // Stepped progress bar across hero bottom
    let bar_x = 104.0;
    let bar_y = 520.0;
    let bar_w = 1438.0;
    let bar_h = 44.0;
    let segments_count = ((total + step - 1) / step).clamp(2, 12);
    let seg_gap = 12.0;
    let seg_w = (bar_w - seg_gap * (segments_count as f64 - 1.0)) / segments_count as f64;
    let filled_ratio = remaining as f64 / total as f64;
    let active_segments = (filled_ratio * segments_count as f64).ceil() as u32;

    for i in 0..segments_count {
        let sx = bar_x + (i as f64) * (seg_w + seg_gap);
        let filled = i < active_segments;
        parts.push(format!(
            r##"<rect x="{sx:.1}" y="{bar_y:.0}" width="{seg_w:.1}" height="{bar_h:.0}" rx="10" fill="{}" stroke="#000000" stroke-width="2.5"/>"##,
            if filled { "#000000" } else { "#FFFFFF" }
        ));
    }

    // Status hint below progress bar
    if is_holding {
        let hold_pct = ((hold_progress / hold_target as f64) * 100.0).round() as u32;
        parts.push(format!(
            r##"<text x="104" y="622" font-family="{ff}" font-size="32" font-weight="700" fill="#000000">偵測到持續長按退出鈕：{hold_progress:.1} / {hold_target}.0 秒（{hold_pct}%）— 請持續按住勿放開</text>"##
        ));
    } else {
        parts.push(format!(
            r##"<text x="104" y="622" font-family="{ff}" font-size="28" font-weight="700" fill="#222222">防誤觸保護：退出還原須持續按住左下按鈕滿 {hold_target} 秒，短脈衝或幽靈觸控將自動忽略。</text>"##
        ));
    }
    parts.push(format!(
        r##"<text x="104" y="664" font-family="{ff}" font-size="24" font-weight="500" fill="#555555">剩餘 {remaining} / {total} 秒</text>"##
    ));

    // ===== 3. Two Large Touch Buttons =====
    // Button A: Restore (Long-press 3s)
    let rb = LANDSCAPE_RESTORE_BTN;
    let rb_fill = if is_holding { "#E4E4E4" } else { "#FFFFFF" };
    parts.push(format!(
        r##"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="24" fill="{rb_fill}" stroke="#000000" stroke-width="5"/>"##,
        rb.x, rb.y, rb.width, rb.height
    ));
    if is_holding {
        let fill_w = (rb.width - 16.0) * (hold_progress / hold_target as f64);
        parts.push(format!(
            r##"<rect x="{:.1}" y="{:.0}" width="{fill_w:.1}" height="24" rx="12" fill="#000000"/>"##,
            rb.x + 8.0,
            rb.y + rb.height - 32.0
        ));
    }
    parts.push(render_restore_icon(rb.x + 48.0, rb.y + 52.0, 68.0, "#000000"));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="42" font-weight="700" fill="#000000">長按 {hold_target} 秒退出並還原</text>"##,
        rb.x + 138.0,
        rb.y + 102.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="25" font-weight="500" fill="#333333">停用開機自啟、抹除本機設定金鑰</text>"##,
        rb.x + 48.0,
        rb.y + 178.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="25" font-weight="500" fill="#333333">並還原回 Kobo 原廠閱讀介面（nickel）</text>"##,
        rb.x + 48.0,
        rb.y + 218.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="23" font-weight="700" fill="#000000">請在框內持續按住滿 {hold_target} 秒</text>"##,
        rb.x + 48.0,
        rb.y + 272.0
    ));

    // Button B: Enter Now (Inverted Black Card)
    let eb = LANDSCAPE_ENTER_BTN;
    parts.push(format!(
        r##"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="24" fill="#000000" stroke="#000000" stroke-width="5"/>"##,
        eb.x, eb.y, eb.width, eb.height
    ));
    parts.push(render_enter_now_icon(eb.x + 48.0, eb.y + 52.0, 68.0, "#FFFFFF"));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="42" font-weight="700" fill="#FFFFFF">立即進入天氣模式</text>"##,
        eb.x + 138.0,
        eb.y + 102.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="25" font-weight="500" fill="#E6E6E6">略過剩餘倒數，立即啟動獨立天氣模式</text>"##,
        eb.x + 48.0,
        eb.y + 178.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="25" font-weight="500" fill="#E6E6E6">抓取最新預報、本機渲染並刷新電子紙</text>"##,
        eb.x + 48.0,
        eb.y + 218.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="23" font-weight="700" fill="#FFFFFF">點擊框內即可立即啟動</text>"##,
        eb.x + 48.0,
        eb.y + 272.0
    ));

    // ===== 4. Escape Hatch Footer =====
    let short_flag = format_short_escape_flag(&opts.restore_flag_path);
    parts.push(
        r##"<rect x="56" y="1102" width="1536" height="84" rx="14" fill="#F2F2F2" stroke="#555555" stroke-width="2"/>"##
            .to_string(),
    );
    parts.push(format!(
        r##"<text x="88" y="1153" font-family="{ff}" font-size="25" font-weight="700" fill="#111111">無觸控備援：插電或連網後由後台／SSH 還原，或經 SSH 建立 {} 觸發自動還原</text>"##,
        escape_xml(&short_flag)
    ));

    parts.join("\n")
}

fn render_portrait_boot_guard(opts: &BootGuardRenderOptions) -> String {
    let w = BASE_PORTRAIT_WIDTH;
    let h = BASE_PORTRAIT_HEIGHT;
    let ff = opts.font_family.as_str();
    let total = opts.countdown_total_seconds.max(1);
    let remaining = opts.countdown_remaining_seconds.min(total);
    let step = opts.countdown_step_seconds.max(1);
    let hold_target = opts.restore_hold_seconds.max(1);
    let hold_progress = opts
        .restore_hold_progress_seconds
        .clamp(0.0, hold_target as f64);
    let is_holding = hold_progress > 0.01;

    let mut parts: Vec<String> = Vec::with_capacity(64);
    parts.push(format!(
        r##"<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>"##
    ));

    // Header
    parts.push(format!(
        r##"<text x="56" y="102" font-family="{ff}" font-size="42" font-weight="700" fill="#000000">ReInk Weather · Standalone</text>"##
    ));
    let loc_label = truncate_text(&opts.location_name, 10.0);
    let right_meta = match format_battery_tag(opts.battery_level, opts.is_charging) {
        Some(batt) => format!("{loc_label} · {batt}"),
        None => format!("{loc_label} · {}", opts.spec.device_label),
    };
    parts.push(format!(
        r##"<text x="1180" y="102" text-anchor="end" font-family="{ff}" font-size="24" font-weight="500" fill="#444444">{}</text>"##,
        escape_xml(&right_meta)
    ));
    parts.push(
        r##"<line x1="56" y1="138" x2="1180" y2="138" stroke="#000000" stroke-width="4"/>"##
            .to_string(),
    );

    // Countdown Hero Card
    parts.push(
        r##"<rect x="56" y="176" width="1124" height="660" rx="24" fill="#F6F6F6" stroke="#000000" stroke-width="3.5"/>"##
            .to_string(),
    );
    parts.push(
        r##"<rect x="468" y="218" width="300" height="50" rx="25" fill="#000000"/>"##.to_string(),
    );
    parts.push(format!(
        r##"<text x="618" y="252" text-anchor="middle" font-family="{ff}" font-size="25" font-weight="700" fill="#FFFFFF">冷開機安全緩衝</text>"##
    ));
    parts.push(format!(
        r##"<text x="618" y="330" text-anchor="middle" font-family="{ff}" font-size="44" font-weight="700" fill="#000000">即將自動進入獨立天氣看板</text>"##
    ));

    // Big countdown box centered
    parts.push(
        r##"<rect x="408" y="366" width="420" height="236" rx="22" fill="#FFFFFF" stroke="#000000" stroke-width="3.5"/>"##
            .to_string(),
    );
    parts.push(format!(
        r##"<text x="618" y="514" text-anchor="middle" font-family="{ff}" font-size="124" font-weight="700" fill="#000000">{remaining}</text>"##
    ));
    parts.push(format!(
        r##"<text x="618" y="574" text-anchor="middle" font-family="{ff}" font-size="26" font-weight="700" fill="#444444">秒後自動啟動（每 {step} 秒更新）</text>"##
    ));

    // Stepped progress bar
    let bar_x = 104.0;
    let bar_y = 640.0;
    let bar_w = 1028.0;
    let bar_h = 40.0;
    let segments_count = ((total + step - 1) / step).clamp(2, 12);
    let seg_gap = 10.0;
    let seg_w = (bar_w - seg_gap * (segments_count as f64 - 1.0)) / segments_count as f64;
    let active_segments =
        ((remaining as f64 / total as f64) * segments_count as f64).ceil() as u32;
    for i in 0..segments_count {
        let sx = bar_x + (i as f64) * (seg_w + seg_gap);
        let filled = i < active_segments;
        parts.push(format!(
            r##"<rect x="{sx:.1}" y="{bar_y:.0}" width="{seg_w:.1}" height="{bar_h:.0}" rx="9" fill="{}" stroke="#000000" stroke-width="2.5"/>"##,
            if filled { "#000000" } else { "#FFFFFF" }
        ));
    }

    if is_holding {
        parts.push(format!(
            r##"<text x="618" y="742" text-anchor="middle" font-family="{ff}" font-size="30" font-weight="700" fill="#000000">持續長按退出中：{hold_progress:.1} / {hold_target}.0 秒</text>"##
        ));
    } else {
        parts.push(format!(
            r##"<text x="618" y="742" text-anchor="middle" font-family="{ff}" font-size="26" font-weight="700" fill="#222222">退出須持續按住按鈕滿 {hold_target} 秒，忽略短脈衝與幽靈觸控</text>"##
        ));
    }
    parts.push(format!(
        r##"<text x="618" y="790" text-anchor="middle" font-family="{ff}" font-size="23" font-weight="500" fill="#555555">日常 RTC 休眠喚醒更新時將直接靜默刷屏，不顯示此緩衝頁</text>"##
    ));

    // Button A: Restore
    let rb = PORTRAIT_RESTORE_BTN;
    let rb_fill = if is_holding { "#E4E4E4" } else { "#FFFFFF" };
    parts.push(format!(
        r##"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="24" fill="{rb_fill}" stroke="#000000" stroke-width="5"/>"##,
        rb.x, rb.y, rb.width, rb.height
    ));
    if is_holding {
        let fill_w = (rb.width - 16.0) * (hold_progress / hold_target as f64);
        parts.push(format!(
            r##"<rect x="{:.1}" y="{:.0}" width="{fill_w:.1}" height="22" rx="11" fill="#000000"/>"##,
            rb.x + 8.0,
            rb.y + rb.height - 30.0
        ));
    }
    parts.push(render_restore_icon(rb.x + 52.0, rb.y + 52.0, 68.0, "#000000"));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="44" font-weight="700" fill="#000000">長按 {hold_target} 秒退出並還原原廠介面</text>"##,
        rb.x + 144.0,
        rb.y + 102.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="26" font-weight="500" fill="#333333">停用開機自啟、清除本機金鑰並熱恢復 Kobo 原生閱讀介面</text>"##,
        rb.x + 144.0,
        rb.y + 168.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="24" font-weight="700" fill="#000000">請於此區域內持續按住滿 {hold_target} 秒</text>"##,
        rb.x + 144.0,
        rb.y + 218.0
    ));

    // Button B: Enter Now
    let eb = PORTRAIT_ENTER_BTN;
    parts.push(format!(
        r##"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="24" fill="#000000" stroke="#000000" stroke-width="5"/>"##,
        eb.x, eb.y, eb.width, eb.height
    ));
    parts.push(render_enter_now_icon(eb.x + 52.0, eb.y + 52.0, 68.0, "#FFFFFF"));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="44" font-weight="700" fill="#FFFFFF">立即進入獨立天氣模式</text>"##,
        eb.x + 144.0,
        eb.y + 102.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="26" font-weight="500" fill="#E6E6E6">略過剩餘倒數，立即抓取預報並刷新電子紙畫面</text>"##,
        eb.x + 144.0,
        eb.y + 168.0
    ));
    parts.push(format!(
        r##"<text x="{:.0}" y="{:.0}" font-family="{ff}" font-size="24" font-weight="700" fill="#FFFFFF">點擊此區域即可立即啟動</text>"##,
        eb.x + 144.0,
        eb.y + 218.0
    ));

    // Escape Hatch Footer
    let short_flag = format_short_escape_flag(&opts.restore_flag_path);
    parts.push(
        r##"<rect x="56" y="1496" width="1124" height="104" rx="14" fill="#F2F2F2" stroke="#555555" stroke-width="2"/>"##
            .to_string(),
    );
    parts.push(format!(
        r##"<text x="88" y="1542" font-family="{ff}" font-size="24" font-weight="700" fill="#111111">無觸控備援：透過後台／SSH 還原或建立 {}</text>"##,
        escape_xml(&short_flag)
    ));
    parts.push(format!(
        r##"<text x="88" y="1580" font-family="{ff}" font-size="22" font-weight="500" fill="#444444">插電喚醒後執行遠端還原，或偵測該旗標檔即自動恢復原廠介面</text>"##
    ));

    parts.join("\n")
}

/// Render the 30-second cold-boot guard screen SVG (ADR-012).
pub fn render_boot_guard_svg(opts: &BootGuardRenderOptions) -> RenderedSvg {
    let spec = &opts.spec;
    if opts.orientation == Orientation::Portrait {
        let body = render_portrait_boot_guard(opts);
        let fit = build_fitted_transform(
            BASE_PORTRAIT_WIDTH,
            BASE_PORTRAIT_HEIGHT,
            spec.portrait_width,
            spec.portrait_height,
        );
        return wrap_svg_for_device(body, spec, opts.orientation, opts.preview, fit);
    }

    let body = render_landscape_boot_guard(opts);
    let fit = build_fitted_transform(
        BASE_LANDSCAPE_WIDTH,
        BASE_LANDSCAPE_HEIGHT,
        spec.landscape_width,
        spec.landscape_height,
    );
    wrap_svg_for_device(body, spec, opts.orientation, opts.preview, fit)
}
