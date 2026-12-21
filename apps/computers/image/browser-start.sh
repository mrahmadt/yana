#!/bin/bash
# yana-browser-start: starts the computer's Chrome on the screen, as yana, with its profile in the home and its DevTools
# port on 127.0.0.1:9222 (for the assistant's browser tools). Used by the start script, and by yana-page when the
# browser was closed.
export HOME=/home/yana DISPLAY=:1
PROFILE=/home/yana/.config/yana-browser
exec yana-browser --no-sandbox --no-first-run --no-default-browser-check --password-store=basic \
  --disable-session-crashed-bubble --hide-crash-restore-bubble --test-type \
  --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 --user-data-dir="$PROFILE" \
  --window-position=0,0 --window-size=1280,800 "${1:-about:blank}" >>/tmp/browser.log 2>&1
