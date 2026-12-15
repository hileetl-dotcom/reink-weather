#!/bin/sh
# ReInk Weather — Non-invasive Kobo udev cold-boot launcher (ADR-012)
# Immediately forks into background so udevd is never blocked.

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

BIN="/usr/local/reink-weather/bin/reink-standalone"
CFG="/mnt/onboard/.adds/reink-weather/config.json"
RESTORE_FLAG="/mnt/onboard/.kobo/reink-restore"
UDEV_RULE="/etc/udev/rules.d/99-reink-standalone.rules"
LOCK_DIR="/tmp/reink-standalone-boot.lock"

# Atomic single-shot boot guard so repeated udev events never double-launch
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi

(
  # Wait up to 30s for /mnt/onboard to be mounted
  WAITED=0
  while [ "$WAITED" -lt 30 ]; do
    if [ -d /mnt/onboard/.kobo ]; then
      break
    fi
    sleep 1
    WAITED=$((WAITED + 1))
  done

  # Escape hatch check first: if .kobo/reink-restore exists, disable autostart & wipe key
  # without interrupting nickel boot.
  if [ -e "$RESTORE_FLAG" ]; then
    if [ -x "$BIN" ]; then
      "$BIN" --config "$CFG" --restore --reason restore_flag --keep-gui >/dev/null 2>&1 || true
    else
      rm -f "$UDEV_RULE" "$RESTORE_FLAG" 2>/dev/null || true
    fi
    sync
    exit 0
  fi

  if [ ! -x "$BIN" ] || [ ! -f "$CFG" ]; then
    exit 0
  fi

  # Give rcS / nickel a brief window to initialize env & dbus so hot-restore snapshot is complete
  NWAIT=0
  while [ "$NWAIT" -lt 12 ]; do
    if pidof nickel >/dev/null 2>&1; then
      sleep 2
      break
    fi
    sleep 1
    NWAIT=$((NWAIT + 1))
  done

  exec "$BIN" --config "$CFG" --daemon --cold-boot
) </dev/null >/dev/null 2>&1 &
exit 0
