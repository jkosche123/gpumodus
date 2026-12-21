#!/bin/bash
# Installiert den root-Teil von GPU-Modus: Helfer, sudoers-Regel, systemd-Unit, Aufwach-Haken.
# Aufruf:  sudo ./install.sh
# Das Widget selbst installierst du ohne sudo: ./build.sh && kpackagetool6 -t Plasma/Applet -i dist/gpumodus-*.plasmoid
set -euo pipefail
cd "$(dirname "$0")"

[ "$(id -u)" -eq 0 ] || { echo "Bitte mit sudo ausführen: sudo $0" >&2; exit 1; }
USER_NAME=${SUDO_USER:-}
if [ -z "$USER_NAME" ] || [ "$USER_NAME" = root ]; then
    echo "Bitte als normaler Benutzer mit sudo aufrufen (SUDO_USER fehlt)" >&2
    exit 1
fi
id "$USER_NAME" >/dev/null

HELPER=/usr/local/bin/gpu-modus
SUDOERS=/etc/sudoers.d/gpu-modus
UNIT=/etc/systemd/system/gpu-modus.service
AUTO_UNIT=/etc/systemd/system/gpu-modus-auto.service
SLEEP_HOOK=/usr/lib/systemd/system-sleep/gpu-modus

install -D -o root -g root -m 0755 system/gpu-modus "$HELPER"
install -D -o root -g root -m 0644 system/gpu-modus.service "$UNIT"
install -D -o root -g root -m 0644 system/gpu-modus-auto.service "$AUTO_UNIT"
install -D -o root -g root -m 0755 system/gpu-modus.sleep "$SLEEP_HOOK"
install -d -o root -g root -m 0755 /var/lib/gpu-modus

# Ohne Passwort erlaubt: genau diese festen Aufrufe, sonst nichts (sudo vergleicht die Argumente exakt)
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
cat > "$TMP" <<EOF
# GPU-Modus-Widget: Grafikkarten-Modus ohne Passwort umschalten, nur diese festen Aufrufe
$USER_NAME ALL=(root) NOPASSWD: $HELPER stromsparen, $HELPER normal, $HELPER spiel, $HELPER ki, $HELPER automatik, \\
    $HELPER spannung-aus, $HELPER spannung-25, $HELPER spannung-50, $HELPER spannung-75, $HELPER spannung-bestaetigen
EOF
visudo -cqf "$TMP" || { echo "sudoers-Regel ist ungültig, nichts geändert" >&2; exit 1; }
install -o root -g root -m 0440 "$TMP" "$SUDOERS"

systemctl daemon-reload
systemctl enable gpu-modus.service
# bei einem Update läuft eine aktive Automatik mit dem neuen Helfer weiter
systemctl try-restart gpu-modus-auto.service

echo
echo "Installiert:"
echo "  $HELPER"
echo "  $SUDOERS  (für $USER_NAME, nur die Modi und die festen Spannungsstufen)"
echo "  $UNIT  (setzt den Modus beim Start)"
echo "  $AUTO_UNIT  (Automatik, läuft nur, wenn sie gewählt ist)"
echo "  $SLEEP_HOOK  (setzt ihn nach dem Aufwachen)"
echo
"$HELPER" status
