#!/bin/bash
# yana-browser-start: starts the computer's Chrome on the screen, as yana, with its profile in the home and its DevTools
# port on 127.0.0.1:9222 (for the assistant's browser tools). Used by yana-page, when the browser is first needed
# and when it was closed.
export HOME=/home/yana DISPLAY=:1
PROFILE=/home/yana/.config/yana-browser
# The devices whose own certificate the person allowed (yana-page trust): Chrome takes exactly those keys.
KEYS=$(grep -ohE '[A-Za-z0-9+/]{43}=$' /home/yana/.config/yana-certificates 2>/dev/null | sort -u | paste -sd, -)
exec yana-browser --no-sandbox --no-first-run --no-default-browser-check --password-store=basic \
  --disable-session-crashed-bubble --hide-crash-restore-bubble --test-type \
  --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="$PROFILE" \
  ${KEYS:+"--ignore-certificate-errors-spki-list=$KEYS"} \
  --window-position=0,0 --window-size=1280,800 >>/tmp/browser.log 2>&1
