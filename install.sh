#!/bin/sh
# Copies the mods into herdr-app, replacing older copies. The layout is added only if it isn't there yet:
# herdr-app saves your own changes to it, so an existing one is never replaced.
set -e
here=$(cd "$(dirname "$0")" && pwd)
dest="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$dest/mods" "$dest/layouts"
for m in "$here"/mods/*/; do
  name=$(basename "$m")
  mkdir -p "$dest/mods/$name"
  cp -R "$m". "$dest/mods/$name/"
  echo "mod $name"
done
for l in "$here"/layouts/*.json; do
  name=$(basename "$l")
  if [ -e "$dest/layouts/$name" ]; then echo "layout $name already there, kept"; else cp "$l" "$dest/layouts/"; echo "layout $name"; fi
done
