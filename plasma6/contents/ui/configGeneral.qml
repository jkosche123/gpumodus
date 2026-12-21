import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM

KCM.SimpleKCM {
    property alias cfg_interval: interval.value
    property alias cfg_clickCycles: clickCycles.checked
    property alias cfg_panelLoad: panelLoad.checked
    property alias cfg_panelWatts: panelWatts.checked
    property alias cfg_panelTemp: panelTemp.checked
    property alias cfg_panelClock: panelClock.checked

    Kirigami.FormLayout {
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
}
