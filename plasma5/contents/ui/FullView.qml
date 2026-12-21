import QtQuick 2.15
import QtQuick.Layouts 1.15
import org.kde.plasma.components 3.0 as PlasmaComponents3
import org.kde.kirigami 2.20 as Kirigami
import "../code/parse.js" as Parse

// Popup: vier Modus-Knöpfe, darunter Kacheln mit Auslastung, Verbrauch, Temperatur und Takt
ColumnLayout {
    id: view

    required property var gm
    readonly property var s: gm.s
    readonly property real smallPointSize: Kirigami.Theme.defaultFont.pointSize * 0.9

    Layout.minimumWidth: Kirigami.Units.gridUnit * 24
    Layout.preferredWidth: Kirigami.Units.gridUnit * 24
    Layout.minimumHeight: implicitHeight
    Layout.preferredHeight: implicitHeight
    spacing: Kirigami.Units.smallSpacing

    readonly property color faint: Qt.rgba(Kirigami.Theme.textColor.r, Kirigami.Theme.textColor.g, Kirigami.Theme.textColor.b, 0.06)

    component Spark: Canvas {
        property var points: []
        property color lineColor: Kirigami.Theme.highlightColor
        onPointsChanged: requestPaint()
        onLineColorChanged: requestPaint()
        onPaint: view.drawSpark(getContext("2d"), width, height, points, lineColor)
    }

    function drawSpark(ctx, width, height, points, color) {
        ctx.clearRect(0, 0, width, height);
        if (points.length < 2) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (const p of points) ctx.lineTo(p.x * width, 1 + (1 - p.y) * (height - 2));
        ctx.stroke();
    }

    function spark(history, bottom, top) {
        if (!gm.expanded) return [];
        return Parse.sparkline(history, history.length ? history[history.length - 1].time : 0, gm.historySpan, bottom, top);
    }

    // Takt- und Lüftervorgabe eines Modus
    function odText(key) {
        const sclk = Parse.modeSclk[key];
        const fan = Parse.modeFanTarget[key];
        if (!sclk && !fan) return i18n("Werkseinstellung");
        return (sclk ? i18n("≤ %1 MHz", sclk) : i18n("Takt ab Werk")) + " · "
            + (fan ? i18n("Lüfter %1 °C", fan) : i18n("Lüfter ab Werk"));
    }

    component Tile: Rectangle {
        id: tile
        property string title
        property string value
        property color valueColor: Kirigami.Theme.textColor
        property string sub
        property string widest
        property var points: []
        Layout.fillWidth: true
        Layout.preferredWidth: 1
        implicitHeight: tileCol.implicitHeight + Kirigami.Units.smallSpacing * 2
        radius: 3
        color: view.faint

        ColumnLayout {
            id: tileCol
            anchors.fill: parent
            anchors.margins: Kirigami.Units.smallSpacing
            spacing: 0
            PlasmaComponents3.Label {
                text: tile.title
                font.pointSize: view.smallPointSize
                opacity: 0.7
            }
            PlasmaComponents3.Label {
                text: tile.value
                color: tile.valueColor
                font.pointSize: valueMetrics.font.pointSize * Math.min(1, tileCol.width / Math.max(1, valueMetrics.width + 2))
                font.weight: Font.DemiBold
                elide: Text.ElideRight
                Layout.fillWidth: true
                Layout.preferredHeight: Math.ceil(valueMetrics.height)
                TextMetrics {
                    id: valueMetrics
                    font.pointSize: Kirigami.Theme.defaultFont.pointSize * 1.15
                    font.weight: Font.DemiBold
                    text: tile.widest
                }
            }
            PlasmaComponents3.Label {
                text: tile.sub
                font.pointSize: view.smallPointSize
                opacity: 0.7
                elide: Text.ElideRight
                Layout.fillWidth: true
            }
            Spark {
                points: tile.points
                Layout.fillWidth: true
                Layout.topMargin: Kirigami.Units.smallSpacing
                Layout.preferredHeight: Math.round(Kirigami.Units.gridUnit * 0.7)
            }
        }
    }

    // Kopfzeile: aktiver Modus
    RowLayout {
        Layout.fillWidth: true
        spacing: Kirigami.Units.smallSpacing
        Kirigami.Icon {
            source: view.gm.modeIcon(view.gm.activeMode || view.gm.mode)
            isMask: true
            color: view.gm.modeColor(view.gm.activeMode)
            Layout.preferredWidth: Kirigami.Units.iconSizes.smallMedium
            Layout.preferredHeight: Layout.preferredWidth
        }
        PlasmaComponents3.Label {
            text: i18n("Modus: %1", view.gm.modeTitle())
            font.weight: Font.DemiBold
            Layout.fillWidth: true
            elide: Text.ElideRight
        }
        PlasmaComponents3.Label {
            visible: view.s !== null
            text: view.s ? (view.s.profiles.join(", ") || "–") + " · " + view.gm.fmt(view.s.cap, 0, " W") : ""
            font.pointSize: view.smallPointSize
            opacity: 0.7
        }
    }

    // Warum die Automatik diesen Modus gewählt hat
    PlasmaComponents3.Label {
        visible: view.gm.automatic && view.gm.autoReason !== ""
        text: i18n("Grund: %1", view.gm.autoReason)
        font.pointSize: view.smallPointSize
        opacity: 0.7
        elide: Text.ElideRight
        Layout.fillWidth: true
    }

    // Vier Modus-Knöpfe in zwei Reihen, darunter die Automatik über die ganze Breite
    GridLayout {
        columns: 2
        Layout.fillWidth: true
        columnSpacing: Kirigami.Units.smallSpacing
        rowSpacing: Kirigami.Units.smallSpacing
        enabled: view.gm.dev !== "" && view.gm.switching === ""

        Repeater {
            model: Parse.allModes
            delegate: Rectangle {
                id: card
                required property string modelData
                readonly property bool active: view.gm.mode === modelData
                // von der Automatik gewählt: schwächer hervorgehoben
                readonly property bool autoPicked: view.gm.automatic && view.gm.activeMode === modelData
                Layout.columnSpan: modelData === "automatik" ? 2 : 1
                readonly property bool busy: view.gm.switching === modelData
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                implicitHeight: cardRow.implicitHeight + Kirigami.Units.smallSpacing * 2
                radius: 4
                color: active ? Qt.rgba(Kirigami.Theme.highlightColor.r, Kirigami.Theme.highlightColor.g, Kirigami.Theme.highlightColor.b, 0.2)
                    : autoPicked ? Qt.rgba(Kirigami.Theme.highlightColor.r, Kirigami.Theme.highlightColor.g, Kirigami.Theme.highlightColor.b, 0.08)
                    : cardMouse.containsMouse ? Qt.rgba(Kirigami.Theme.textColor.r, Kirigami.Theme.textColor.g, Kirigami.Theme.textColor.b, 0.12)
                    : view.faint
                border.width: active || autoPicked ? 1 : 0
                border.color: active ? Kirigami.Theme.highlightColor : Qt.rgba(Kirigami.Theme.highlightColor.r, Kirigami.Theme.highlightColor.g, Kirigami.Theme.highlightColor.b, 0.5)

                RowLayout {
                    id: cardRow
                    anchors.fill: parent
                    anchors.margins: Kirigami.Units.smallSpacing
                    spacing: Kirigami.Units.smallSpacing

                    Item {
                        Layout.preferredWidth: Kirigami.Units.iconSizes.smallMedium
                        Layout.preferredHeight: Kirigami.Units.iconSizes.smallMedium
                        Layout.alignment: Qt.AlignVCenter
                        Kirigami.Icon {
                            anchors.fill: parent
                            visible: !card.busy
                            source: view.gm.modeIcon(card.modelData)
                            isMask: true
                            color: view.gm.modeColor(card.modelData)
                        }
                        PlasmaComponents3.BusyIndicator {
                            anchors.fill: parent
                            visible: card.busy
                            running: card.busy
                        }
                    }
                    ColumnLayout {
                        spacing: 0
                        Layout.fillWidth: true
                        PlasmaComponents3.Label {
                            text: view.gm.modeName(card.modelData)
                            font.weight: card.active ? Font.Bold : Font.DemiBold
                            Layout.fillWidth: true
                        }
                        // Kurzwerte in einer Zeile; Beschreibung und Profil stehen im Tooltip
                        PlasmaComponents3.Label {
                            visible: view.s !== null
                            text: !view.s ? ""
                                : card.modelData === "automatik"
                                    ? (card.active ? i18n("aktiv – wählt je nach Last, ein manuell gewählter Modus schaltet sie aus") : i18n("aus – wählt je nach Last selbst"))
                                : view.gm.fmt(Parse.capFor(card.modelData, view.s), 0, " W") + " · " + view.odText(card.modelData)
                            font.pointSize: view.smallPointSize
                            opacity: 0.6
                            Layout.fillWidth: true
                            elide: Text.ElideRight
                        }
                    }
                }
                MouseArea {
                    id: cardMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: view.gm.setMode(card.modelData)
                }
                PlasmaComponents3.ToolTip {
                    visible: cardMouse.containsMouse
                    delay: Kirigami.Units.toolTipDelay
                    text: view.gm.modeDescription(card.modelData)
                        + (card.modelData !== "automatik" ? "\n" + i18n("Power-Profil %1", Parse.modeProfiles[card.modelData]) : "")
                        + (card.autoPicked ? "\n" + i18n("Von der Automatik gewählt") : "")
                }
            }
        }
    }

    // Rückmeldung nach dem Umschalten bzw. Hinweise
    PlasmaComponents3.Label {
        visible: text !== ""
        text: view.gm.message !== "" ? view.gm.message
            : view.gm.probed && view.gm.dev === "" ? i18n("Keine AMD-Grafikkarte mit Power-Profilen gefunden.")
            : view.gm.probed && !view.gm.helper ? i18n("Zum Umschalten einmal „sudo ./install.sh“ im Projektordner ausführen.")
            : view.gm.autoMissing ? i18n("Automatik ist gewählt, aber der Dienst läuft nicht (journalctl -u gpu-modus-auto). Automatik erneut wählen.")
            : view.gm.deviating && view.s ? i18n("Die Karte weicht vom Modus ab (Profil %1, Stufe %2). Modus erneut wählen, um ihn wiederherzustellen.",
                view.s.profiles.join(", "), view.s.level)
            : ""
        color: view.gm.message !== "" && !view.gm.messageIsError ? Kirigami.Theme.positiveTextColor : Kirigami.Theme.neutralTextColor
        wrapMode: Text.WordWrap
        font.pointSize: view.smallPointSize
        Layout.fillWidth: true
    }

    // Messwerte
    GridLayout {
        visible: view.s !== null
        columns: 2
        Layout.fillWidth: true
        Layout.topMargin: Kirigami.Units.smallSpacing
        columnSpacing: Kirigami.Units.smallSpacing
        rowSpacing: Kirigami.Units.smallSpacing

        Tile {
            title: i18n("Auslastung")
            value: view.s ? view.gm.fmt(view.s.load, 0, " %") : ""
            widest: "100 %"
            sub: view.s ? i18n("Speicher %1 · VRAM %2 / %3", view.gm.fmt(view.s.memLoad, 0, " %"),
                Parse.formatGiB(view.s.vramUsed), Parse.formatGiB(view.s.vramTotal)) : ""
            points: view.spark(view.gm.loadHistory, 0, 100)
        }
        Tile {
            title: i18n("Verbrauch")
            value: view.s ? view.gm.fmt(view.s.watts, 0, " W") : ""
            widest: "288 W"
            sub: view.s ? i18n("Grenze %1 (%2–%3)", view.gm.fmt(view.s.cap, 0, " W"),
                view.gm.fmt(view.s.capMin, 0, ""), view.gm.fmt(view.s.capMax, 0, " W")) : ""
            points: view.spark(view.gm.wattsHistory, 0, 50)
        }
        Tile {
            title: i18n("Temperatur (Hotspot)")
            value: view.s ? view.gm.fmt(view.s.tempHotspot, 0, " °C") : ""
            valueColor: view.s ? view.gm.tempColor(view.s.tempHotspot) : Kirigami.Theme.textColor
            widest: "100 °C"
            sub: view.s ? i18n("Chip %1 · Speicher %2 · Lüfter %3", view.gm.fmt(view.s.tempEdge, 0, "°"),
                view.gm.fmt(view.s.tempMem, 0, "°"), isNaN(view.s.fan) ? "–" : (view.s.fan > 0 ? Math.round(view.s.fan) + " U/min" : i18n("aus"))) : ""
            points: view.spark(view.gm.tempHistory, 30, 90)
        }
        Tile {
            title: i18n("GPU-Takt")
            value: view.s ? Parse.formatMHz(view.s.sclk) : ""
            widest: "2,88 GHz"
            sub: view.s ? i18n("Speicher %1", Parse.formatMHz(view.s.mclk))
                + (isNaN(view.s.sclkLimit) ? "" : " · " + i18n("Grenze %1", Parse.formatMHz(view.s.sclkLimit))) : ""
            points: view.spark(view.gm.clockHistory, 0, 1000)
        }
    }

    // Spannungsabsenkung: eigene, bewusst vorsichtige Einstellung
    ColumnLayout {
        visible: view.s !== null && !isNaN(view.s.voltOffset)
        Layout.fillWidth: true
        Layout.topMargin: Kirigami.Units.smallSpacing
        spacing: Kirigami.Units.smallSpacing

        RowLayout {
            Layout.fillWidth: true
            PlasmaComponents3.Label {
                text: i18n("Spannungsabsenkung (Undervolt)")
                font.weight: Font.DemiBold
                font.pointSize: view.smallPointSize
                Layout.fillWidth: true
            }
            PlasmaComponents3.Label {
                text: view.gm.voltText()
                font.pointSize: view.smallPointSize
                opacity: 0.7
            }
        }
        // kurzer Warnhinweis, der ausführliche steht im Tooltip
        PlasmaComponents3.Label {
            id: voltWarning
            text: "⚠ " + i18n("Riskant: kann Abstürze verursachen. Neue Stufe gilt nur bis zum Neustart.")
            color: Kirigami.Theme.neutralTextColor
            font.pointSize: view.smallPointSize
            elide: Text.ElideRight
            Layout.fillWidth: true
            HoverHandler { id: warningHover }
            PlasmaComponents3.ToolTip {
                visible: warningHover.hovered
                text: i18n("Zu wenig Spannung kann Bildfehler, Abstürze von Spielen oder des ganzen Systems verursachen. "
                    + "Eine neue Stufe gilt nur bis zum Neustart – ein Absturz ist mit einem Neustart behoben. "
                    + "Erst nach längerem Test unter Last (Spiel, KI) bestätigen. Gilt in allen Modi, die Automatik ändert sie nie.")
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Kirigami.Units.smallSpacing
            enabled: !view.gm.voltBusy && view.gm.helper
            Repeater {
                model: Parse.voltLevels
                delegate: PlasmaComponents3.Button {
                    required property int modelData
                    text: modelData === 0 ? i18n("Aus") : i18n("%1 mV", modelData)
                    checkable: true
                    checked: view.s !== null && view.s.voltOffset === modelData
                    onClicked: {
                        checked = Qt.binding(() => view.s !== null && view.s.voltOffset === modelData);
                        view.gm.setVolt(modelData);
                    }
                    Layout.fillWidth: true
                }
            }
        }
        PlasmaComponents3.Button {
            visible: view.s !== null && view.s.voltOffset !== 0 && view.s.voltSaved !== view.s.voltOffset
            enabled: !view.gm.voltBusy
            text: i18n("%1 mV als stabil bestätigen (gilt dann auch nach dem Neustart)", view.s ? view.s.voltOffset : 0)
            icon.name: "dialog-ok"
            Layout.fillWidth: true
            onClicked: view.gm.confirmVolt()
        }
    }

}
