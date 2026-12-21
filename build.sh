#!/usr/bin/env bash
# Baut dist/gpumodus-<ver>.plasmoid
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(sed -nE 's/.*"Version": "([^"]+)".*/\1/p' plasma6/metadata.json)
mkdir -p dist
OUT="$PWD/dist/gpumodus-$VERSION.plasmoid"
rm -f "$OUT"
if command -v zip >/dev/null; then
    (cd plasma6 && zip -qr "$OUT" metadata.json contents)
else
    (cd plasma6 && bsdtar --format zip -cf "$OUT" metadata.json contents)
fi
echo "$OUT"
