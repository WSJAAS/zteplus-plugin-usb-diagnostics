#!/bin/sh
# Build with the official ZTEPlus tool. Stage only the runtime assets.
set -eu
root=$(CDPATH='' cd "$(dirname "$0")/.." && pwd)
src=${ZTEPLUS_ROOT:-"$root/../zteplus"}
stage=$(mktemp -d)
cleanup() {
  rm -f "$stage/manifest.json" "$stage/web/"*.js "$stage/web/index.html" "$stage/web/style.css"
  rmdir "$stage/web" "$stage"
}
mkdir "$stage/web"
trap cleanup EXIT
cp "$root/plugin/manifest.json" "$stage/"
for asset in index.html style.css app.js archive.js host.js; do
  cp "$root/plugin/web/$asset" "$stage/web/"
done

rpkg() {
  if [ -n "${RPKG:-}" ]; then
    "$RPKG" "$@"
  else
    (cd "$src/src/zteplus" && go run -buildvcs=false ./cmd/rpkg "$@")
  fi
}
file=usb-diagnostics-any.rpkg
mkdir -p "$root/dist"
rpkg lint -dir "$stage" >/dev/null
rpkg pack -dir "$stage" -out "$root/dist/$file" >/dev/null
rpkg verify -in "$root/dist/$file" >/dev/null
(cd "$root/dist" && sha256sum "$file" > SHA256SUMS && sha256sum -c SHA256SUMS && wc -c "$file")
