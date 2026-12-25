#!/bin/sh
# Agama package selector: put the REST API gateway in front of Agama's web server (SPECIFICATION.md §6a.2).
#
#   gateway-setup.sh --boot      Agama has not started yet (agama-package-selector-boot-options.service)
#   gateway-setup.sh --restart   Agama is running: restart its web server. This RESETS THE INSTALLER, and
#                                everybody has to log in again (bootstrap.sh, npm run deploy)
#
# Agama's web server moves to 127.0.0.1:9180, and the gateway gets the ports 80 and 443. Only files in /run
# are written; no file of Agama is changed.
#
# Everything is checked before the first change. The exit status is 1 if the gateway cannot be used: then
# nothing was changed, and Agama runs as usual, without the package selector.

MODE=$1
# Only for the tests (scripts/test/packaging.test.ts): use the files below this directory.
ROOT=${APS_SETUP_ROOT:-}

NAME=agama-package-selector-gateway
LIB=/usr/lib/agama-package-selector
UNITS=$ROOT/run/systemd/system
AGAMA_UNIT=$ROOT/usr/lib/systemd/system/agama-web-server.service
DROPIN=$UNITS/agama-web-server.service.d/50-agama-package-selector.conf
CONF=$ROOT/run/agama/cmdline.d/agama.conf
ADDRESS=127.0.0.1:9180

fail() {
  echo "the gateway is not used: $1"
  echo "Agama's web server is not changed; the package selector is not available"
  exit 1
}

case "$MODE" in
  --boot | --restart) ;;
  *)
    echo "usage: gateway-setup.sh --boot | --restart"
    exit 2
    ;;
esac

if [ -e "$DROPIN" ]; then
  echo "the gateway is already set up"
  exit 0
fi

# 1. The checks.
timeout 30 node "$ROOT$LIB/gateway.mjs" --check || fail "gateway.mjs does not work here"

# 23DC is 9180, 0A is the state LISTEN. The columns are: number, local address, remote address, state.
if cat "$ROOT/proc/net/tcp" "$ROOT/proc/net/tcp6" 2>/dev/null |
  grep -qE '^ *[0-9]+: [0-9A-F]+:23DC [0-9A-F]+:[0-9A-F]+ 0A '; then
  fail "another program uses the port 9180"
fi

[ "$(grep -c '^ExecStart=' "$AGAMA_UNIT" 2>/dev/null)" = 1 ] || fail "no single ExecStart= in $AGAMA_UNIT"
# The installed line with other addresses, because the rest of it differs between Agama versions.
exec_start=$(sed -n "s|addr='[^']*'|addr='--address $ADDRESS'|g; /^ExecStart=/p" "$AGAMA_UNIT")
case "$exec_start" in
  *\\) fail "the ExecStart= in $AGAMA_UNIT has more than one line" ;;
  *"--address $ADDRESS"*) ;;
  *) fail "no addresses found in the ExecStart= of $AGAMA_UNIT" ;;
esac
if printf '%s\n' "$exec_start" | grep -qE ':(80|443)([^0-9]|$)'; then
  fail "cannot replace all addresses in the ExecStart= of $AGAMA_UNIT"
fi

# 2. The units. A failure from here on removes them again.
undo() {
  rm -f "${DROPIN:?}" "${UNITS:?}/${NAME:?}.socket"
  [ -z "$copied" ] || rm -f "${UNITS:?}/${NAME:?}.service"
  systemctl daemon-reload
  fail "$1"
}

mkdir -p "$UNITS/agama-web-server.service.d" || fail "cannot create $UNITS"
copied=
# The RPM installs the service unit; the other deployments have it only next to the program.
if [ ! -e "$ROOT/usr/lib/systemd/system/$NAME.service" ]; then
  copied=1
  cp "$ROOT$LIB/$NAME.service" "$UNITS/" || undo "cannot install $NAME.service"
fi

# First the addresses for HTTP, then the same ones for HTTPS: the gateway relies on this order.
# The test for inst.remote=0 is the one of agama-web-server.service.
if grep -q '\binst.remote=0\b' "$CONF" 2>/dev/null; then
  hosts=127.0.0.1:
  if grep -q '^0\{31\}1 ' "$ROOT/proc/net/if_inet6" 2>/dev/null; then hosts="$hosts [::1]:"; fi
  echo "remote access is turned off (inst.remote=0)"
else
  hosts=all
fi
{
  echo "# Written by $LIB/gateway-setup.sh"
  echo "[Unit]"
  echo "Description=Agama package selector: the ports of the installer's web server"
  # A gateway that fails again and again must not close the sockets.
  echo "StartLimitIntervalSec=0"
  echo
  echo "[Socket]"
  for port in 80 443; do
    for host in $hosts; do echo "ListenStream=${host#all}$port"; done
  done
  echo "TriggerLimitIntervalSec=0"
} >"$UNITS/$NAME.socket" || undo "cannot write $NAME.socket"

{
  echo "# Written by $LIB/gateway-setup.sh"
  echo "[Unit]"
  echo "Wants=$NAME.socket $NAME.service"
  # For the restart: systemd stops the old web server, which still has the ports, before it opens them.
  echo "After=$NAME.socket"
  echo
  echo "[Service]"
  echo "ExecStart="
  printf '%s\n' "$exec_start"
} >"$DROPIN" || undo "cannot write $DROPIN"

systemctl daemon-reload || undo "systemctl daemon-reload failed"
echo "the gateway gets the ports 80 and 443, Agama's web server moves to $ADDRESS"

# 3. Start it.
if [ "$MODE" = --boot ]; then
  # Agama's start is already planned, without the new Wants=.
  systemctl start --no-block "$NAME.socket" "$NAME.service"
  exit 0
fi
# As a unit of its own, because the restart ends everything that Agama started, also this script. Agama then
# has new login tokens: the kiosk script of the live system starts a new browser with one.
systemd-run --quiet --collect --unit=agama-package-selector-switch /bin/sh -c \
  'systemctl restart agama-web-server.service; pkill -f "^[^ ]*/firefox --profile /root/[.]mozilla/firefox/profile"; true' ||
  undo "cannot restart Agama's web server"
echo "restarting Agama's web server"
