#!/bin/sh
MODE="${1:-once}"
BIN="/var/local/reink-weather/bin/reink-standalone"
CFG="/var/local/reink-weather/config.json"
LOG="/tmp/reink-kual.log"
{
echo "[$(date '+%Y-%m-%d %H:%M:%S')] mode=$MODE"
if [ "$MODE" = "restore" ]; then
"$BIN" --config "$CFG" --restore 2>&1 || true
if command -v lipc-set-prop >/dev/null 2>&1; then
  lipc-set-prop com.lab126.appmgrd start app://com.lab126.booklet.home 2>/dev/null || true
fi
sleep 1
command -v eips >/dev/null 2>&1 && eips -f 2>/dev/null || true
else
"$BIN" --config "$CFG" --once --keep-gui 2>&1 || true
if command -v lipc-get-prop >/dev/null 2>&1; then
  echo "activeApp=$(lipc-get-prop com.lab126.appmgrd activeApp 2>/dev/null || true)"
fi
fi
} >> "$LOG" 2>&1