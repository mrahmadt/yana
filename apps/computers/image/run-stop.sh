#!/bin/bash
# yana-run-stop <run-id> [stopped|timedout]: ends a command that yana-run started, with everything it started (TERM,
# then KILL after 2 seconds), and marks why.
runs=/tmp/.yana-runs
pid=$(cat "$runs/$1.pid" 2>/dev/null) || exit 0
touch "$runs/$1.${2:-stopped}"
pkill -TERM -s "$pid"
for _ in $(seq 1 20); do pgrep -s "$pid" >/dev/null || exit 0; sleep 0.1; done
pkill -KILL -s "$pid"
exit 0
