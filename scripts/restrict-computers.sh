#!/usr/bin/env bash
# Keeps assistants' computers off this server and its private networks; they still reach the internet.
# ./install.sh runs it. By hand, in Yana's folder:  sudo ./scripts/restrict-computers.sh on   (or: off)
# `on` also installs a service that sets the rules again whenever Docker starts, so also after a restart.
set -euo pipefail

PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"
COMMAND=/usr/local/sbin/yana-restrict-computers
UNIT=/etc/systemd/system/yana-restrict-computers.service
# Every computer has a network of its own, whose interface has a name that starts like this.
FROM=yana-c+
CHAIN=YANA-COMPUTERS
# This network, private, carrier, loopback, link-local (also a cloud's metadata), special use, multicast and reserved.
PRIVATE4="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3"

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

# Why this server cannot keep computers off its network; empty when it can.
unsupported() {
  local socket info
  socket="$(sed -n 's/^DOCKER_SOCKET=//p' "$ENV_FILE" 2>/dev/null | tail -1 || true)"
  if [ -n "$socket" ]; then export DOCKER_HOST="unix://$socket"; fi
  info="$(docker info --format '{{json .}}' 2>/dev/null)" || fail "Docker does not answer."
  case "$info" in
  *'"OperatingSystem":"Docker Desktop'*) echo desktop ;;
  *'name=rootless'*) echo rootless ;;
  *'"FirewallBackend":{"Driver":"nftables'*) echo nftables ;;
  *) if ! command -v iptables >/dev/null 2>&1 || ! [ -d /run/systemd/system ]; then echo system; fi ;;
  esac
}

# Writes the mode, and why it is open, to .env.
save() {
  local kept
  [ -f "$ENV_FILE" ] || return 0
  kept="$(grep -vE '^COMPUTERS_NETWORK(_REASON)?=' "$ENV_FILE")"
  # A file of its own first, so that a full disk never empties the one with the secrets.
  (umask 077 && printf '%s\nCOMPUTERS_NETWORK=%s\nCOMPUTERS_NETWORK_REASON=%s\n' "$kept" "$1" "$2" >"$ENV_FILE.new")
  if [ "$(id -u)" = 0 ]; then chown --reference="$ENV_FILE" "$ENV_FILE.new"; fi
  mv "$ENV_FILE.new" "$ENV_FILE"
}

# Takes the rules away, all of them when they are there twice.
clear_rules() {
  local tables="$1" from
  for from in INPUT DOCKER-USER; do
    while "$tables" -w -D "$from" -i "$FROM" -j "$CHAIN-$from" 2>/dev/null; do :; done
    "$tables" -w -F "$CHAIN-$from" 2>/dev/null || true
    "$tables" -w -X "$CHAIN-$from" 2>/dev/null || true
  done
}

set_rules() {
  local tables="$1" from range server protocol
  clear_rules "$tables"
  # Docker makes this chain too, and keeps what is in it.
  "$tables" -w -N DOCKER-USER 2>/dev/null || true
  for from in INPUT DOCKER-USER; do "$tables" -w -N "$CHAIN-$from"; done
  if [ "$tables" = iptables ]; then
    # Names are looked up with the name servers of this server, which are often on the private network, or on the server
    # itself, also in a container (--ctorigdst: the address before Docker's own forwarding).
    while read -r server; do
      case "$server" in *:* | 127.*) continue ;; esac
      for protocol in udp tcp; do
        for from in INPUT DOCKER-USER; do
          "$tables" -w -A "$CHAIN-$from" -p "$protocol" --dport 53 -m conntrack --ctorigdst "$server" -j RETURN
        done
      done
    done < <(awk '$1 == "nameserver" { print $2 }' /etc/resolv.conf)
    for range in $PRIVATE4; do "$tables" -w -A "$CHAIN-DOCKER-USER" -d "$range" -j DROP; done
  else
    # Computers have no IPv6.
    "$tables" -w -A "$CHAIN-DOCKER-USER" -j DROP
  fi
  # The server itself: nothing else.
  "$tables" -w -A "$CHAIN-INPUT" -j DROP
  for from in INPUT DOCKER-USER; do "$tables" -w -I "$from" 1 -i "$FROM" -j "$CHAIN-$from"; done
}

ENV_FILE="$(dirname "$0")/../.env"
# For ./install.sh, without sudo.
case "${1:-}" in
check)
  unsupported
  exit 0
  ;;
open)
  save open "${2:-}"
  exit 0
  ;;
esac

[ "$(id -u)" = 0 ] || fail "Run this with sudo."

case "${1:-}" in
apply)
  set_rules iptables
  if ip6tables -w -S INPUT >/dev/null 2>&1; then set_rules ip6tables; fi
  ;;
on)
  reason="$(unsupported)"
  [ -z "$reason" ] || fail "This server cannot do this ($reason)."
  install -m 755 "$0" "$COMMAND"
  cat >"$UNIT" <<UNITFILE
[Unit]
Description=Keeps the computers of Yana's assistants off the private network
After=network-online.target ufw.service firewalld.service netfilter-persistent.service
Before=docker.service

[Service]
Type=oneshot
ExecStart=$COMMAND apply

[Install]
WantedBy=docker.service
UNITFILE
  systemctl daemon-reload
  systemctl enable yana-restrict-computers.service >/dev/null 2>&1
  systemctl start yana-restrict-computers.service || fail "The rules could not be set. See: journalctl -u yana-restrict-computers"
  save restricted ""
  echo "Assistants' computers reach the internet only."
  [ "${2:-}" = quiet ] || echo "Finish with:  docker compose up -d"
  ;;
off)
  systemctl disable yana-restrict-computers.service >/dev/null 2>&1 || true
  clear_rules iptables
  clear_rules ip6tables
  rm -f "$UNIT" "$COMMAND"
  systemctl daemon-reload
  save open chosen
  echo "Assistants' computers reach this server and its private network too."
  echo "Finish with:  docker compose up -d"
  ;;
*) fail "Say on or off." ;;
esac
