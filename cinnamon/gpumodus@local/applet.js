// GPU-Modus für Cinnamon: gleiche Oberfläche wie das Plasma-Widget. Liest sysfs über dieselben Befehle
// (parse.js), umschalten nur über „sudo -n /usr/local/bin/gpu-modus <wort>“.
const Applet = imports.ui.applet;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Tooltips = imports.ui.tooltips;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const Pango = imports.gi.Pango;

const HELPER = "/usr/local/bin/gpu-modus";
const STATE_FILE = "/var/lib/gpu-modus/modus";
const MESSAGE_MS = 8000;
const CLICK_MARGIN = 4;
const SPARK_RGB = [0.24, 0.68, 0.91];

// Einmalig: Kartenverzeichnis und hwmon suchen (cardN und hwmonN ändern sich beim Booten), Helfer prüfen
const PROBE_COMMAND = "for d in /sys/class/drm/card[0-9]*/device; do "
    + "[ \"$(cat $d/vendor 2>/dev/null)\" = 0x1002 ] && [ -e $d/pp_power_profile_mode ] || continue; "
    + "echo $d; for h in $d/hwmon/hwmon*; do [ -e $h/power1_cap ] && { echo $h; break; }; done; break; done; "
    + "[ -x " + HELPER + " ] && echo helper";

function bytesToString(bytes) {
    if (typeof TextDecoder !== "undefined") {
        return new TextDecoder("utf-8").decode(bytes);
    }
    return imports.byteArray.toString(bytes);
}

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? bytesToString(bytes) : "";
    } catch (e) {
        return "";
    }
}

// parse.js ist dieselbe Datei wie in den Plasma-Paketen; die QML-Zeile ".pragma library" wird entfernt
function loadParse(dir) {
    const src = readText(dir + "/parse.js").replace(/^\.pragma library\s*/, "");
    return new Function(src
        + "\nreturn { modes: modes, allModes: allModes, modeProfiles: modeProfiles, parseProbe: parseProbe,"
        + " readCommand: readCommand, parse: parse, voltLevels: voltLevels, voltCommand: voltCommand,"
        + " modeSclk: modeSclk, modeFanTarget: modeFanTarget, nextMode: nextMode, capFor: capFor,"
        + " currentMode: currentMode, effectiveMode: effectiveMode, deviates: deviates, historyAdd: historyAdd,"
        + " sparkline: sparkline, formatGiB: formatGiB, formatMHz: formatMHz, switchError: switchError };")();
}

// Befehl asynchron in einer Shell ausführen; das Ergebnis hat dieselben Felder wie die Plasma-DataSource
function run(cmd, callback) {
    let proc;
    try {
        proc = Gio.Subprocess.new(["/bin/sh", "-c", cmd], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    } catch (e) {
        if (callback) callback({ stdout: "", stderr: e.message, code: -1 });
        return;
    }
    proc.communicate_utf8_async(null, null, (p, result) => {
        const data = { stdout: "", stderr: "", code: -1 };
        try {
            const [, out, err] = p.communicate_utf8_finish(result);
            data.stdout = out || "";
            data.stderr = err || "";
            data.code = p.get_if_exited() ? p.get_exit_status() : -1;
        } catch (e) {
            data.stderr = e.message;
        }
        if (callback) callback(data);
    });
}

function fmt(v, digits, unit) {
    return isNaN(v) ? "–" : v.toFixed(digits).replace(".", ",") + unit;
}

function levelClass(pct) {
    if (pct >= 90) return "gpumodus-crit";
    if (pct >= 70) return "gpumodus-warn";
    return "gpumodus-ok";
}

function tempClass(t) {
    if (t >= 95) return "gpumodus-text-crit";
    if (t >= 80) return "gpumodus-text-warn";
    return "";
}

function ellipsize(label) {
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

function wrap(label) {
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

function equalWidths(box) {
    if (box.layout_manager) box.layout_manager.homogeneous = true;
}

// Setzt einen Text und reserviert Platz für den breitesten Wert, damit das Panel nicht springt
function setStableText(label, text, widest) {
    if (label._widest !== widest && label.get_stage()) {
        label._widest = widest;
        label.min_width_set = false;
        label.natural_width_set = false;
        if (widest) {
            label.set_text(widest);
            // auch die natürliche Breite festlegen, sonst meldet Clutter "natural width < minimum"
            label.min_width = label.natural_width = label.get_preferred_width(-1)[1];
        }
    }
    label.set_text(text);
}

function setClass(actor, cls, on) {
    if (on) actor.add_style_class_name(cls);
    else actor.remove_style_class_name(cls);
}

class GpuModusApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.appletDir = metadata.path;
        this.P = loadParse(metadata.path);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this.interval = 2;
        this.clickCycles = true;
        this.panelLoad = true;
        this.panelWatts = true;
        this.panelTemp = true;
        this.panelClock = false;
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("interval", "interval", () => this._restartTimer());
        this.settings.bind("clickCycles", "clickCycles", () => this._updatePanel());
        for (const key of ["panelLoad", "panelWatts", "panelTemp", "panelClock"]) {
            this.settings.bind(key, key, () => this._updatePanel());
        }

        this.probed = false;
        this.dev = "";
        this.hwmon = "";
        this.helper = false;
        this.readCommand = "";
        this.readLightCommand = "";
        this.lastFull = 0;
        this.fullPending = false;
        // letzter Messwert (siehe parse.js) und daraus abgeleitet der Zustand
        this.s = null;
        this.mode = "";
        this.automatic = false;
        this.activeMode = "";
        this.autoReason = "";
        this.autoMissing = false;
        this.deviating = false;
        // Modus, auf den gerade umgeschaltet wird, und der nächste, falls weitergeklickt wurde
        this.switching = "";
        this.pendingTarget = "";
        this.voltBusy = false;
        this.message = "";
        this.messageIsError = false;
        this.history = { load: [], watts: [], temp: [], clock: [] };
        this.gicons = {};
        this.wheelDelta = 0;
        this.timerId = 0;
        this.messageId = 0;
        this.detailsId = 0;
        this.sampling = false;

        this._buildPanel(orientation);
        this._buildContextMenu();
        this._buildMenu(orientation);
        this._updatePanel();
        this._updateMenu();
        this._probe();
    }

    // ---------- Texte ----------

    _modeName(key) {
        return { stromsparen: "Stromsparen", normal: "Normal", spiel: "Spiel", ki: "KI", automatik: "Automatik" }[key] || key;
    }

    _modeDescription(key) {
        return {
            stromsparen: "Niedrigste Leistungsgrenze, gedrosselter Takt, leiser Lüfter",
            normal: "Werkseinstellung, wie nach dem Start",
            spiel: "3D-Profil, höchste Leistungsgrenze",
            ki: "Rechenprofil für Dauerlast (Ollama, ROCm)",
            automatik: "Wählt selbst je nach Last: Stromsparen im Leerlauf, Spiel bei 3D-Last, KI bei Rechenlast"
        }[key] || "";
    }

    // "Automatik → KI" bzw. der Name des Modus
    _modeTitle() {
        if (!this.mode) return "unbekannter Modus";
        if (this.automatic) return this.activeMode ? "Automatik → " + this._modeName(this.activeMode) : "Automatik (Dienst läuft nicht)";
        return this._modeName(this.mode);
    }

    _modeGicon(key) {
        if (!this.gicons[key]) {
            const files = { stromsparen: "power-saver", normal: "balanced", spiel: "performance" };
            const names = {
                ki: ["applications-science-symbolic", "applications-science", "system-run-symbolic"],
                automatik: ["automated-tasks-symbolic", "emblem-synchronizing-symbolic", "view-refresh-symbolic"]
            };
            this.gicons[key] = files[key]
                ? Gio.icon_new_for_string(this.appletDir + "/icons/" + files[key] + "-symbolic.svg")
                : Gio.ThemedIcon.new_from_names(names[key] || ["show-gpu-effects-symbolic", "video-display-symbolic"]);
        }
        return this.gicons[key];
    }

    _modeClass(key) {
        return key ? "gpumodus-mode-" + key : "";
    }

    // Takt- und Lüftervorgabe eines Modus
    _odText(key) {
        const sclk = this.P.modeSclk[key];
        const fan = this.P.modeFanTarget[key];
        if (!sclk && !fan) return "Werkseinstellung";
        return (sclk ? "≤ " + sclk + " MHz" : "Takt ab Werk") + " · " + (fan ? "Lüfter " + fan + " °C" : "Lüfter ab Werk");
    }

    _voltText() {
        const s = this.s;
        if (!s || isNaN(s.voltOffset)) return "–";
        if (s.voltOffset === 0) return "Werkseinstellung";
        return s.voltOffset + " mV (" + (s.voltSaved === s.voltOffset ? "bestätigt" : "nur bis zum Neustart") + ")";
    }

    // ---------- Panel ----------

    _buildPanel(orientation) {
        this.panelBox = new St.BoxLayout({ style_class: "gpumodus-panel", y_align: Clutter.ActorAlign.CENTER });
        this.modeIcon = new St.Icon({ style_class: "gpumodus-mode-icon", icon_type: St.IconType.SYMBOLIC,
            gicon: this._modeGicon(""), y_align: Clutter.ActorAlign.CENTER });
        // kleines "A" neben dem Symbol: die Automatik hat diesen Modus gewählt
        // nur verschoben gezeichnet (translation_x): eine negative CSS-Margin ergäbe eine negative Breite und zerlegt das Panel
        this.autoBadge = new St.Label({ text: "A", style_class: "gpumodus-auto-badge", y_align: Clutter.ActorAlign.END,
            translation_x: -3, visible: false });
        const iconBox = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
        iconBox.add_child(this.modeIcon);
        iconBox.add_child(this.autoBadge);

        // Auslastung wie bei LightMon: senkrechter Balken, dann "GPU 7%"
        this.loadBox = new St.BoxLayout({ style_class: "gpumodus-metric", y_align: Clutter.ActorAlign.CENTER });
        this.loadTrack = new St.Widget({ style_class: "gpumodus-bar-track", layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER });
        this.loadFill = new St.Widget({ style_class: "gpumodus-ok", x_expand: true, y_align: Clutter.ActorAlign.END });
        this.loadTrack.add_child(this.loadFill);
        this.loadLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        this.loadBox.add_child(this.loadTrack);
        this.loadBox.add_child(this.loadLabel);

        this.wattsLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        this.tempLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        this.clockLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER });
        for (const actor of [iconBox, this.loadBox, this.wattsLabel, this.tempLabel, this.clockLabel]) {
            this.panelBox.add_child(actor);
        }
        this.actor.add_child(this.panelBox);
        this.actor.connect("notify::hover", () => this._updateTooltip());
        this.actor.connect("scroll-event", (actor, event) => this._onScroll(event));
        this._applyOrientation(orientation);
    }

    _applyOrientation(orientation) {
        this.vertical = orientation === St.Side.LEFT || orientation === St.Side.RIGHT;
        this.panelBox.vertical = this.vertical;
    }

    on_panel_height_changed() {
        this._updatePanel();
    }

    on_orientation_changed(orientation) {
        this._applyOrientation(orientation);
        this._updatePanel();
    }

    _updatePanel() {
        const s = this.s;
        const shown = this.switching ? (this.pendingTarget || this.switching) : (this.activeMode || this.mode);
        this.modeIcon.gicon = this._modeGicon(shown);
        this.modeIcon.style_class = "gpumodus-mode-icon " + (this.deviating || this.autoMissing
            ? "gpumodus-mode-warn" : this._modeClass(this.activeMode));
        this.modeIcon.opacity = this.switching ? 128 : 255;
        this.autoBadge.visible = this.automatic;

        const load = s && !isNaN(s.load) ? s.load : 0;
        const prefix = this.vertical ? "" : "GPU ";
        this.loadBox.visible = this.panelLoad;
        setStableText(this.loadLabel, prefix + Math.round(load) + "%", prefix + "100%");
        const barHeight = Math.max(8, Math.round((this._panelHeight || 24) * 0.45));
        this.loadTrack.visible = !this.vertical;
        this.loadTrack.set_height(barHeight);
        this.loadFill.set_height(Math.max(1, Math.round(barHeight * Math.min(100, load) / 100)));
        this.loadFill.style_class = levelClass(load);

        this.wattsLabel.visible = this.panelWatts;
        setStableText(this.wattsLabel, s ? fmt(s.watts, 0, " W") : "–", this.vertical ? "" : "288 W");
        this.tempLabel.visible = this.panelTemp;
        setStableText(this.tempLabel, s ? fmt(s.tempHotspot, 0, "°") : "–", this.vertical ? "" : "100°");
        this.tempLabel.style_class = s ? tempClass(s.tempHotspot) : "";
        this.clockLabel.visible = this.panelClock;
        setStableText(this.clockLabel, s ? fmt(s.sclk, 0, " MHz") : "–", this.vertical ? "" : "2888 MHz");
        this._updateTooltip();
    }

    // nur berechnen, solange die Maus über dem Applet ist
    _updateTooltip() {
        if (this.actor.hover) this.set_applet_tooltip(this._tooltipText());
    }

    _tooltipText() {
        const title = "Grafikkarte: " + this._modeTitle();
        if (!this.probed) return title;
        if (this.dev === "") return title + "\n\nKeine AMD-Grafikkarte mit Power-Profilen gefunden";
        const s = this.s;
        if (!s) return title;
        const P = this.P;
        const rows = [
            ["Auslastung", fmt(s.load, 0, " %")],
            ["Verbrauch", fmt(s.watts, 0, " W") + " / " + fmt(s.cap, 0, " W")],
            ["Temperatur", fmt(s.tempEdge, 0, " °C") + " (Hotspot " + fmt(s.tempHotspot, 0, " °C") + ")"],
            ["GPU-Takt", P.formatMHz(s.sclk)],
            ["Speichertakt", P.formatMHz(s.mclk)],
            ["VRAM", P.formatGiB(s.vramUsed) + " / " + P.formatGiB(s.vramTotal)],
            ["Profil", s.profiles.join(", ")],
            ["Takt-Grenze", isNaN(s.sclkLimit) ? "–" : Math.round(s.sclkLimit) + " MHz"],
            ["Lüfter-Ziel", isNaN(s.fanTarget) ? "–" : Math.round(s.fanTarget) + " °C"],
            ["Spannung", this._voltText()]
        ];
        if (this.automatic) rows.unshift(["Automatik", this.autoReason || "–"]);
        const lines = [title, ""].concat(rows.map(r => r[0] + ": " + r[1]));
        if (this.deviating) lines.push("", "Werte weichen vom Modus ab");
        if (this.autoMissing) lines.push("", "Automatik-Dienst läuft nicht");
        lines.push("", this.clickCycles
            ? "Klick aufs Symbol oder Mausrad: nächster Modus · Klick daneben: Details"
            : "Klick: Details · Mausrad: Modus wechseln");
        return lines.join("\n");
    }

    // Trefferfläche: das Symbol samt kleinem Rand, über die ganze Panelhöhe bzw. -breite
    _isOnModeIcon(event) {
        if (!event || !this.clickCycles) return false;
        const axis = this.vertical ? 1 : 0;
        const start = this.modeIcon.get_transformed_position()[axis];
        const size = this.modeIcon.get_transformed_size()[axis] + (this.autoBadge.visible ? this.autoBadge.get_transformed_size()[axis] : 0);
        const pos = event.get_coords()[axis];
        return pos >= start - CLICK_MARGIN && pos <= start + size + CLICK_MARGIN;
    }

    // eine Rasterstufe = ein Modus; nach oben weiter, nach unten zurück
    _onScroll(event) {
        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP) this._cycleMode(1);
        else if (dir === Clutter.ScrollDirection.DOWN) this._cycleMode(-1);
        else if (dir === Clutter.ScrollDirection.SMOOTH) {
            this.wheelDelta -= event.get_scroll_delta()[1];
            while (this.wheelDelta >= 1) { this.wheelDelta -= 1; this._cycleMode(1); }
            while (this.wheelDelta <= -1) { this.wheelDelta += 1; this._cycleMode(-1); }
        }
        return Clutter.EVENT_STOP;
    }

    on_applet_clicked(event) {
        if (this._isOnModeIcon(event)) this._cycleMode(1);
        else this.menu.toggle();
    }

    // ---------- Rechtsklick-Menü ----------

    _buildContextMenu() {
        const items = [];
        const details = new PopupMenu.PopupIconMenuItem("Details anzeigen", "view-list-details", St.IconType.SYMBOLIC);
        // erst nach dem Schließen des Rechtsklick-Menüs öffnen
        details.connect("activate", () => {
            if (this.detailsId) GLib.source_remove(this.detailsId);
            this.detailsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                this.detailsId = 0;
                this.menu.open(true);
                return GLib.SOURCE_REMOVE;
            });
        });
        items.push(details, new PopupMenu.PopupSeparatorMenuItem());
        const title = new PopupMenu.PopupMenuItem("Grafikkarten-Modus", { reactive: false });
        title.label.add_style_class_name("gpumodus-menu-title");
        items.push(title);
        this.modeItems = {};
        for (const key of ["stromsparen", "normal", "spiel", "ki", "automatik"]) {
            const item = new PopupMenu.PopupMenuItem(this._modeName(key));
            item.connect("activate", () => this._setMode(key));
            this.modeItems[key] = item;
            items.push(item);
        }
        items.push(new PopupMenu.PopupSeparatorMenuItem());
        items.forEach((item, i) => this._applet_context_menu.addMenuItem(item, i));
    }

    _updateContextMenu() {
        for (const key in this.modeItems) {
            this.modeItems[key].setShowDot(this.mode === key);
            this.modeItems[key].setSensitive(this.dev !== "");
        }
    }

    // ---------- Popup ----------

    _buildMenu(orientation) {
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) {
                this._updateMenu();
                this._sample(true);
            }
        });

        const item = new PopupMenu.PopupBaseMenuItem({ reactive: false, activate: false });
        // nicht reaktiv, damit der Eintrag beim Überfahren nicht aufleuchtet; ohne "insensitive" wäre sonst alles grau
        item.actor.remove_style_pseudo_class("insensitive");
        const box = new St.BoxLayout({ vertical: true, style_class: "gpumodus-popup", x_expand: true });
        item.addActor(box, { expand: true, span: -1 });
        this.menu.addMenuItem(item);

        // Kopfzeile: aktiver Modus
        const header = new St.BoxLayout({ style_class: "gpumodus-header", x_expand: true });
        this.headerIcon = new St.Icon({ style_class: "gpumodus-header-icon", icon_type: St.IconType.SYMBOLIC,
            gicon: this._modeGicon(""), y_align: Clutter.ActorAlign.CENTER });
        this.headerLabel = ellipsize(new St.Label({ style_class: "gpumodus-bold", x_expand: true, y_align: Clutter.ActorAlign.CENTER }));
        this.headerInfo = new St.Label({ style_class: "gpumodus-small gpumodus-dim", y_align: Clutter.ActorAlign.CENTER });
        header.add_child(this.headerIcon);
        header.add_child(this.headerLabel);
        header.add_child(this.headerInfo);
        box.add_child(header);

        // Warum die Automatik diesen Modus gewählt hat
        this.reasonLabel = ellipsize(new St.Label({ style_class: "gpumodus-small gpumodus-dim", visible: false }));
        box.add_child(this.reasonLabel);

        // Vier Modus-Karten in zwei Reihen, darunter die Automatik über die ganze Breite
        this.cards = {};
        const rows = [["stromsparen", "normal"], ["spiel", "ki"], ["automatik"]];
        for (const keys of rows) {
            const row = new St.BoxLayout({ style_class: "gpumodus-cards", x_expand: true });
            equalWidths(row);
            for (const key of keys) {
                const card = this._createCard(key);
                this.cards[key] = card;
                row.add_child(card.actor);
            }
            box.add_child(row);
        }

        // Rückmeldung nach dem Umschalten bzw. Hinweise
        this.messageLabel = wrap(new St.Label({ style_class: "gpumodus-small gpumodus-msg-warn", visible: false }));
        box.add_child(this.messageLabel);

        // Messwerte
        this.tiles = {};
        const tiles = [
            ["load", "Auslastung", 0, 100],
            ["watts", "Verbrauch", 0, 50],
            ["temp", "Temperatur (Hotspot)", 30, 90],
            ["clock", "GPU-Takt", 0, 1000]
        ];
        this.tileBox = new St.BoxLayout({ vertical: true, style_class: "gpumodus-tiles", x_expand: true, visible: false });
        for (let r = 0; r < 2; r++) {
            const row = new St.BoxLayout({ style_class: "gpumodus-tiles", x_expand: true });
            equalWidths(row);
            for (const [key, title, bottom, top] of tiles.slice(r * 2, r * 2 + 2)) {
                const tile = new St.BoxLayout({ vertical: true, style_class: "gpumodus-tile", x_expand: true });
                const value = ellipsize(new St.Label({ text: "–", style_class: "gpumodus-tile-value" }));
                const sub = ellipsize(new St.Label({ text: "", style_class: "gpumodus-small gpumodus-dim" }));
                const spark = new St.DrawingArea({ style_class: "gpumodus-spark", x_expand: true });
                spark.connect("repaint", area => this._drawSpark(area, key, bottom, top));
                tile.add_child(new St.Label({ text: title, style_class: "gpumodus-small gpumodus-dim" }));
                tile.add_child(value);
                tile.add_child(sub);
                tile.add_child(spark);
                row.add_child(tile);
                this.tiles[key] = { value: value, sub: sub, spark: spark };
            }
            this.tileBox.add_child(row);
        }
        box.add_child(this.tileBox);

        // Spannungsabsenkung: eigene, bewusst vorsichtige Einstellung
        this.voltBox = new St.BoxLayout({ vertical: true, style_class: "gpumodus-volt", x_expand: true, visible: false });
        const voltHeader = new St.BoxLayout({ x_expand: true });
        voltHeader.add_child(new St.Label({ text: "Spannungsabsenkung (Undervolt)", style_class: "gpumodus-bold gpumodus-small", x_expand: true }));
        this.voltLabel = new St.Label({ style_class: "gpumodus-small gpumodus-dim" });
        voltHeader.add_child(this.voltLabel);
        this.voltBox.add_child(voltHeader);
        // kurzer Warnhinweis, der ausführliche steht im Tooltip
        const warning = ellipsize(new St.Label({ text: "⚠ Riskant: kann Abstürze verursachen. Neue Stufe gilt nur bis zum Neustart.",
            style_class: "gpumodus-small gpumodus-text-warn", reactive: true, track_hover: true }));
        new Tooltips.Tooltip(warning, "Zu wenig Spannung kann Bildfehler, Abstürze von Spielen oder des ganzen Systems verursachen. "
            + "Eine neue Stufe gilt nur bis zum Neustart – ein Absturz ist mit einem Neustart behoben. "
            + "Erst nach längerem Test unter Last (Spiel, KI) bestätigen. Gilt in allen Modi, die Automatik ändert sie nie.");
        this.voltBox.add_child(warning);
        const voltButtons = new St.BoxLayout({ style_class: "gpumodus-volt-buttons", x_expand: true });
        equalWidths(voltButtons);
        this.voltButtons = {};
        for (const mv of this.P.voltLevels) {
            const button = this._button(mv === 0 ? "Aus" : mv + " mV", () => this._setVolt(mv));
            button.x_expand = true;
            this.voltButtons[mv] = button;
            voltButtons.add_child(button);
        }
        this.voltBox.add_child(voltButtons);
        this.confirmButton = this._button("", () => this._confirmVolt());
        this.confirmButton.x_expand = true;
        this.voltBox.add_child(this.confirmButton);
        box.add_child(this.voltBox);
    }

    _button(text, onClick) {
        const button = new St.Button({ label: text, style_class: "gpumodus-button", can_focus: true });
        button.connect("clicked", onClick);
        return button;
    }

    _createCard(key) {
        const content = new St.BoxLayout({ style_class: "gpumodus-card-content", x_expand: true });
        const icon = new St.Icon({ gicon: this._modeGicon(key), icon_type: St.IconType.SYMBOLIC,
            style_class: "gpumodus-card-icon " + this._modeClass(key), y_align: Clutter.ActorAlign.CENTER });
        const texts = new St.BoxLayout({ vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        const name = ellipsize(new St.Label({ text: this._modeName(key), style_class: "gpumodus-bold" }));
        // Kurzwerte in einer Zeile; Beschreibung und Profil stehen im Tooltip
        const sub = ellipsize(new St.Label({ text: "", style_class: "gpumodus-small gpumodus-dim", visible: false }));
        texts.add_child(name);
        texts.add_child(sub);
        content.add_child(icon);
        content.add_child(texts);
        const button = new St.Button({ style_class: "gpumodus-card", x_expand: true, can_focus: true });
        button.set_child(content);
        button.connect("clicked", () => this._setMode(key));
        const tooltip = new Tooltips.Tooltip(button, "");
        return { actor: button, icon: icon, name: name, sub: sub, tooltip: tooltip };
    }

    _updateMenu() {
        if (!this.menu) return;
        const s = this.s;
        const P = this.P;
        this.headerIcon.gicon = this._modeGicon(this.activeMode || this.mode);
        this.headerIcon.style_class = "gpumodus-header-icon " + this._modeClass(this.activeMode);
        this.headerLabel.set_text("Modus: " + this._modeTitle());
        this.headerInfo.visible = s !== null;
        if (s) this.headerInfo.set_text((s.profiles.join(", ") || "–") + " · " + fmt(s.cap, 0, " W"));
        this.reasonLabel.visible = this.automatic && this.autoReason !== "";
        this.reasonLabel.set_text("Grund: " + this.autoReason);

        const enabled = this.dev !== "" && this.switching === "";
        for (const key in this.cards) {
            const card = this.cards[key];
            const active = this.mode === key;
            // von der Automatik gewählt: schwächer hervorgehoben
            const autoPicked = this.automatic && this.activeMode === key;
            const busy = this.switching === key;
            setClass(card.actor, "gpumodus-card-active", active);
            setClass(card.actor, "gpumodus-card-auto", autoPicked && !active);
            card.actor.reactive = enabled;
            card.actor.opacity = enabled || busy ? 255 : 140;
            card.icon.opacity = busy ? 100 : 255;
            card.name.set_text(this._modeName(key) + (busy ? " …" : ""));
            card.sub.visible = s !== null;
            if (s) {
                card.sub.set_text(key === "automatik"
                    ? (active ? "aktiv – wählt je nach Last, ein manuell gewählter Modus schaltet sie aus" : "aus – wählt je nach Last selbst")
                    : fmt(P.capFor(key, s), 0, " W") + " · " + this._odText(key));
            }
            card.tooltip.set_text(this._modeDescription(key)
                + (key !== "automatik" ? "\nPower-Profil " + P.modeProfiles[key] : "")
                + (autoPicked ? "\nVon der Automatik gewählt" : ""));
        }

        const hint = this.message !== "" ? this.message
            : this.probed && this.dev === "" ? "Keine AMD-Grafikkarte mit Power-Profilen gefunden."
            : this.probed && !this.helper ? "Zum Umschalten einmal „sudo ./install.sh“ im Projektordner ausführen."
            : this.autoMissing ? "Automatik ist gewählt, aber der Dienst läuft nicht (journalctl -u gpu-modus-auto). Automatik erneut wählen."
            : this.deviating && s ? "Die Karte weicht vom Modus ab (Profil " + s.profiles.join(", ") + ", Stufe " + s.level
                + "). Modus erneut wählen, um ihn wiederherzustellen."
            : "";
        this.messageLabel.visible = hint !== "";
        this.messageLabel.set_text(hint);
        this.messageLabel.style_class = "gpumodus-small " + (this.message !== "" && !this.messageIsError ? "gpumodus-msg-ok" : "gpumodus-msg-warn");

        this.tileBox.visible = s !== null;
        if (s) {
            const t = this.tiles;
            t.load.value.set_text(fmt(s.load, 0, " %"));
            t.load.sub.set_text("Speicher " + fmt(s.memLoad, 0, " %") + " · VRAM " + P.formatGiB(s.vramUsed) + " / " + P.formatGiB(s.vramTotal));
            t.watts.value.set_text(fmt(s.watts, 0, " W"));
            t.watts.sub.set_text("Grenze " + fmt(s.cap, 0, " W") + " (" + fmt(s.capMin, 0, "") + "–" + fmt(s.capMax, 0, " W") + ")");
            t.temp.value.set_text(fmt(s.tempHotspot, 0, " °C"));
            t.temp.value.style_class = "gpumodus-tile-value " + tempClass(s.tempHotspot);
            t.temp.sub.set_text("Chip " + fmt(s.tempEdge, 0, "°") + " · Speicher " + fmt(s.tempMem, 0, "°") + " · Lüfter "
                + (isNaN(s.fan) ? "–" : (s.fan > 0 ? Math.round(s.fan) + " U/min" : "aus")));
            t.clock.value.set_text(P.formatMHz(s.sclk));
            t.clock.sub.set_text("Speicher " + P.formatMHz(s.mclk) + (isNaN(s.sclkLimit) ? "" : " · Grenze " + P.formatMHz(s.sclkLimit)));
            for (const key in t) t[key].spark.queue_repaint();
        }

        this.voltBox.visible = s !== null && !isNaN(s.voltOffset);
        if (this.voltBox.visible) {
            this.voltLabel.set_text(this._voltText());
            const voltEnabled = !this.voltBusy && this.helper;
            for (const mv in this.voltButtons) {
                const button = this.voltButtons[mv];
                setClass(button, "gpumodus-button-active", s.voltOffset === Number(mv));
                button.reactive = voltEnabled;
                button.opacity = voltEnabled ? 255 : 140;
            }
            this.confirmButton.visible = s.voltOffset !== 0 && s.voltSaved !== s.voltOffset;
            this.confirmButton.reactive = !this.voltBusy;
            this.confirmButton.label = "✔ " + s.voltOffset + " mV als stabil bestätigen (gilt dann auch nach dem Neustart)";
        }
    }

    _drawSpark(area, key, bottom, top) {
        const list = this.history[key];
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        if (list.length > 1 && this.menu.isOpen) {
            cr.setSourceRGBA(SPARK_RGB[0], SPARK_RGB[1], SPARK_RGB[2], 1);
            cr.setLineWidth(1.5);
            // 1 px Rand, damit die Linie oben und unten nicht abgeschnitten wird
            for (const p of this.P.sparkline(list, list[list.length - 1].time, this._historySpan(), bottom, top)) {
                cr.lineTo(p.x * width, 1 + (1 - p.y) * (height - 2));
            }
            cr.stroke();
        }
        cr.$dispose();
    }

    // ---------- Messen ----------

    _probe() {
        run(PROBE_COMMAND, data => {
            if (this.removed) return;
            const p = this.P.parseProbe(data.stdout);
            this.dev = p.dev;
            this.hwmon = p.hwmon;
            this.helper = p.helper;
            this.probed = true;
            this.readCommand = this.dev !== "" && this.hwmon !== "" ? this.P.readCommand(this.dev, this.hwmon, STATE_FILE) : "";
            // ohne Power-Profil, Overdrive-Tabelle und Grenzen; die ändern sich nur beim Moduswechsel
            this.readLightCommand = this.readCommand !== "" ? this.P.readCommand(this.dev, this.hwmon, STATE_FILE, false) : "";
            this._updateContextMenu();
            this._updateMenu();
            if (this.dev !== "") {
                this._sample(true);
                this._restartTimer();
            }
        });
    }

    _historySpan() {
        return Math.max(60000, Math.max(1, this.interval || 2) * 30000);
    }

    _restartTimer() {
        if (this.timerId) GLib.source_remove(this.timerId);
        this.timerId = 0;
        if (this.dev === "") return;
        const seconds = Math.max(1, this.interval || 2);
        this.timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, seconds * 1000, () => {
            this._sample(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Vollständig beim Öffnen, nach einem Wechsel und sonst alle 30 s (offen alle 10 s), dazwischen leicht
    _sample(forceFull = false) {
        if (this.readCommand === "") return;
        // nie zwei Messungen gleichzeitig, falls die Shell einmal hängt; eine verlangte vollständige wird nachgeholt
        if (this.sampling) {
            if (forceFull) this.fullPending = true;
            return;
        }
        const now = Date.now();
        const full = forceFull || this.fullPending || this.s === null
            || now - (this.lastFull || 0) >= (this.menu && this.menu.isOpen ? 10000 : 30000);
        this.fullPending = false;
        if (full) this.lastFull = now;
        this.sampling = true;
        run(full ? this.readCommand : this.readLightCommand, data => {
            this.sampling = false;
            if (this.removed) return;
            this._update(data.stdout);
            if (this.fullPending) this._sample(true);
        });
    }

    _update(out) {
        const P = this.P;
        const now = Date.now();
        const s = P.parse(out, this.s);
        this.s = s;
        this.mode = P.currentMode(s);
        this.automatic = this.mode === "automatik";
        this.activeMode = P.effectiveMode(s);
        this.autoReason = this.automatic ? s.autoReason : "";
        // Automatik gewählt, aber der Dienst meldet nichts
        this.autoMissing = this.automatic && this.activeMode === "";
        this.deviating = P.deviates(this.activeMode, s);
        const span = this._historySpan();
        const h = this.history;
        h.load = P.historyAdd(h.load, now, s.load, span);
        h.watts = P.historyAdd(h.watts, now, s.watts, span);
        h.temp = P.historyAdd(h.temp, now, s.tempHotspot, span);
        h.clock = P.historyAdd(h.clock, now, s.sclk, span);
        this._updatePanel();
        this._updateContextMenu();
        if (this.menu.isOpen) this._updateMenu();
    }

    // ---------- Umschalten ----------

    // Klick oder Mausrad: einen Modus weiter bzw. zurück. Läuft noch ein Wechsel, wird nur das Ziel
    // vorgemerkt – so geht nie mehr als ein Befehl gleichzeitig an den Helfer.
    _cycleMode(step) {
        if (this.dev === "") return;
        const target = this.P.nextMode(this.pendingTarget || this.switching || this.mode, step);
        this._feedback(target);
        this._setMode(target);
    }

    _setMode(key) {
        if (this.P.allModes.indexOf(key) < 0 || this.dev === "") return;
        if (this.switching !== "") {
            this.pendingTarget = key;
            this._updatePanel();
            return;
        }
        this.pendingTarget = "";
        this.switching = key;
        this.message = "";
        this._updatePanel();
        this._updateMenu();
        // -n: nie nach einem Passwort fragen; ohne sudoers-Regel kommt sofort eine Fehlermeldung
        run("LC_ALL=C sudo -n " + HELPER + " " + key, data => {
            if (this.removed) return;
            this.switching = "";
            if (data.code === 0) {
                this.messageIsError = false;
                this.message = key === "automatik" ? "Automatik eingeschaltet" : "Modus „" + this._modeName(key) + "“ aktiv";
                this.helper = true;
            } else {
                this.messageIsError = true;
                this.message = this.P.switchError(data.stderr);
                if (!this.menu.isOpen) Main.notifyError("Grafikkarten-Modus nicht umgeschaltet", this.message);
            }
            this._clearMessageLater();
            this._updatePanel();
            this._updateMenu();
            this._sample(true);
            if (this.pendingTarget !== "") {
                const next = this.pendingTarget;
                this.pendingTarget = "";
                if (next !== key) this._setMode(next);
            }
        });
    }

    // Spannungsabsenkung in festen Stufen; gilt bis zum Neustart, bis sie bestätigt ist
    _setVolt(mv) {
        if (this.P.voltLevels.indexOf(mv) < 0 || this.voltBusy) return;
        this._runVolt(this.P.voltCommand(mv), mv === 0 ? "Spannung auf Werkseinstellung" : "Spannung " + mv + " mV – gilt bis zum Neustart");
    }

    _confirmVolt() {
        if (this.voltBusy) return;
        this._runVolt("spannung-bestaetigen", "Spannung bestätigt – gilt jetzt auch nach dem Neustart");
    }

    _runVolt(arg, okText) {
        this.voltBusy = true;
        this.message = "";
        this._updateMenu();
        run("LC_ALL=C sudo -n " + HELPER + " " + arg, data => {
            if (this.removed) return;
            this.voltBusy = false;
            this.messageIsError = data.code !== 0;
            this.message = this.messageIsError ? this.P.switchError(data.stderr) : okText;
            this._clearMessageLater();
            this._updateMenu();
            this._sample(true);
        });
    }

    _clearMessageLater() {
        if (this.messageId) GLib.source_remove(this.messageId);
        this.messageId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MESSAGE_MS, () => {
            this.messageId = 0;
            this.message = "";
            this._updateMenu();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Rückmeldung beim Durchschalten: eine einzige, flüchtige Benachrichtigung, die bei jedem Schritt
    // aktualisiert wird (statt einer neuen pro Klick)
    _feedback(key) {
        const title = "Grafikkarte: " + this._modeName(key);
        const body = this._modeDescription(key);
        try {
            if (!this.notifySource) {
                this.notifySource = new MessageTray.SystemNotificationSource();
                Main.messageTray.add(this.notifySource);
                this.notifySource.connect("destroy", () => {
                    this.notifySource = null;
                    this.notification = null;
                });
            }
            const icon = new St.Icon({ gicon: this._modeGicon(key), icon_type: St.IconType.SYMBOLIC, icon_size: 24 });
            if (this.notification) {
                this.notification.update(title, body, { icon: icon });
            } else {
                this.notification = new MessageTray.Notification(this.notifySource, title, body, { icon: icon });
                this.notification.setTransient(true);
                this.notification.connect("destroy", () => { this.notification = null; });
            }
            this.notifySource.notify(this.notification);
        } catch (e) {
            global.logError("gpumodus: " + e.message);
            Main.notify(title, body);
        }
    }

    on_applet_removed_from_panel() {
        this.removed = true;
        for (const id of [this.timerId, this.messageId, this.detailsId]) {
            if (id) GLib.source_remove(id);
        }
        this.timerId = this.messageId = this.detailsId = 0;
        if (this.notifySource) this.notifySource.destroy();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new GpuModusApplet(metadata, orientation, panelHeight, instanceId);
}
