#!/usr/bin/env bash
# Baut nach dist/:
#   gpumodus-<ver>.plasmoid          Plasma 6
#   gpumodus-plasma5-<ver>.plasmoid  Plasma 5
#   gpumodus-cinnamon-<ver>.zip      Cinnamon (zum Entpacken nach ~/.local/share/cinnamon/applets/)
# und, wenn dpkg-deb da ist, .deb-Pakete für alle drei. Mit --deb ohne dpkg-deb werden die .deb-Pakete
# im Docker-Image debian:trixie gebaut.
# Die .deb-Pakete enthalten nur das Widget; den Systemteil installiert weiter „sudo ./install.sh“.
set -euo pipefail

cd "$(dirname "$0")"
VERSION="1.1"
PLUGIN_ID="local.gpumodus"
CINNAMON_UUID="gpumodus@local"
APPLET="cinnamon/$CINNAMON_UUID"
DIST="dist"

MODE="all"
case "${1:-}" in
    --deb) MODE="deb" ;;
    --deb-only) MODE="deb-only" ;;
    "") ;;
    *) echo "Aufruf: $0 [--deb]" >&2; exit 2 ;;
esac

# gemeinsame Logik und Symbole müssen in allen drei Varianten gleich sein
for copy in plasma5/contents/code/parse.js "$APPLET/parse.js"; do
    if ! cmp -s "$copy" plasma6/contents/code/parse.js; then
        echo "$copy unterscheidet sich von plasma6/contents/code/parse.js – bitte angleichen" >&2
        exit 1
    fi
done
for svg in plasma6/contents/icons/*.svg; do
    name="$(basename "$svg")"
    if ! cmp -s "$svg" "plasma5/contents/icons/$name" || ! cmp -s "$svg" "$APPLET/icons/$name"; then
        echo "Symbol $name unterscheidet sich zwischen den Varianten – bitte angleichen" >&2
        exit 1
    fi
done
for file in plasma5/metadata.json plasma6/metadata.json "$APPLET/metadata.json"; do
    if ! grep -q "\"[Vv]ersion\": \"$VERSION\"" "$file"; then
        echo "$file hat nicht Version $VERSION" >&2
        exit 1
    fi
done

mkdir -p "$DIST"
DIST_ABS="$PWD/$DIST"

# Quellen mit festen Rechten zusammenstellen
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -r plasma5 plasma6 "$STAGE/"
mkdir -p "$STAGE/share/cinnamon/applets"
cp -r "$APPLET" "$STAGE/share/cinnamon/applets/"
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +

zip_dir() {
    local dir="$1" out="$2"
    shift 2
    rm -f "$out"
    if command -v zip >/dev/null; then
        (cd "$dir" && zip -qr "$out" "$@")
    elif command -v bsdtar >/dev/null; then
        (cd "$dir" && bsdtar --format zip -cf "$out" "$@")
    else
        echo "Weder zip noch bsdtar gefunden – bitte eines davon installieren" >&2
        exit 1
    fi
}

build_deb() {
    local name="$1" depends="$2" conflicts="$3" section="$4" description="$5" src="$6" dest="$7"
    local root
    root="$(mktemp -d)"
    mkdir -p "$root/DEBIAN" "$root/usr/share/$dest"
    cp -r "$src"/. "$root/usr/share/$dest/"
    chmod 755 "$root"
    find "$root/usr" -type d -exec chmod 755 {} +
    find "$root/usr" -type f -exec chmod 644 {} +
    {
        echo "Package: $name"
        echo "Version: $VERSION"
        echo "Architecture: all"
        echo "Maintainer: GPU-Modus <noreply@localhost>"
        echo "Depends: $depends"
        if [ -n "$conflicts" ]; then
            echo "Conflicts: $conflicts"
            echo "Replaces: $conflicts"
        fi
        echo "Section: $section"
        echo "Priority: optional"
        echo "Installed-Size: $(du -sk "$root/usr" | cut -f1)"
        echo "Description: $description"
        echo " Switches the power mode of an AMD Radeon card (power saving, normal, game, AI,"
        echo " automatic) and shows load, power draw, temperature and clock. Switching needs"
        echo " the system part from the project (sudo ./install.sh), which is not in this package."
    } > "$root/DEBIAN/control"
    rm -f "$DIST/${name}_${VERSION}_all.deb"
    dpkg-deb --root-owner-group --build "$root" "$DIST/${name}_${VERSION}_all.deb" >/dev/null
    rm -rf "$root"
}

build_debs() {
    build_deb gpumodus-plasma5 "plasma-workspace (<< 4:6.0)" gpumodus-plasma6 kde \
        "GPU power mode widget for the Plasma 5 panel" "$STAGE/plasma5" "plasma/plasmoids/$PLUGIN_ID"
    build_deb gpumodus-plasma6 "plasma-workspace (>= 4:6.0)" gpumodus-plasma5 kde \
        "GPU power mode widget for the Plasma 6 panel" "$STAGE/plasma6" "plasma/plasmoids/$PLUGIN_ID"
    build_deb gpumodus-cinnamon "cinnamon" "" x11 \
        "GPU power mode applet for the Cinnamon panel" "$STAGE/share/cinnamon/applets/$CINNAMON_UUID" "cinnamon/applets/$CINNAMON_UUID"
}

if [ "$MODE" = "deb-only" ]; then
    build_debs
    exit 0
fi

zip_dir "$STAGE/plasma6" "$DIST_ABS/gpumodus-$VERSION.plasmoid" metadata.json contents
zip_dir "$STAGE/plasma5" "$DIST_ABS/gpumodus-plasma5-$VERSION.plasmoid" metadata.json contents
zip_dir "$STAGE/share/cinnamon/applets" "$DIST_ABS/gpumodus-cinnamon-$VERSION.zip" "$CINNAMON_UUID"

if command -v dpkg-deb >/dev/null; then
    build_debs
elif [ "$MODE" = "deb" ]; then
    # dpkg-deb gibt es z. B. unter Arch nicht: im Debian-Container bauen, als eigener Benutzer
    docker run --rm -v "$PWD:/src" -w /src -u "$(id -u):$(id -g)" debian:trixie ./build.sh --deb-only
else
    echo "Hinweis: dpkg-deb nicht gefunden – .deb-Pakete übersprungen (./build.sh --deb baut sie per Docker)" >&2
fi

ls -1 "$DIST"
