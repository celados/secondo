# cua-driver, patched

Secondo.app ships [trycua/cua](https://github.com/trycua/cua)'s `cua-driver` at the
tag in `scripts/build-driver.sh` plus one patch.

- `sent-at-us.patch`: a click's result carries `sent_at_us`, the host-clock
  microseconds (`CLOCK_UPTIME_RAW`) just before the press left the driver. The
  recording needs it. Asked for upstream in
  [trycua/cua#11218](https://github.com/trycua/cua/issues/11218); once that
  ships, move the tag and delete the patch.

To change it, edit the checkout `scripts/build-driver.sh` leaves in
`.build/cua-driver`, run its tests, and write `git diff --binary` back here.
