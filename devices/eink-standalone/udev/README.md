# Non-Invasive Kobo `udev` Cold-Boot Autostart (ADR-012)

This directory contains the reference `udev` rule and launcher script that start `reink-standalone` automatically on cold boot **without modifying `/etc/init.d/rcS`**.

## How It Works on Kobo (Verified on Clara 2E FW `4.38.23852`)

1. During boot, `/etc/init.d/rcS` mounts `/mnt/onboard`, starts `sshd` and `dbus`, launches `hindenburg` and `nickel`, and then runs `udevadm trigger &`.
2. `99-reink-standalone.rules` matches `KERNEL=="loop0", ACTION=="add", ENV{STARTUP}!="1"` so it fires only on that late trigger (never during early pre-mount `STARTUP=1` enumeration).
3. `reink-standalone-boot.sh` uses an atomic lock directory (`/tmp/reink-standalone-boot.lock`) and forks immediately so `udevd` is never blocked.
4. Before stopping `nickel`, it checks `/mnt/onboard/.kobo/reink-restore`. If present, it disables the `udev` rule, wipes `CWA_API_KEY` from `config.json`, removes the flag, and lets stock Kobo UI boot untouched.
5. Otherwise, it launches `reink-standalone --daemon --cold-boot`, which shows the 30-second anti-ghost-touch boot guard before entering the silent RTC deep-sleep loop.
6. Daily RTC `mem` deep-sleep wakes return directly inside the running `reink-standalone` process without re-triggering `udev`, so the 30-second guard is only shown on cold boots.

## Installing / Uninstalling on Kobo

```sh
# Install
/usr/local/reink-weather/bin/reink-standalone --install-autostart

# Uninstall (keeps config)
/usr/local/reink-weather/bin/reink-standalone --uninstall-autostart

# Full safe restore (disables udev rule, wipes CWA_API_KEY, hot-restores nickel)
/usr/local/reink-weather/bin/reink-standalone --restore
```
