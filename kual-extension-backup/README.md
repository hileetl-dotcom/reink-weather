Reink Weather KUAL Extension (Kindle PW5)
once: Refresh Weather Now | restore: Restore Native UI
menu.json: [{"name":"Reink Weather","priority":50,"items":[{"name":"Refresh Weather Now","action":"./show-weather.sh","params":"once"},{"name":"Restore Native UI","action":"./show-weather.sh","params":"restore"}]}]
restore: /var/local/reink-weather/bin/reink-standalone --config /var/local/reink-weather/config.json --restore; lipc-set-prop com.lab126.appmgrd start app://com.lab126.booklet.home; sleep 1; eips -f
