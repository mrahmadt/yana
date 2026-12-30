#!/bin/bash
# The computer's first process under tini, as root: prepares the folders, starts the desktop as yana, and writes
# /tmp/.yana-ready when the desktop is up. The browser is not started here: yana-page starts it when it is first
# needed (a browser tool, a screen tool, or the person's view of the screen), so that a computer that only runs
# commands does not hold a browser in memory. On stop it closes the browser first, so that the browser saves its
# profile (sign-ins) before the desktop goes.
rm -f /tmp/.yana-ready /tmp/.yana-browser-started /tmp/.yana-browser-started.lock
# What commands left when the computer was stopped under them.
rm -rf /tmp/.yana-runs
chown 1000:1000 /home/yana
# The space's shared folder: group yana, and new files stay editable by the group, also those made with sudo.
chgrp 1000 /shared && chmod 2770 /shared && setfacl -d -m g::rwx,o::--- /shared && setfacl -m g::rwx /shared
export HOME=/home/yana DISPLAY=:1
PROFILE=/home/yana/.config/yana-browser
browser_main() { pgrep -u yana -o -x chrome || pgrep -u yana -o -x chromium; }
stop() {
  # Only the browser's main process gets the signal: it then closes its own children after saving.
  main=$(browser_main)
  if [ -n "$main" ]; then
    kill -TERM "$main"
    for _ in $(seq 1 40); do kill -0 "$main" 2>/dev/null || break; sleep 0.1; done
  fi
  pkill -TERM -x Xvnc
  rm -f /tmp/.yana-ready
  exit 0
}
trap stop TERM INT
sudo -u yana mkdir -p "$PROFILE/Default" /home/yana/.config/tigervnc /home/yana/Downloads
# Nothing owns the profile when the container starts: clear a stale lock and the mark of a crash, so that no
# "Restore pages?" bubble shows.
rm -f "$PROFILE"/Singleton*
PREFS="$PROFILE/Default/Preferences"
[ -f "$PREFS" ] && sed -i 's/"exit_type":"[A-Za-z]*"/"exit_type":"Normal"/; s/"exited_cleanly":false/"exited_cleanly":true/' "$PREFS"
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
# The screen listens only inside the computer. Its two passwords are new at each start: the first gives control, the
# second only watching. The computer service reads them from /run/yana-screen (root only) for the person's screen
# view. VNC uses 8 characters of a password.
CONTROL=$(head -c 6 /dev/urandom | base64 | tr '+/' 'ab') VIEW=$(head -c 6 /dev/urandom | base64 | tr '+/' 'ab')
printf '%s %s\n' "$CONTROL" "$VIEW" > /run/yana-screen && chmod 600 /run/yana-screen
printf '%s\n%s\n' "$CONTROL" "$VIEW" | sudo -u yana bash -c 'vncpasswd -f > ~/.config/tigervnc/passwd; chmod 600 ~/.config/tigervnc/passwd'
sudo -u yana Xvnc :1 -geometry 1280x800 -depth 24 -rfbport 5900 -localhost -rfbauth /home/yana/.config/tigervnc/passwd \
  -SecurityTypes VncAuth -AlwaysShared &
for _ in $(seq 1 50); do [ -e /tmp/.X11-unix/X1 ] && break; sleep 0.1; done
# The background (made by brand/scripts/build.mjs): drawn once, then the program ends.
sudo -u yana -E display -window root /usr/local/lib/yana/background.png &
sudo -u yana -E openbox &
: > /tmp/browser.log && chown yana:yana /tmp/browser.log
[ -e /tmp/.X11-unix/X1 ] && touch /tmp/.yana-ready
while true; do sleep 3600 & wait $!; done
