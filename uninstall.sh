#!/bin/bash
# Macht install.sh rückgängig: setzt die Karte auf Normal zurück und entfernt alle Systemdateien.
# Aufruf:  sudo ./uninstall.sh
# Das Widget entfernst du ohne sudo: kpackagetool6 -t Plasma/Applet -r local.gpumodus
set -uo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Bitte mit sudo ausführen: sudo $0" >&2; exit 1; }

HELPER=/usr/local/bin/gpu-modus

# Zurück auf den Zustand nach dem Booten: Profil BOOTUP_DEFAULT, Standard-Leistungsgrenze und – über
# "normal" – Takt, Lüfter und Spannung auf Werkseinstellung (vorher die Spannungsstufe vergessen)
rm -f /run/gpu-modus/spannung /var/lib/gpu-modus/spannung
if [ -x "$HELPER" ]; then
    "$HELPER" normal || echo "Warnung: Zurücksetzen auf Normal fehlgeschlagen – spätestens ein Neustart stellt den Standard her" >&2
fi

systemctl stop gpu-modus-auto.service 2>/dev/null
systemctl disable gpu-modus.service 2>/dev/null
rm -f /etc/sudoers.d/gpu-modus \
      /etc/systemd/system/gpu-modus.service \
      /etc/systemd/system/gpu-modus-auto.service \
      /usr/lib/systemd/system-sleep/gpu-modus \
      "$HELPER" \
      /run/gpu-modus.lock
rm -rf /var/lib/gpu-modus /run/gpu-modus
systemctl daemon-reload

echo "GPU-Modus (Systemteil) entfernt, Karte steht auf Normal."
