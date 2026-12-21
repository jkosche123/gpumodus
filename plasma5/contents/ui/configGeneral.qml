import QtQuick 2.15
import QtQuick.Controls 2.15 as QQC2
import org.kde.kirigami 2.20 as Kirigami

// Plasma 5: die Seite ist selbst das FormLayout (KCM.SimpleKCM gibt es erst in Plasma 6)
Kirigami.FormLayout {
    property alias cfg_interval: interval.value
    property alias cfg_clickCycles: clickCycles.checked
    property alias cfg_panelLoad: panelLoad.checked
    property alias cfg_panelWatts: panelWatts.checked
    property alias cfg_panelTemp: panelTemp.checked
    property alias cfg_panelClock: panelClock.checked

    QQC2.SpinBox {
        id: interval
        Kirigami.FormData.label: i18n("Messtakt (Sekunden):")
        from: 1
        to: 30
    }
    QQC2.RadioButton {
        id: clickCycles
        Kirigami.FormData.label: i18n("Klick aufs Modus-Symbol:")
        text: i18n("wechselt zum nächsten Modus")
    }
    QQC2.RadioButton {
        text: i18n("öffnet die Details")
        checked: !clickCycles.checked
    }
    QQC2.Label {
        text: i18n("Ein Klick neben das Symbol öffnet immer die Details, das Mausrad schaltet die Modi vor und zurück.")
        font: Kirigami.Theme.smallFont
        opacity: 0.7
    }
    QQC2.CheckBox {
        id: panelLoad
        Kirigami.FormData.label: i18n("Im Panel zeigen:")
        text: i18n("Auslastung")
    }
    QQC2.CheckBox {
        id: panelWatts
        text: i18n("Verbrauch (W)")
    }
    QQC2.CheckBox {
        id: panelTemp
        text: i18n("Temperatur")
    }
    QQC2.CheckBox {
        id: panelClock
        text: i18n("GPU-Takt")
    }
}
