#!/bin/bash
# yana-run <run-id> <folder> <seconds> <command> [<job seconds>]: runs one of the assistant's commands as yana, from
# <folder>, in a session of its own, for at most <seconds>. With <job seconds>, a command that is not done after
# <seconds> is not ended: it goes on as a background job, for at most <job seconds> in all, and yana-job says how it
# goes. Its output goes to a file, so that a program it leaves running in the background does not hold the command
# open; a command that prints more than 50 MB is ended. Prints four lines (exit code; how it ended: done, timedout,
# stopped, toolarge, or running when it goes on; output size in bytes; the folder it ended in), then the output: all of
# it up to 400,000 bytes, else its first and last 200,000.
id="$1"; dir="$2"; limit="$3"; cmd="$4"; job="$5"
runs=/tmp/.yana-runs
mkdir -p -m 700 "$runs"
out="$runs/$id.out"
: >"$out"
cd "$dir" 2>/dev/null || cd "$HOME" || cd /
# What starts the command, waits for it and writes its exit code: it goes on when this program leaves a job running.
(
  setsid bash -c "$cmd"$'\n''__yana_status=$?; pwd >&3; exit $__yana_status' >"$out" 2>&1 3>"$runs/$id.cwd" </dev/null &
  pid=$!
  echo "$pid" >"$runs/$id.pid"
  # Stop that came before the command had started.
  [ -e "$runs/$id.why" ] && sudo -n yana-run-stop "$id"
  # The time limit and the output limit: end the command's session, sudo children included.
  (
    trap 'exit 0' TERM
    for ((i = 0; i < ${job:-$limit}; i++)); do
      sleep 1
      if [ "$(stat -c %s "$out" 2>/dev/null || echo 0)" -gt 50000000 ]; then
        sudo -n yana-run-stop "$id" toolarge
        exit 0
      fi
    done
    sudo -n yana-run-stop "$id" timedout
  ) &
  watch=$!
  wait "$pid" 2>/dev/null; status=$?
  kill -TERM "$watch" 2>/dev/null
  echo "$status" >"$runs/$id.code.new" && mv "$runs/$id.code.new" "$runs/$id.code"
) >/dev/null 2>&1 </dev/null &
keeper=$!
echo "$keeper" >"$runs/$id.keeper"
if [ -n "$job" ]; then
  sleep "$limit" >/dev/null 2>&1 </dev/null &
  timer=$!
  wait -n "$keeper" "$timer" 2>/dev/null
  kill "$timer" 2>/dev/null
else
  wait "$keeper" 2>/dev/null
fi
status=$(cat "$runs/$id.code" 2>/dev/null)
if [ -z "$status" ] && [ -n "$job" ]; then status=0 why=running; else
  status=${status:-1} why=$(cat "$runs/$id.why" 2>/dev/null); why=${why:-done}
fi
size=$(stat -c %s "$out")
printf '%s\n%s\n%s\n%s\n' "$status" "$why" "$size" "$(head -n 1 "$runs/$id.cwd" 2>/dev/null)"
if [ "$size" -le 400000 ]; then head -c "$size" "$out"; else head -c 200000 "$out"; tail -c 200000 "$out"; fi
[ "$why" = running ] || rm -f "$runs/$id".*
exit 0
