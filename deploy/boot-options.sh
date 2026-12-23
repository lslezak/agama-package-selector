#!/bin/sh
# Agama package selector: change Agama's boot options (SPECIFICATION.md §6.4, §10).
#
# Run by agama-package-selector-boot-options.service before Agama starts, because Agama reads its
# boot options only once, at its start. It appends to the boot options as Agama sees them:
#
#   inst.solver_testcase=1  the installation set is Agama's exact solver result instead of the
#                           zypper estimate
#   inst.remote=0           Agama's web server listens only on the loopback interface, so that the
#                           installer and the package data cannot be reached from the network
#
# An option given at boot is kept as it is: inst.remote=1 keeps the remote access.
#
# It always exits with 0: Agama starts the same way without the options.

CONF=${1:-/run/agama/cmdline.d/agama.conf}

if [ ! -f "$CONF" ]; then
  echo "$CONF does not exist; the boot options are not changed"
  exit 0
fi

# add_option <name> <value>
add_option() {
  # Agama's rule (kernel_cmdline.rs): whitespace-separated, case-insensitive keys.
  if grep -qiE "(^|[[:space:]])$1(=|[[:space:]]|\$)" "$CONF"; then
    echo "$1 is given at boot; it is not changed"
    return
  fi
  # dracut writes one option per line; do not glue ours to an unterminated last line.
  if [ -s "$CONF" ] && [ -n "$(tail -c 1 "$CONF")" ]; then
    echo >>"$CONF"
  fi
  if echo "$1=$2" >>"$CONF"; then
    echo "added $1=$2 to $CONF"
  else
    echo "could not add $1=$2 to $CONF"
  fi
}

add_option inst.solver_testcase 1
add_option inst.remote 0
exit 0
