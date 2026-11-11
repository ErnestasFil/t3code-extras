#!/bin/sh
# Stands in for launchctl in tests. The job counts as loaded while $FAKE_LAUNCHCTL_STATE exists.
# FAKE_LAUNCHCTL_MODE=stuck: bootout fails and the job stays loaded; broken: print itself fails.
case "$1" in
  print)
    [ "$FAKE_LAUNCHCTL_MODE" = broken ] && exit 1
    [ -f "$FAKE_LAUNCHCTL_STATE" ] && exit 0
    exit 113 ;;
  bootstrap) touch "$FAKE_LAUNCHCTL_STATE" ;;
  bootout)
    [ "$FAKE_LAUNCHCTL_MODE" = stuck ] && { echo "Boot-out failed: 5: Input/output error" >&2; exit 5; }
    rm -f "$FAKE_LAUNCHCTL_STATE" ;;
esac
