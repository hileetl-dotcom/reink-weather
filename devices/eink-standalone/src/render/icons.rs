use crate::model::WeatherCondition;

/// High-contrast vector weather icons (100x100 internal coordinate space, optimized for 300 DPI e-ink).
/// Direct port of `apps/api/src/render/kindle-icons.ts`.
pub fn render_weather_icon(condition: WeatherCondition, x: f64, y: f64, size: f64) -> String {
    let scale = size / 100.0;
    let inner = weather_icon_paths(condition);
    format!(
        r##"<g transform="translate({x:.1}, {y:.1}) scale({scale:.4})">{inner}</g>"##
    )
}

fn weather_icon_paths(condition: WeatherCondition) -> &'static str {
    match condition {
        WeatherCondition::Clear => {
            r##"<circle cx="50" cy="50" r="20" fill="#FFFFFF" stroke="#000000" stroke-width="5"/>
<g stroke="#000000" stroke-width="5" stroke-linecap="round">
  <line x1="50" y1="12" x2="50" y2="22"/>
  <line x1="50" y1="78" x2="50" y2="88"/>
  <line x1="12" y1="50" x2="22" y2="50"/>
  <line x1="78" y1="50" x2="88" y2="50"/>
  <line x1="23.1" y1="23.1" x2="30.2" y2="30.2"/>
  <line x1="69.8" y1="69.8" x2="76.9" y2="76.9"/>
  <line x1="76.9" y1="23.1" x2="69.8" y2="30.2"/>
  <line x1="30.2" y1="69.8" x2="23.1" y2="76.9"/>
</g>"##
        }
        WeatherCondition::PartlyCloudy => {
            r##"<circle cx="38" cy="36" r="14" fill="#FFFFFF" stroke="#000000" stroke-width="4.5"/>
<g stroke="#000000" stroke-width="4" stroke-linecap="round">
  <line x1="38" y1="10" x2="38" y2="17"/>
  <line x1="12" y1="36" x2="19" y2="36"/>
  <line x1="19.6" y1="17.6" x2="24.5" y2="22.5"/>
  <line x1="56.4" y1="17.6" x2="51.5" y2="22.5"/>
  <line x1="19.6" y1="54.4" x2="24.5" y2="49.5"/>
</g>
<path d="M30 74 H74 A14 14 0 0 0 75 46.2 A20 20 0 0 0 37.5 41.5 A16 16 0 0 0 30 74 Z" fill="#EFEFEF" stroke="#000000" stroke-width="4.5" stroke-linejoin="round"/>"##
        }
        WeatherCondition::Cloudy => {
            r##"<path d="M24 58 H66 A12 12 0 0 0 67 34.2 A17 17 0 0 0 34 31 A13 13 0 0 0 24 58 Z" fill="#DCDCDC" stroke="#444444" stroke-width="4" stroke-linejoin="round"/>
<path d="M26 78 H76 A14 14 0 0 0 77 50.2 A20 20 0 0 0 39 45.5 A16 16 0 0 0 26 78 Z" fill="#FFFFFF" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>"##
        }
        WeatherCondition::Rain => {
            r##"<path d="M24 58 H74 A13 13 0 0 0 75 32.2 A19 19 0 0 0 39 27.5 A15 15 0 0 0 24 58 Z" fill="#E6E6E6" stroke="#000000" stroke-width="4.8" stroke-linejoin="round"/>
<g stroke="#000000" stroke-width="4.8" stroke-linecap="round">
  <line x1="34" y1="68" x2="28" y2="82"/>
  <line x1="52" y1="68" x2="46" y2="82"/>
  <line x1="70" y1="68" x2="64" y2="82"/>
</g>"##
        }
        WeatherCondition::HeavyRain => {
            r##"<path d="M22 54 H76 A13 13 0 0 0 77 28.2 A19 19 0 0 0 40 23.5 A15 15 0 0 0 22 54 Z" fill="#CCCCCC" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>
<g stroke="#000000" stroke-width="5" stroke-linecap="round">
  <line x1="28" y1="63" x2="20" y2="82"/>
  <line x1="44" y1="63" x2="36" y2="87"/>
  <line x1="60" y1="63" x2="52" y2="82"/>
  <line x1="76" y1="63" x2="68" y2="87"/>
</g>"##
        }
        WeatherCondition::Thunderstorm => {
            r##"<path d="M22 52 H76 A13 13 0 0 0 77 26.2 A19 19 0 0 0 40 21.5 A15 15 0 0 0 22 52 Z" fill="#BDBDBD" stroke="#000000" stroke-width="5" stroke-linejoin="round"/>
<polygon points="54,52 38,74 49,74 43,92 66,66 54,66" fill="#000000"/>
<g stroke="#000000" stroke-width="4.5" stroke-linecap="round">
  <line x1="28" y1="62" x2="22" y2="76"/>
  <line x1="74" y1="62" x2="68" y2="76"/>
</g>"##
        }
        WeatherCondition::Fog => {
            r##"<path d="M26 52 H74 A12 12 0 0 0 75 28.2 A18 18 0 0 0 41 24.5 A14 14 0 0 0 26 52 Z" fill="#EAEAEA" stroke="#000000" stroke-width="4.5" stroke-linejoin="round"/>
<g stroke="#000000" stroke-width="5" stroke-linecap="round">
  <line x1="18" y1="64" x2="82" y2="64"/>
  <line x1="24" y1="76" x2="76" y2="76"/>
  <line x1="30" y1="88" x2="70" y2="88"/>
</g>"##
        }
        WeatherCondition::Unknown => {
            r##"<circle cx="50" cy="50" r="34" fill="#F2F2F2" stroke="#000000" stroke-width="5"/>
<path d="M39 40 C39 32 45 28 51 28 C58 28 63 32 63 38 C63 44 58 47 54 50 C51 52 50 55 50 60" fill="none" stroke="#000000" stroke-width="5.5" stroke-linecap="round"/>
<circle cx="50" cy="72" r="3.5" fill="#000000"/>"##
        }
    }
}

/// Mini rain droplet icon (24x24 internal space).
pub fn render_droplet_icon(x: f64, y: f64, size: f64, fill: &str) -> String {
    let scale = size / 24.0;
    format!(
        r##"<g transform="translate({x:.1}, {y:.1}) scale({scale:.4})"><path d="M12 2 C12 2 5 10.2 5 15 A7 7 0 0 0 19 15 C19 10.2 12 2 12 2 Z" fill="{fill}"/></g>"##
    )
}

/// Mini umbrella icon (24x24 internal space).
pub fn render_umbrella_icon(x: f64, y: f64, size: f64, color: &str) -> String {
    let scale = size / 24.0;
    format!(
        r##"<g transform="translate({x:.1}, {y:.1}) scale({scale:.4})" fill="none" stroke="{color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3 12 A9 9 0 0 1 21 12 Z" fill="{color}"/>
  <line x1="12" y1="3" x2="12" y2="18.5"/>
  <path d="M12 18.5 A2.5 2.5 0 0 1 7 18.5"/>
</g>"##
    )
}

/// Restore circular arrow icon (24x24 internal space) for the 3s hold restore button.
pub fn render_restore_icon(x: f64, y: f64, size: f64, color: &str) -> String {
    let scale = size / 24.0;
    format!(
        r##"<g transform="translate({x:.1}, {y:.1}) scale({scale:.4})" fill="none" stroke="{color}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
  <path d="M5.2 9.2 A8 8 0 1 1 5.0 15.2"/>
  <polyline points="2.5 5.2 5.2 9.4 9.5 7.2"/>
</g>"##
    )
}

/// Play / enter-now arrow icon (24x24 internal space) for the boot guard immediate enter button.
pub fn render_enter_now_icon(x: f64, y: f64, size: f64, color: &str) -> String {
    let scale = size / 24.0;
    format!(
        r##"<g transform="translate({x:.1}, {y:.1}) scale({scale:.4})" fill="none" stroke="{color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="9.5"/>
  <polygon points="10,8 17,12 10,16" fill="{color}" stroke="none"/>
</g>"##
    )
}
