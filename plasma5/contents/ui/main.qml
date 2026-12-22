import QtQuick 2.15
import QtQuick.Layouts 1.15
import org.kde.plasma.plasmoid 2.0
import org.kde.plasma.core 2.0 as PlasmaCore
import org.kde.plasma.components 3.0 as PlasmaComponents3
import org.kde.kirigami 2.20 as Kirigami
import "../code/parse.js" as Parse

// Plasma-5-Fassung: gleiche Oberfläche wie plasma6, aber Qt-5-Imports, PlasmaCore.DataSource und
// Menü über plasmoid.setAction
Item {
    id: root

    readonly property int intervalMs: Math.max(1, plasmoid.configuration.interval) * 1000
    readonly property bool vertical: plasmoid.formFactor === PlasmaCore.Types.Vertical
    readonly property bool expanded: plasmoid.expanded
    readonly property string helperPath: "/usr/local/bin/gpu-modus"
    readonly property string stateFile: "/var/lib/gpu-modus/modus"

    // Einmalig: Kartenverzeichnis und hwmon suchen (cardN und hwmonN ändern sich beim Booten), Helfer prüfen
    readonly property string probeCommand: "for d in /sys/class/drm/card[0-9]*/device; do "
        + "[ \"$(cat $d/vendor 2>/dev/null)\" = 0x1002 ] && [ -e $d/pp_power_profile_mode ] || continue; "
        + "echo $d; for h in $d/hwmon/hwmon*; do [ -e $h/power1_cap ] && { echo $h; break; }; done; break; done; "
        + "[ -x " + helperPath + " ] && echo helper"

    property bool probed: false
    property string dev: ""
    property string hwmon: ""
    property bool helper: false
    readonly property string readCommand: dev !== "" && hwmon !== "" ? Parse.readCommand(dev, hwmon, stateFile) : ""
    // ohne Power-Profil, Overdrive-Tabelle und Grenzen; die ändern sich nur beim Moduswechsel
    readonly property string readLightCommand: readCommand !== "" ? Parse.readCommand(dev, hwmon, stateFile, false) : ""
    // Zeit der letzten vollständigen Messung (ms)
    property double lastFull: 0

    // Letzter Messwert (siehe Parse.parse)
    property var s: null
    // gewählter Modus (auch "automatik") und der Modus, den die Karte gerade hat
    readonly property string mode: s ? Parse.currentMode(s) : ""
    readonly property bool automatic: mode === "automatik"
    readonly property string activeMode: s ? Parse.effectiveMode(s) : ""
    readonly property string autoReason: s && automatic ? s.autoReason : ""
    // Automatik gewählt, aber der Dienst meldet nichts
    readonly property bool autoMissing: automatic && activeMode === ""
    readonly property bool deviating: s ? Parse.deviates(activeMode, s) : false
    // Modus, auf den gerade umgeschaltet wird, und der nächste, falls weitergeklickt wurde
    property string switching: ""
    property string pendingTarget: ""
    property bool voltBusy: false
    property string message: ""
    property bool messageIsError: false

    readonly property int historySpan: Math.max(60000, intervalMs * 30)
    property var loadHistory: []
    property var wattsHistory: []
    property var tempHistory: []
    property var clockHistory: []

    Plasmoid.preferredRepresentation: Plasmoid.compactRepresentation
    Plasmoid.fullRepresentation: FullView {
        gm: root
    }
    Plasmoid.toolTipMainText: i18n("Grafikkarte: %1", modeTitle())
    Plasmoid.toolTipTextFormat: Text.RichText
    Plasmoid.toolTipSubText: tooltipText()

    PlasmaCore.DataSource {
        id: exec
        engine: "executable"
        connectedSources: []
        property var handlers: ({})
        function run(cmd, handler) {
            handlers[cmd] = handler;
            connectSource(cmd);
        }
        onNewData: {
            var handler = handlers[sourceName];
            delete handlers[sourceName];
            disconnectSource(sourceName);
            if (handler) handler(data);
        }
    }

    Timer {
        id: poll
        interval: root.intervalMs
        repeat: true
        onTriggered: root.sample()
    }

    Timer {
        id: openDetails
        interval: 250
        onTriggered: plasmoid.expanded = true
    }

    Timer {
        id: clearMessage
        interval: 8000
        onTriggered: root.message = ""
    }

    Component.onCompleted: {
        createMenu();
        probe();
    }

    onExpandedChanged: { if (root.expanded) sample(true); }
    onDevChanged: syncMenu()

    // Plasma ruft beim Klick auf einen Menüeintrag action_<name>() auf
    // (erst nach dem Schließen des Menüs öffnen, sonst schließt das Popup gleich wieder)
    function action_details() { openDetails.start(); }
    function action_mode_stromsparen() { setMode("stromsparen"); }
    function action_mode_normal() { setMode("normal"); }
    function action_mode_spiel() { setMode("spiel"); }
    function action_mode_ki() { setMode("ki"); }
    function action_mode_automatik() { setMode("automatik"); }

    readonly property var menuModes: ["stromsparen", "normal", "spiel", "ki", "automatik"]

    function createMenu() {
        plasmoid.setAction("details", i18n("Details anzeigen"), "view-list-details");
        plasmoid.setActionSeparator("details_separator");
        plasmoid.setAction("mode_title", i18n("Grafikkarten-Modus"), "");
        plasmoid.action("mode_title").enabled = false;
        for (var i = 0; i < menuModes.length; i++) {
            var name = "mode_" + menuModes[i];
            plasmoid.setAction(name, modeName(menuModes[i]), modeThemeIcon(menuModes[i]));
            plasmoid.setActionGroup(name, "gpumodus");
            plasmoid.action(name).checkable = true;
        }
        plasmoid.setActionSeparator("mode_separator");
        syncMenu();
    }

    function syncMenu() {
        for (var i = 0; i < menuModes.length; i++) {
            var action = plasmoid.action("mode_" + menuModes[i]);
            if (!action) continue;
            action.checked = mode === menuModes[i];
            action.enabled = dev !== "";
        }
    }

    function probe() {
        exec.run(probeCommand, function (data) {
            var p = Parse.parseProbe(data["stdout"] || "");
            dev = p.dev;
            hwmon = p.hwmon;
            helper = p.helper;
            probed = true;
            if (dev !== "") {
                sample(true);
                poll.start();
            }
        });
    }

    // Vollständig beim Öffnen, nach einem Wechsel und sonst alle 30 s (offen alle 10 s), dazwischen leicht
    function sample(forceFull) {
        if (readCommand === "") return;
        var now = Date.now();
        var full = forceFull === true || s === null || now - lastFull >= (expanded ? 10000 : 30000);
        if (full) lastFull = now;
        exec.run(full ? readCommand : readLightCommand, function (data) { update(data["stdout"] || ""); });
    }

    function update(out) {
        var now = Date.now();
        var cur = Parse.parse(out, s);
        s = cur;
        loadHistory = Parse.historyAdd(loadHistory, now, cur.load, historySpan);
        wattsHistory = Parse.historyAdd(wattsHistory, now, cur.watts, historySpan);
        tempHistory = Parse.historyAdd(tempHistory, now, cur.tempHotspot, historySpan);
        clockHistory = Parse.historyAdd(clockHistory, now, cur.sclk, historySpan);
        // Haken im Menü auch nach einem fehlgeschlagenen Wechsel wieder richtig setzen
        syncMenu();
    }

    // Klick oder Mausrad: einen Modus weiter bzw. zurück. Läuft noch ein Wechsel, wird nur das Ziel
    // vorgemerkt – so geht nie mehr als ein Befehl gleichzeitig an den Helfer.
    function cycleMode(step) {
        if (dev === "") return;
        var target = Parse.nextMode(pendingTarget || switching || mode, step);
        showOsd(target);
        setMode(target);
    }

    function showOsd(key) {
        exec.run("busctl --user call org.kde.plasmashell /org/kde/osdService org.kde.osdService showText ss "
            + shellQuote(modeThemeIcon(key)) + " " + shellQuote(i18n("Grafikkarte: %1", modeName(key))), null);
    }

    function setMode(key) {
        if (Parse.allModes.indexOf(key) < 0) return;
        if (switching !== "") {
            pendingTarget = key;
            return;
        }
        pendingTarget = "";
        switching = key;
        message = "";
        // -n: nie nach einem Passwort fragen; ohne sudoers-Regel kommt sofort eine Fehlermeldung
        exec.run("LC_ALL=C sudo -n " + helperPath + " " + key, function (data) {
            switching = "";
            if (data["exit code"] === 0) {
                messageIsError = false;
                message = key === "automatik" ? i18n("Automatik eingeschaltet") : i18n("Modus „%1“ aktiv", modeName(key));
                helper = true;
            } else {
                messageIsError = true;
                message = Parse.switchError(data["stderr"]);
                if (!root.expanded) notify(i18n("Grafikkarten-Modus nicht umgeschaltet"), message);
            }
            clearMessage.restart();
            sample(true);
            if (pendingTarget !== "") {
                var next = pendingTarget;
                pendingTarget = "";
                if (next !== key) setMode(next);
            }
        });
    }

    // Spannungsabsenkung in festen Stufen; gilt bis zum Neustart, bis sie bestätigt ist
    function setVolt(mv) {
        if (Parse.voltLevels.indexOf(mv) < 0 || voltBusy) return;
        runVolt(Parse.voltCommand(mv), mv === 0 ? i18n("Spannung auf Werkseinstellung") : i18n("Spannung %1 mV – gilt bis zum Neustart", mv));
    }

    function confirmVolt() {
        if (voltBusy) return;
        runVolt("spannung-bestaetigen", i18n("Spannung bestätigt – gilt jetzt auch nach dem Neustart"));
    }

    function runVolt(arg, okText) {
        voltBusy = true;
        message = "";
        exec.run("LC_ALL=C sudo -n " + helperPath + " " + arg, function (data) {
            voltBusy = false;
            messageIsError = data["exit code"] !== 0;
            message = messageIsError ? Parse.switchError(data["stderr"]) : okText;
            clearMessage.restart();
            sample(true);
        });
    }

    // "Automatik → KI" bzw. der Name des Modus
    function modeTitle() {
        if (!mode) return i18n("unbekannter Modus");
        if (automatic) return activeMode ? i18n("Automatik → %1", modeName(activeMode)) : i18n("Automatik (Dienst läuft nicht)");
        return modeName(mode);
    }

    function modeName(key) {
        if (key === "stromsparen") return i18n("Stromsparen");
        if (key === "normal") return i18n("Normal");
        if (key === "spiel") return i18n("Spiel");
        if (key === "ki") return i18n("KI");
        if (key === "automatik") return i18n("Automatik");
        return key;
    }

    function modeDescription(key) {
        if (key === "stromsparen") return i18n("Niedrigste Leistungsgrenze, gedrosselter Takt, leiser Lüfter");
        if (key === "normal") return i18n("Werkseinstellung, wie nach dem Start");
        if (key === "spiel") return i18n("3D-Profil, höchste Leistungsgrenze");
        if (key === "ki") return i18n("Rechenprofil für Dauerlast (Ollama, ROCm)");
        if (key === "automatik") return i18n("Wählt selbst je nach Last: Stromsparen im Leerlauf, Spiel bei 3D-Last, KI bei Rechenlast");
        return "";
    }

    function modeIcon(key) {
        if (key === "stromsparen") return Qt.resolvedUrl("../icons/power-saver-symbolic.svg");
        if (key === "normal") return Qt.resolvedUrl("../icons/balanced-symbolic.svg");
        if (key === "spiel") return Qt.resolvedUrl("../icons/performance-symbolic.svg");
        if (key === "ki") return "applications-science-symbolic";
        if (key === "automatik") return "automated-tasks-symbolic";
        return "show-gpu-effects-symbolic";
    }

    // Für das Kontextmenü, das nur Themen-Symbole kennt
    function modeThemeIcon(key) {
        if (key === "stromsparen") return "battery-profile-powersave";
        if (key === "normal") return "speedometer";
        if (key === "spiel") return "applications-games-symbolic";
        if (key === "automatik") return "automated-tasks-symbolic";
        return "applications-science-symbolic";
    }

    function modeColor(key) {
        if (key === "stromsparen") return PlasmaCore.Theme.positiveTextColor;
        if (key === "spiel") return PlasmaCore.Theme.neutralTextColor;
        if (key === "ki") return PlasmaCore.Theme.highlightColor;
        return PlasmaCore.Theme.textColor;
    }

    function tempColor(t) {
        if (t >= 95) return PlasmaCore.Theme.negativeTextColor;
        if (t >= 80) return PlasmaCore.Theme.neutralTextColor;
        return PlasmaCore.Theme.textColor;
    }

    function fmt(v, digits, unit) {
        return isNaN(v) ? "–" : v.toFixed(digits).replace(".", ",") + unit;
    }

    function tooltipText() {
        if (!probed) return "";
        if (dev === "") return i18n("Keine AMD-Grafikkarte mit Power-Profilen gefunden");
        if (!s) return "";
        var rows = [
            [i18n("Auslastung"), fmt(s.load, 0, " %")],
            [i18n("Verbrauch"), fmt(s.watts, 0, " W") + " / " + fmt(s.cap, 0, " W")],
            [i18n("Temperatur"), fmt(s.tempEdge, 0, " °C") + " (" + i18n("Hotspot") + " " + fmt(s.tempHotspot, 0, " °C") + ")"],
            [i18n("GPU-Takt"), Parse.formatMHz(s.sclk)],
            [i18n("Speichertakt"), Parse.formatMHz(s.mclk)],
            [i18n("VRAM"), Parse.formatGiB(s.vramUsed) + " / " + Parse.formatGiB(s.vramTotal)],
            [i18n("Profil"), s.profiles.join(", ")],
            [i18n("Takt-Grenze"), isNaN(s.sclkLimit) ? "–" : Math.round(s.sclkLimit) + " MHz"],
            [i18n("Lüfter-Ziel"), isNaN(s.fanTarget) ? "–" : Math.round(s.fanTarget) + " °C"],
            [i18n("Spannung"), voltText()]
        ];
        if (automatic) rows.unshift([i18n("Automatik"), autoReason || "–"]);
        var html = "<table>";
        for (var i = 0; i < rows.length; i++) html += "<tr><td><b>" + rows[i][0] + "</b>&nbsp;&nbsp;</td><td>" + rows[i][1] + "</td></tr>";
        html += "</table>";
        if (deviating) html += "<br>" + i18n("Werte weichen vom Modus ab");
        if (autoMissing) html += "<br>" + i18n("Automatik-Dienst läuft nicht");
        return html + "<br><i>" + (plasmoid.configuration.clickCycles
            ? i18n("Klick aufs Symbol oder Mausrad: nächster Modus · Klick daneben: Details")
            : i18n("Klick: Details · Mausrad: Modus wechseln")) + "</i>";
    }

    function voltText() {
        if (!s || isNaN(s.voltOffset)) return "–";
        if (s.voltOffset === 0) return i18n("Werkseinstellung");
        return i18n("%1 mV", s.voltOffset) + " (" + (s.voltSaved === s.voltOffset ? i18n("bestätigt") : i18n("nur bis zum Neustart")) + ")";
    }

    function shellQuote(text) {
        return "'" + String(text).replace(/'/g, "'\\''") + "'";
    }

    function notify(summary, body) {
        exec.run("busctl --user -- call org.freedesktop.Notifications /org/freedesktop/Notifications"
            + " org.freedesktop.Notifications Notify 'susssasa{sv}i' GPU-Modus 0 dialog-error "
            + shellQuote(summary) + " " + shellQuote(body) + " 0 0 -1", null);
    }

    function levelColor(pct) {
        if (pct >= 90) return PlasmaCore.Theme.negativeTextColor;
        if (pct >= 70) return PlasmaCore.Theme.neutralTextColor;
        return PlasmaCore.Theme.highlightColor;
    }

    // Auslastung wie die CPU-Anzeige von LightMon: senkrechter Balken, dann "GPU 7%"
    component Metric: RowLayout {
        property string label
        property real value: 0
        spacing: Math.round(PlasmaCore.Units.smallSpacing / 2)

        Rectangle {
            Layout.preferredWidth: Math.max(3, Math.round(PlasmaCore.Units.smallSpacing * 1.2))
            Layout.preferredHeight: Math.round(valueText.implicitHeight * 0.9)
            color: Qt.rgba(PlasmaCore.Theme.textColor.r, PlasmaCore.Theme.textColor.g, PlasmaCore.Theme.textColor.b, 0.15)
            radius: 1

            Rectangle {
                anchors.bottom: parent.bottom
                width: parent.width
                height: parent.height * Math.min(1, value / 100)
                color: root.levelColor(value)
                radius: 1
            }
        }
        PlasmaComponents3.Label {
            id: valueText
            text: label + " " + Math.round(value) + "%"
            Layout.minimumWidth: metrics.width
            font: PlasmaCore.Theme.smallestFont
            TextMetrics {
                id: metrics
                font: valueText.font
                text: label + " 100%"
            }
        }
    }

    // Text mit festem Platz für den breitesten Wert, damit das Panel nicht springt
    component PanelText: Item {
        property alias text: panelLabel.text
        property alias color: panelLabel.color
        property string widest
        implicitWidth: root.vertical ? panelLabel.implicitWidth : Math.max(panelLabel.implicitWidth, Math.ceil(widestMetrics.width))
        implicitHeight: panelLabel.implicitHeight

        PlasmaComponents3.Label {
            id: panelLabel
            anchors.verticalCenter: parent.verticalCenter
            anchors.horizontalCenter: root.vertical ? parent.horizontalCenter : undefined
            font: PlasmaCore.Theme.smallestFont
        }
        TextMetrics {
            id: widestMetrics
            font: panelLabel.font
            text: widest
        }
    }

    Plasmoid.compactRepresentation: MouseArea {
        id: compact
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton | Qt.MiddleButton
        property int wheelDelta: 0
        Layout.minimumWidth: root.vertical ? -1 : grid.implicitWidth + PlasmaCore.Units.smallSpacing * 2
        Layout.minimumHeight: root.vertical ? grid.implicitHeight + PlasmaCore.Units.smallSpacing * 2 : -1
        Layout.preferredWidth: Layout.minimumWidth
        Layout.preferredHeight: Layout.minimumHeight
        // Klick aufs Widget öffnet die Details; nur der Klick aufs Symbol wechselt den Modus (siehe unten)
        onClicked: plasmoid.expanded = !plasmoid.expanded
        // eine Rasterstufe (120) = ein Modus; nach oben weiter, nach unten zurück
        onWheel: {
            wheelDelta += wheel.angleDelta.y;
            while (wheelDelta >= 120) { wheelDelta -= 120; root.cycleMode(1); }
            while (wheelDelta <= -120) { wheelDelta += 120; root.cycleMode(-1); }
        }

        GridLayout {
            id: grid
            anchors.centerIn: parent
            flow: root.vertical ? GridLayout.TopToBottom : GridLayout.LeftToRight
            rows: root.vertical ? -1 : 1
            columns: root.vertical ? 1 : -1
            columnSpacing: PlasmaCore.Units.smallSpacing
            rowSpacing: PlasmaCore.Units.smallSpacing

            Kirigami.Icon {
                id: modeIcon
                source: root.switching !== "" ? root.modeIcon(root.pendingTarget || root.switching) : root.modeIcon(root.activeMode || root.mode)
                isMask: true
                color: root.deviating || root.autoMissing ? PlasmaCore.Theme.negativeTextColor : root.modeColor(root.activeMode)
                opacity: root.switching !== "" ? 0.5 : 1
                Layout.preferredWidth: Math.round(PlasmaCore.Units.iconSizes.small * 1.1)
                Layout.preferredHeight: Layout.preferredWidth
                Layout.alignment: Qt.AlignCenter

                // Klick aufs Symbol: nächster Modus. Klickfläche bis zum Nachbarn und über die ganze Panelhöhe.
                MouseArea {
                    enabled: plasmoid.configuration.clickCycles
                    anchors.centerIn: parent
                    width: root.vertical ? compact.width : parent.width + PlasmaCore.Units.smallSpacing * 2
                    height: root.vertical ? parent.height + PlasmaCore.Units.smallSpacing : compact.height
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.cycleMode(1)
                }

                // kleines "A" unten rechts: die Automatik hat diesen Modus gewählt
                PlasmaComponents3.Label {
                    visible: root.automatic
                    text: "A"
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    anchors.rightMargin: -Math.round(width / 2)
                    anchors.bottomMargin: -Math.round(height / 4)
                    font.pixelSize: Math.max(7, Math.round(parent.height * 0.5))
                    font.weight: Font.Bold
                    color: PlasmaCore.Theme.highlightColor
                }
            }
            Metric {
                visible: plasmoid.configuration.panelLoad
                label: "GPU"
                value: root.s && !isNaN(root.s.load) ? root.s.load : 0
                Layout.alignment: Qt.AlignCenter
            }
            PanelText {
                visible: plasmoid.configuration.panelWatts
                text: root.s ? root.fmt(root.s.watts, 0, " W") : "–"
                widest: "288 W"
                Layout.alignment: Qt.AlignCenter
            }
            PanelText {
                visible: plasmoid.configuration.panelTemp
                text: root.s ? root.fmt(root.s.tempHotspot, 0, "°") : "–"
                color: root.s ? root.tempColor(root.s.tempHotspot) : PlasmaCore.Theme.textColor
                widest: "100°"
                Layout.alignment: Qt.AlignCenter
            }
            PanelText {
                visible: plasmoid.configuration.panelClock
                text: root.s ? root.fmt(root.s.sclk, 0, " MHz") : "–"
                widest: "2888 MHz"
                Layout.alignment: Qt.AlignCenter
            }
        }
    }
}
