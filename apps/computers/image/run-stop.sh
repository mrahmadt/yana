#!/bin/bash
# yana-run-stop <run-id> [stopped|timedout|toolarge]: ends a command that yana-run started, with everything it started
# (TERM, then KILL after 2 seconds). The first reason given is kept; given before the command started, yana-run ends
# it as soon as it starts.
runs=/tmp/.yana-runs
mkdir -p -m 700 "$runs" && chown 1000:1000 "$runs"
# A job that has ended already.
[ -e "$runs/$1.code" ] && exit 0
[ -e "$runs/$1.why" ] || echo "${2:-stopped}" >"$runs/$1.why"
pid=$(cat "$runs/$1.pid" 2>/dev/null) || exit 0
pkill -TERM -s "$pid"
for _ in $(seq 1 20); do pgrep -s "$pid" >/dev/null || exit 0; sleep 0.1; done
pkill -KILL -s "$pid"
exit 0
