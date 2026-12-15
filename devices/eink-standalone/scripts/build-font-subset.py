#!/usr/bin/env python3
"""
Build compact Traditional Chinese font subsets for `reink-standalone` (ADR-012).

Character coverage:
  1. Printable ASCII (U+0020..U+007E)
  2. Common weather / e-ink punctuation & symbols (°, –, —, ·, …, ⚠, ｜, etc.)
  3. Big5 Level 1 standard Traditional Chinese characters (5,401 common chars)
  4. All characters found in Taiwan 22 counties, 368 townships, weather renderers,
     synthesis advisories, provider descriptions, and boot-guard UI strings.

Requires `fonttools` (`pyftsubset`) and source OpenType/TrueType fonts
(e.g. Noto Sans CJK TC Medium / Bold, licensed under SIL OFL 1.1).

Example:
  python3 devices/eink-standalone/scripts/build-font-subset.py \
    --medium ~/Library/Fonts/NotoSansCJKtc-Medium.otf \
    --bold ~/Library/Fonts/NotoSansCJKtc-Bold.otf
"""

from __future__ import annotations

import argparse
import glob
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUT_DIR = REPO_ROOT / "devices" / "eink-standalone" / "assets" / "fonts"

EXTRA_SYMBOLS = (
    "°–—·…⚠｜：（）「」『』【】《》、，。；！？＋－×÷％℃℉～／＼"
    "●○▲△■□★☆→←↑↓✓✗•"
    # Boot-guard & standalone UI strings
    "獨立天氣模式即將啟動冷開機倒數緩衝長按秒退出並還原原廠介面立即進入"
    "充電中電量下次喚醒逃生門偵測裝置觸控確認取消繼續等待連線失敗重試"
    "休眠中離線更新完成資料來源查詢區間分時段預報近期深夜合併體感最高降雨機率"
    "建議攜帶雨具暫不需帶傘建議帶傘暫免帶傘重點摘要提醒來源分歧溫差"
    "晴朗晴時多雲多雲陰天有雨大雨雷雨有霧天氣變化未知預設地區行程主導"
    "今天明天後天週日週一週二週三週四週五週六"
)

SCAN_GLOBS = [
    "packages/shared/src/taiwan-counties.ts",
    "packages/shared/src/taiwan-townships.ts",
    "apps/api/src/render/kindle-svg.ts",
    "packages/core/src/**/*.ts",
    "devices/eink-standalone/src/**/*.rs",
]


def collect_characters() -> list[str]:
    chars: set[str] = set()

    # 1. Printable ASCII
    for cp in range(0x20, 0x7F):
        chars.add(chr(cp))

    # 2. Extra weather / UI symbols and strings
    for ch in EXTRA_SYMBOLS:
        if ord(ch) >= 0x20:
            chars.add(ch)

    # 3. Big5 Level 1 (0xA440..0xC67E, 5,401 common Traditional Chinese chars)
    for hi in range(0xA4, 0xC7):
        for lo in list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)):
            if hi == 0xC6 and lo > 0x7E:
                continue
            try:
                decoded = bytes([hi, lo]).decode("big5")
                if len(decoded) == 1:
                    chars.add(decoded)
            except UnicodeDecodeError:
                pass

    # 4. Scan repo Taiwan locations, advisories, providers, and renderer strings
    for pattern in SCAN_GLOBS:
        for path_str in glob.glob(str(REPO_ROOT / pattern), recursive=True):
            path = Path(path_str)
            if not path.is_file():
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for ch in text:
                if ord(ch) >= 0x20:
                    chars.add(ch)

    return sorted(chars)


def find_pyftsubset() -> str:
    candidates = [
        shutil.which("pyftsubset"),
        "/Library/Frameworks/Python.framework/Versions/3.13/bin/pyftsubset",
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/pyftsubset",
    ]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    raise SystemExit(
        "Error: `pyftsubset` (fonttools) not found. Install via `pip install fonttools`."
    )


def subset_font(pyftsubset_bin: str, src: Path, dst: Path, text_file: Path) -> None:
    if not src.is_file():
        raise SystemExit(f"Error: source font not found: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        pyftsubset_bin,
        str(src),
        f"--text-file={text_file}",
        f"--output-file={dst}",
        "--layout-features=kern,liga",
        "--name-IDs=*",
        "--name-legacy",
        "--name-languages=*",
        "--no-hinting",
    ]
    subprocess.run(cmd, check=True)
    size_bytes = dst.stat().st_size
    print(f"Generated {dst.relative_to(REPO_ROOT)}: {size_bytes:,} bytes ({size_bytes / 1024:.1f} KB)")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate Traditional Chinese font subsets for reink-standalone"
    )
    parser.add_argument(
        "--medium",
        type=Path,
        default=Path.home() / "Library" / "Fonts" / "NotoSansCJKtc-Medium.otf",
        help="Path to source Medium/Regular weight font (default: ~/Library/Fonts/NotoSansCJKtc-Medium.otf)",
    )
    parser.add_argument(
        "--bold",
        type=Path,
        default=Path.home() / "Library" / "Fonts" / "NotoSansCJKtc-Bold.otf",
        help="Path to source Bold weight font (default: ~/Library/Fonts/NotoSansCJKtc-Bold.otf)",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_OUT_DIR,
        help=f"Output directory (default: {DEFAULT_OUT_DIR})",
    )
    args = parser.parse_args()

    pyftsubset_bin = find_pyftsubset()
    chars = collect_characters()
    print(f"Collected {len(chars):,} unique characters (ASCII + symbols + Big5 L1 + TW 368 townships + repo strings)")

    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".txt", delete=False) as tf:
        tf.write("".join(chars))
        text_file = Path(tf.name)

    try:
        subset_font(
            pyftsubset_bin,
            args.medium,
            args.out_dir / "NotoSansCJKtc-Subset-Medium.otf",
            text_file,
        )
        subset_font(
            pyftsubset_bin,
            args.bold,
            args.out_dir / "NotoSansCJKtc-Subset-Bold.otf",
            text_file,
        )
    finally:
        text_file.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
