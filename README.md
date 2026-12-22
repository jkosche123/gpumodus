# GPU-Modus

Panel-Widget für AMD-Radeon-Karten (amdgpu), für **Plasma 6**, **Plasma 5** und **Cinnamon** (Linux Mint). Damit wählst du per Klick einen von vier Energiemodi oder die **Automatik**, die selbst je nach Last umschaltet. Das Widget zeigt live Auslastung, Verbrauch, Temperatur und Takt der Karte.

![Popup](doc/popup.png)

## Die Modi

Gemessen an der RX 7700 XT/7800 XT (Navi 32) im PC. Der Treiber lässt die Leistungsgrenze nur zwischen **212 W und 280 W** zu, Standard ist 236 W. Weiter herunter geht es per `power1_cap` nicht.

| Modus | Power-Profil | Leistungsgrenze | Gedacht für |
|---|---|---|---|
| **Stromsparen** | `BOOTUP_DEFAULT` | Minimum (212 W) | Desktop, Video, leichte Spiele |
| **Normal** | `BOOTUP_DEFAULT` | Standard (236 W) | Zustand nach dem Start, Werkseinstellung |
| **Spiel** | `3D_FULL_SCREEN` | Maximum (280 W) | Spiele, volle Leistung |
| **KI** | `COMPUTE` | Standard − 7 % (219 W) | lange Rechenlast (Ollama, ROCm) |

Dazu kommen Taktgrenze und Lüfter. Beides wird über die Overdrive-Tabelle gesetzt (`pp_od_clk_voltage`, `gpu_od/fan_ctrl/`, braucht `amdgpu.ppfeaturemask`):

| Modus | GPU-Höchsttakt | Lüfter-Zieltemperatur (Hotspot) | Lüfter-Stopp unter |
|---|---|---|---|
| **Stromsparen** | 1800 MHz | 95 °C (leiser) | 60 °C |
| **Normal** | Werkseinstellung (2660 MHz) | Werkseinstellung (87 °C) | Werkseinstellung (55 °C) |
| **Spiel** | Werkseinstellung | 80 °C (kühler) | 50 °C |
| **KI** | 2000 MHz | 85 °C | Werkseinstellung |

- Der Wechsel in einen Modus setzt erst die ganze Overdrive-Tabelle auf Werkseinstellung (`r`). Dann kommen die Vorgaben des Modus dazu, dann wird einmal übernommen (`c`). **Normal ist damit immer genau die Werkseinstellung**, bis auf eine gewählte Spannungsabsenkung (siehe unten).
- Der Lüfter regelt weiter selbst über die Firmware. Die Lüfterkurve und Zero-RPM bleiben unangetastet, verstellt werden nur Zieltemperatur und Stopp-Temperatur.
- Den Speichertakt übertaktet das Widget nicht, weil sich Speicherfehler erst spät zeigen.
- Für KI gilt: LLM-Rechnen hängt vor allem am Speicher. Ein niedrigerer GPU-Takt spart deshalb viel Strom bei kaum weniger Tokens pro Sekunde. Gemessen mit ollama und `gemma3:12b` (500 Tokens, gleiche Anfrage, je zweimal):

  | Einstellung | Tokens/s | Watt unter Last | Tokens/s je 100 W |
  |---|---|---|---|
  | Normal (2660 MHz, 236 W) | 45,7 | 236 | 19,4 |
  | 2200 MHz, 219 W | 44,0 | 168 | 26,2 |
  | **KI: 2000 MHz, 219 W** | 43,1 | 144 | 30,0 |
  | 1800 MHz, 212 W | 42,2 | 130 | 32,3 |

  KI nutzt 2000 MHz als Mittelweg: Bei langen Kontexten hängt die Prompt-Verarbeitung stärker am GPU-Takt als die Textausgabe.

**Leerlauf je Modus** (gemessen, schwankt je nach Desktop um einige Watt): Stromsparen 8–11 W, Normal 11–12 W, Spiel und KI 10–19 W. Die Profile `3D_FULL_SCREEN` und `COMPUTE` halten die Karte im Leerlauf etwas wacher. Wer die Karte oft ruhen lässt, nimmt Stromsparen oder die Automatik, die Spiel und KI nur unter Last wählt. Der Lüfter steht im Leerlauf in allen Modi.

**Warum Stromsparen nicht `POWER_SAVING` nutzt:** Gemessen hält dieses Profil die Karte im Leerlauf bei 19–22 W. Mit dem Werksprofil sind es 11–12 W, mit `COMPUTE` und Taktgrenze 12,6 W. Stromsparen spart deshalb über die Taktgrenze (1800 MHz) und die niedrigste Leistungsgrenze. Beides greift erst unter Last, im Leerlauf bleibt die Karte so sparsam wie ab Werk.

Alle Modi lassen `power_dpm_force_performance_level` auf `auto`. Die Stufe `low` habe ich bewusst nicht genommen: Sie hält die Karte auch unter Last auf dem niedrigsten Takt, sodass Spiele kaum noch laufen. Im Leerlauf spart sie nichts, denn die Karte ist dort ohnehin schon auf der niedrigsten Stufe (11–12 W, Lüfter aus). Untertakten über `pp_od_clk_voltage` ist auch nicht dabei, weil OD-Änderungen bei RDNA3 den Lüfter-Stillstand im Leerlauf beeinflussen können.

Die Watt-Werte werden nicht fest eingetragen. Der Helfer rechnet sie bei jedem Aufruf aus `power1_cap_min`, `_default` und `_max` aus. Auf einer anderen Karte passen sie also automatisch.

Der Treiber rundet die Grenze: Bei Spiel stehen nach dem Schreiben von 280 W dort 278 W. Widget und Automatik lassen deshalb 5 W Spielraum, bevor sie eine Abweichung melden.

Hinweis zu KI: Wenn ROCm rechnet, schaltet der Kernel selbst zusätzlich `COMPUTE` zu. Im Popup stehen dann eventuell zwei aktive Profile, das ist normal.

## Spannungsabsenkung (Undervolt)

Eine eigene, vorsichtige Einstellung, unabhängig vom Modus. Sie bietet feste Stufen **Aus, −25, −50 und −75 mV** (`VDDGFX_OFFSET`). Das Widget kann keine freien Werte schicken.

- **Risiko:** Zu wenig Spannung kann Bildfehler, Abstürze von Spielen oder des ganzen Systems verursachen. Das Widget weist im Popup darauf hin.
- **Sicherheitsnetz:** Eine neu gewählte Stufe steht nur in `/run/gpu-modus/spannung` und gilt nur bis zum Neustart. Ein Absturz ist also mit einem Neustart behoben.
- **Bestätigen:** Erst nach längerem Test unter Last (Spiel, KI) „als stabil bestätigen“ klicken bzw. `sudo gpu-modus spannung-bestaetigen` aufrufen. Dann steht die Stufe in `/var/lib/gpu-modus/spannung` und wird beim Start gesetzt.
- Wird danach eine neue Stufe probiert, bleibt bis zu deren Bestätigung die alte bestätigte für den nächsten Start. „Aus“ vergisst auch die bestätigte Stufe.
- Die Stufe gilt in allen Modi. Die Automatik schaltet sie nie um und geht nie tiefer.

Vorschlag zum Vorgehen: mit −50 mV einen Abend spielen und eine längere ollama-Sitzung laufen lassen. Bleibt alles stabil, bestätigen.

## Automatik

Der fünfte Modus. Ein kleiner root-Dienst (`gpu-modus-auto.service`) misst alle 2 s und wählt einen der vier Modi. Der Treiber taktet in jedem Modus selbst nach Last. Die Automatik wählt das passende Power-Profil, die Grenze, die Taktgrenze und die Lüftervorgabe des jeweiligen Modus. Die Spannung fasst sie nie an.

| Lage | Modus |
|---|---|
| Auslastung unter 10 % seit 60 s | Stromsparen |
| Auslastung ab 10 % (2 Messungen in Folge) | Normal |
| ab 50 % für 6 s, überwiegend 3D-Arbeit | Spiel |
| ab 50 % für 6 s, überwiegend Compute-Arbeit oder ROCm (`/dev/kfd`) | KI |

**Erkennung:** Die Automatik vergleicht die Auslastung mit den GPU-Zeiten pro Prozess aus `/proc/*/fdinfo` (`drm-engine-gfx`, `drm-engine-compute`).

- Erklärt die 3D-Zeit mindestens die Hälfte der Last, ist es ein Spiel. Der Grund nennt den Prozess, z. B. „Automatik → Spiel (cyberpunk2077, 97 % Last)“.
- ROCm-Arbeit (ollama) taucht in diesen Zählern nicht auf. Hohe Last ohne 3D-Anteil und ein Prozess mit offenem `/dev/kfd` bedeuten deshalb KI, z. B. „Automatik → KI (ollama, 95 % Last)“.
- Vulkan-Compute (z. B. llama.cpp mit Vulkan) erkennt sie direkt am Compute-Zähler.

**Hysterese:** Hochschalten nach 6 s, zurück erst 30 s nach der letzten hohen Messung. Danach Normal, nach weiteren 30 s ohne Last Stromsparen. Die Begründung zeigt währenddessen einen Countdown („Nachlauf noch 14 s“).

**Leerlauf:** Unter 50 % Last liest der Dienst nur `gpu_busy_percent`, die Prozesse sieht er sich nur bei hoher Last an. Im Leerlauf steht die Karte auf Stromsparen. Dieselbe Einstellung lässt sich auch von Hand wählen, die Automatik verbraucht dort also nicht mehr als dieser Modus.

**Ein- und ausschalten:**

- Automatik wählen: Der Dienst startet und ist ab dann bei jedem Systemstart aktiv.
- Einen der vier Modi von Hand wählen: Die Automatik geht aus.
- Nach dem Aufwachen startet der Dienst neu. Alle 30 s prüft er außerdem, ob die Karte noch den gewählten Modus hat.

Was der Dienst gewählt hat, steht in `/run/gpu-modus/auto-modus` und `auto-grund`. Das Widget zeigt es als „Automatik → KI“ mit dem Grund darunter, im Panel trägt das Modus-Symbol ein kleines „A“. Protokoll:

```bash
journalctl -t gpu-modus -u gpu-modus-auto -f
```

Die Schwellen stehen oben in `system/gpu-modus` (`BUSY_MID`, `BUSY_HIGH`, `HIGH_HOLD`, `MID_HOLD` …). `tests/automatik-sim.sh` spielt einen Lastverlauf ohne Karte und ohne root durch.

## Bedienung

- **Klick aufs Modus-Symbol:** schaltet reihum weiter: Automatik → Stromsparen → Normal → Spiel → KI → Automatik. Die Spannungsabsenkung ist nicht Teil dieser Reihe. Eine kurze Plasma-Einblendung (unter Cinnamon eine flüchtige Benachrichtigung, die bei jedem Schritt aktualisiert wird) zeigt den neuen Modus. Schnelles Mehrfachklicken schickt nie mehrere Befehle gleichzeitig an den Helfer: Während ein Wechsel läuft, wird nur das Ziel vorgemerkt. In den Einstellungen abschaltbar.
- **Klick daneben (auf die Werte) oder Mittelklick:** öffnet die Details (Cinnamon: nur Linksklick).
- **Mausrad:** nach oben nächster, nach unten voriger Modus.
- **Rechtsklick:** Menü mit „Details anzeigen“, Schnellwahl der Modi und den Einstellungen.
- **Panel:** Symbol des aktiven Modus, daneben die Auslastung wie bei LightMon als Balken mit „GPU 7%“, dann Verbrauch und Hotspot-Temperatur. In den Einstellungen lässt sich das ändern, z. B. GPU-Takt einblenden oder den Messtakt anpassen. Ein rotes Symbol heißt: Die Karte weicht vom gewählten Modus ab.
- **Popup (kompakt):** die vier Modus-Knöpfe mit Watt, Takt- und Lüftervorgabe in einer Zeile (Beschreibung und Power-Profil im Tooltip), darunter Automatik, dann vier Kacheln, ganz unten die Spannungsabsenkung mit kurzem Warnhinweis (ausführlich im Tooltip) und vier Kacheln mit Verlaufskurve (Auslastung mit VRAM, Verbrauch mit Grenze, Temperatur mit Chip/Speicher/Lüfter, GPU- und Speichertakt).
- **Tooltip:** alle Werte auf einen Blick.

Das Widget liest nur sysfs. Nur zum Umschalten ruft es `sudo -n /usr/local/bin/gpu-modus <modus>` auf.

- **Leichte Messung** (jeder Takt): ein einziger `grep` über Auslastung, Verbrauch, Temperaturen, Takt, Lüfter und Modus.
- **Vollständige Messung** (ein `awk`): zusätzlich Power-Profil, Overdrive-Tabelle (Taktgrenze, Spannung), Lüftervorgaben und Grenzen. Sie ändern sich nur beim Moduswechsel. Das Widget liest sie beim Öffnen des Popups, gleich nach jedem Wechsel und sonst alle 30 s (bei offenem Popup alle 10 s). Dazwischen gelten die Werte der letzten vollständigen Messung.
- Grund: `pp_power_profile_mode` braucht im Treiber allein etwa 2 ms, `power1_cap` 0,5 ms, jede andere Datei rund 25 µs. Gemessen an der RX 7800 XT: leichte Messung 2,8 ms, vollständige 6,8 ms, vorher (sieben Prozesse pro Takt, immer alles) rund 10 ms.
- Ändert ein anderes Programm Profil oder Grenze, zeigt das rote Symbol es deshalb spätestens nach 30 s.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `plasma6/` | das Plasmoid (`local.gpumodus`) für Plasma 6 |
| `plasma5/` | dasselbe für Plasma 5 (Qt 5, `PlasmaCore.DataSource`, Menü über `plasmoid.setAction`) |
| `cinnamon/gpumodus@local/` | Cinnamon-Applet (`applet.js`, `settings-schema.json`, `stylesheet.css`) |
| `system/gpu-modus` | Helfer (Bash), setzt Profil und Grenze, merkt sich den Modus |
| `system/gpu-modus.service` | stellt den Modus beim Systemstart wieder her (bei Automatik: startet den Dienst) |
| `system/gpu-modus-auto.service` | Automatik-Dienst |
| `system/gpu-modus.sleep` | stellt ihn nach dem Aufwachen wieder her |
| `install.sh` / `uninstall.sh` | Systemteil installieren bzw. entfernen (mit sudo) |
| `build.sh` | baut die Pakete für alle drei Desktops nach `dist/` |
| `packaging/arch/PKGBUILD` | Arch-/CachyOS-Paket für Plasma 6, lädt das Plasmoid aus dem GitHub-Release |
| `tests/` | `node --test`: Parser, Helfer, Automatik- und Overdrive-Simulation, Gleichstand der drei Varianten |

Die Logik (sysfs-Befehl, Auswertung, Modus-Reihenfolge, Leistungsgrenzen, Fehlermeldungen) steht in `parse.js`. Die Datei ist in allen drei Varianten **byte-gleich**: `plasma6/contents/code/parse.js` ist das Original, `plasma5/contents/code/` und `cinnamon/gpumodus@local/` haben Kopien. `build.sh` und die Tests brechen ab, wenn sie auseinanderlaufen. Cinnamon lädt sie mit `new Function()`, nachdem die QML-Zeile `.pragma library` entfernt ist. Änderungen also immer in plasma6 machen und danach kopieren:

```bash
cp plasma6/contents/code/parse.js plasma5/contents/code/ && cp plasma6/contents/code/parse.js cinnamon/gpumodus@local/
```

### Rechte

Die sysfs-Dateien brauchen root. `install.sh` legt `/etc/sudoers.d/gpu-modus` an und erlaubt deinem Benutzer ohne Passwort **genau diese festen Aufrufe**:

```
/usr/local/bin/gpu-modus stromsparen | normal | spiel | ki | automatik
/usr/local/bin/gpu-modus spannung-aus | spannung-25 | spannung-50 | spannung-75 | spannung-bestaetigen
```

sudo vergleicht die Argumente exakt. Andere Argumente fragen nach dem Passwort, freie Werte sind nicht möglich. Der Helfer selbst nimmt auch nur diese Wörter an und ermittelt die Watt-Werte aus den Treibergrenzen. Die Regel wird vor dem Installieren mit `visudo -c` geprüft.

### Neustart

Der gewählte Modus steht in `/var/lib/gpu-modus/modus`. `gpu-modus.service` setzt ihn beim Start erneut. Der Dienst wartet bis zu 30 s auf amdgpu und tut bei „normal“ nichts. Der Haken in `/usr/lib/systemd/system-sleep/` setzt den Modus nach dem Aufwachen noch einmal.

## Installieren

Systemteil (einmal, mit Passwort):

```bash
sudo ./install.sh
```

Der Systemteil ist für alle Desktops gleich. Danach das Widget (ohne sudo) bauen:

```bash
./build.sh
```

Das legt in `dist/` ab: `gpumodus-1.1.plasmoid` (Plasma 6), `gpumodus-plasma5-1.1.plasmoid` und `gpumodus-cinnamon-1.1.zip`. Gibt es `dpkg-deb`, kommen `.deb`-Pakete für alle drei dazu. Unter Arch/CachyOS fehlt `dpkg-deb`, dann baut `./build.sh --deb` sie im Docker-Image `debian:trixie`. Die `.deb`-Pakete enthalten nur das Widget, nicht den Systemteil.

### Plasma 6

```bash
kpackagetool6 -t Plasma/Applet -i dist/gpumodus-1.1.plasmoid
```

Für ein Update `-u` statt `-i` nehmen und danach `plasmashell` neu starten (oder ab- und wieder anmelden), sonst läuft im Panel noch die alte Version. Danach Rechtsklick aufs Panel → *Miniprogramme hinzufügen* → „GPU-Modus“.

Unter CachyOS/Arch geht es auch als Paket. Der PKGBUILD lädt `gpumodus-1.1.plasmoid` aus dem GitHub-Release und prüft die eingetragene Prüfsumme:

```bash
cd packaging/arch && makepkg -si
```

Das Paket legt das Widget nach `/usr/share/plasma/plasmoids/local.gpumodus`. Eine mit `kpackagetool6` installierte Fassung in `~/.local/share/plasma/plasmoids/` vorher mit `kpackagetool6 -t Plasma/Applet -r local.gpumodus` entfernen, sonst gewinnt die im Benutzerordner. Bei einer neuen Version `pkgver` und `sha256sums` im PKGBUILD anpassen.

### Plasma 5

```bash
kpackagetool5 -t Plasma/Applet -i dist/gpumodus-plasma5-1.1.plasmoid
```

Update mit `-u`, danach `plasmashell --replace &` oder neu anmelden. Alternativ das Paket `gpumodus-plasma5_1.1_all.deb` installieren.

### Cinnamon (Linux Mint)

```bash
unzip -o dist/gpumodus-cinnamon-1.1.zip -d ~/.local/share/cinnamon/applets/
```

Danach Rechtsklick aufs Panel → *Applets* → „GPU-Modus“ hinzufügen. Nach einem Update das Applet über Rechtsklick → *Fehlerbehebung* → *Cinnamon neu starten* (oder `Strg+Alt+Esc`) neu laden. Alternativ systemweit über `sudo apt install ./dist/gpumodus-cinnamon_1.1_all.deb`. Die Einstellungen (Messtakt, Klick aufs Symbol, Werte im Panel) stehen unter Rechtsklick → *Konfigurieren*.

Unterschiede zu Plasma: Das Rechtsklick-Menü markiert den Modus mit einem Punkt. Die Verlaufskurven sind immer blau. Statt der Plasma-Einblendung kommt beim Durchschalten eine Benachrichtigung.

### Was wie getestet ist

- **Plasma 6:** im Alltag auf diesem PC.
- **Plasma 5 (5.27) und Cinnamon (6.4):** nur in Docker-Containern (Debian bookworm bzw. trixie) unter Xvfb, mit der echten Karte über `/sys`. Statt `sudo` lief eine Attrappe, die die Aufrufe mitschreibt. Geprüft sind Panel, Tooltip, Popup, Durchschalten per Klick und Mausrad, Modus-Karten und Spannungsknöpfe. Unter Cinnamon kamen Rechtsklick-Menü und Benachrichtigung dazu. Das Rechtsklick-Menü unter Plasma 5 ließ sich im Container nicht öffnen und ist ungetestet. Auf einem echten Plasma-5- oder Mint-Rechner lief noch keine der beiden Fassungen.

### Update des Systemteils

Erneut `sudo ./install.sh`.

Prüfen auf der Kommandozeile:

```bash
gpu-modus status
```

```bash
sudo gpu-modus ki
```

## Rückgängig machen

```bash
sudo ./uninstall.sh
```

Das Skript beendet die Automatik, vergisst die Spannungsstufe, setzt die Karte auf **Normal** zurück (Profil, Grenze, Takt, Lüfter und Spannung auf Werkseinstellung) und entfernt Helfer, sudoers-Regel, beide Units, Aufwach-Haken und `/var/lib/gpu-modus`. Das Widget entfernst du so (Plasma 6, unter Plasma 5 `kpackagetool5`):

```bash
kpackagetool6 -t Plasma/Applet -r local.gpumodus
```

Unter Cinnamon das Applet aus dem Panel nehmen und den Ordner löschen:

```bash
rm -r ~/.local/share/cinnamon/applets/gpumodus@local
```

Notfall: Ein Neustart ohne installierten Dienst stellt immer den Werkszustand her, denn die sysfs-Werte überleben keinen Neustart.

## Kontrolle des Verbrauchs

Der Dienst `pc-strom` (Port 8797) misst über die Zigbee-Steckdose den Verbrauch des ganzen PCs. Damit lässt sich prüfen, was die Modi an der Steckdose bewirken. Das Widget zeigt nur den Verbrauch, den die Karte selbst meldet (`power1_average`).

## Tests

```bash
node --test
```
