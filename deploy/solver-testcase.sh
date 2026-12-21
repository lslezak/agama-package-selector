#!/bin/sh
# Agama package selector: turn on Agama's solver testcase (SPECIFICATION.md §6.4).
#
# Run by agama-package-selector-testcase.service before Agama starts, because Agama reads its
# boot options only once, at its start. It appends inst.solver_testcase=1 to the boot options
# as Agama sees them, so the installation set is Agama's exact solver result instead of the
# zypper estimate. An inst.solver_testcase option given at boot (also =0) is kept as it is.
#
# It always exits with 0: Agama starts the same way without the option.

CONF=${1:-/run/agama/cmdline.d/agama.conf}
OPTION=inst.solver_testcase

if [ ! -f "$CONF" ]; then
  echo "$CONF does not exist; the boot options are not changed"
  exit 0
fi
# Agama's rule (kernel_cmdline.rs): whitespace-separated, case-insensitive keys.
if grep -qiE "(^|[[:space:]])$OPTION(=|[[:space:]]|\$)" "$CONF"; then
  echo "$OPTION is given at boot; the boot options are not changed"
  exit 0
fi
# dracut writes one option per line; do not glue ours to an unterminated last line.
if [ -s "$CONF" ] && [ -n "$(tail -c 1 "$CONF")" ]; then
  echo >>"$CONF"
fi
if echo "$OPTION=1" >>"$CONF"; then
  echo "added $OPTION=1 to $CONF"
else
  echo "could not add $OPTION=1 to $CONF; the installation set will be estimated"
fi
exit 0
