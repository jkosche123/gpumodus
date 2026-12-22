.pragma library

// Auswertung der sysfs-Werte der Grafikkarte; ohne Qt-Abhängigkeiten, damit node die Tests ausführen kann

// Modi, die die Karte selbst einnehmen kann; "automatik" wählt zwischen ihnen
var modes = ["stromsparen", "normal", "spiel", "ki"];
var allModes = modes.concat(["automatik"]);

var modeProfiles = {
    // POWER_SAVING braucht im Leerlauf mehr Strom (gemessen 19–22 W statt 11–12 W), siehe Helfer
    stromsparen: "BOOTUP_DEFAULT",
    normal: "BOOTUP_DEFAULT",
    spiel: "3D_FULL_SCREEN",
    ki: "COMPUTE"
};

// Ausgabe der Probe: Zeile 1 Kartenverzeichnis, Zeile 2 hwmon, danach "helper", wenn gpu-modus installiert ist
function parseProbe(text) {
    var lines = String(text).split("\n").map(function (l) { return l.trim(); });
    var dev = lines[0] && lines[0].indexOf("/sys/") === 0 ? lines[0] : "";
    var hwmon = dev && lines[1] && lines[1].indexOf("/sys/") === 0 ? lines[1] : "";
    return { dev: dev, hwmon: hwmon, helper: lines.indexOf("helper") >= 0 };
}

// Befehl für einen Messtakt: grep -H liefert "pfad:wert", danach die aktiven Profile mit Präfix "profil:"
// Messbefehl: ein einziges awk liest alle Dateien und gibt "<datei>:<zeile>" bzw. "<schlüssel>:<wert>" aus.
// full = false lässt die langsamen Dateien weg, die sich nur beim Moduswechsel ändern (Power-Profil braucht
// im Treiber allein ~2 ms, dazu Overdrive-Tabelle, Lüftervorgaben, Grenzen); parse() übernimmt sie dann
// aus der letzten vollständigen Messung. Fehlende Dateien überspringt die Shell, bevor awk startet.
var slowDeviceFiles = ["mem_info_vram_total", "pp_power_profile_mode", "pp_od_clk_voltage",
    "gpu_od/fan_ctrl/fan_target_temperature", "gpu_od/fan_ctrl/fan_zero_rpm_stop_temperature"];
var slowHwmonFiles = ["power1_cap", "power1_cap_min", "power1_cap_default", "power1_cap_max"];

function readCommand(dev, hwmon, stateFile, full) {
    var withSlow = full !== false;
    var files = ["gpu_busy_percent", "mem_busy_percent", "mem_info_vram_used",
        "power_dpm_force_performance_level"].map(function (f) { return dev + "/" + f; });
    ["power1_average", "power1_input", "temp1_input", "temp2_input", "temp3_input",
        "freq1_input", "freq2_input", "fan1_input"].forEach(function (f) { files.push(hwmon + "/" + f); });
    var stateDir = stateFile.slice(0, stateFile.lastIndexOf("/"));
    files.push(stateFile, "/run/gpu-modus/auto-modus", "/run/gpu-modus/auto-grund", "/run/gpu-modus/spannung");
    // ohne die langsamen Dateien reicht ein grep (startet schneller als awk)
    if (!withSlow) return "grep -sH . " + files.join(" ") + "; true";
    {
        slowDeviceFiles.forEach(function (f) { files.push(dev + "/" + f); });
        slowHwmonFiles.forEach(function (f) { files.push(hwmon + "/" + f); });
        // bestätigte Spannung heißt auch "spannung": eigener Schlüssel
        files.push(stateDir + "/spannung");
    }
    // "voll:1" kennzeichnet eine vollständige Messung für parse()
    var prog = "BEGIN { print \"voll:1\" } FNR == 1 { od = 0; vdd = 0 } "
        + "FILENAME == S { print \"spannung-bestaetigt:\" $0; next } "
        + "FILENAME ~ /pp_power_profile_mode$/ { if ($0 ~ /^ *[0-9]+ +[A-Z0-9_]+ *[*]/) print \"profil:\" $0; next } "
        // Overdrive: höchster GPU-Takt (Zeile "1:" unter OD_SCLK) und Spannungsversatz (Zeile nach OD_VDDGFX_OFFSET)
        + "FILENAME ~ /pp_od_clk_voltage$/ { if (vdd) { print \"odvolt:\" $0; vdd = 0 } "
        + "if ($0 ~ /^OD_SCLK:/) od = 1; else if ($0 ~ /^OD_MCLK:/) od = 0; "
        + "else if (od && $0 ~ /^1: */) { v = $0; sub(/^1: */, \"\", v); print \"odsclk:\" v } "
        + "if ($0 ~ /^OD_VDDGFX_OFFSET:/) vdd = 1; next } "
        // Lüfter-Zieltemperatur und Stopp-Temperatur stehen jeweils in Zeile 2
        + "FILENAME ~ /fan_target_temperature$/ { if (FNR == 2) print \"fanziel:\" $0; next } "
        + "FILENAME ~ /fan_zero_rpm_stop_temperature$/ { if (FNR == 2) print \"fanstopp:\" $0; next } "
        + "$0 != \"\" { print FILENAME \":\" $0 }";
    return "set --; for f in " + files.join(" ") + "; do [ -r \"$f\" ] && set -- \"$@\" \"$f\"; done; "
        // ohne lesbare Datei liest awk /dev/null und gibt nur "voll:1" aus
        + "awk -v S=" + stateDir + "/spannung '" + prog + "' \"$@\" < /dev/null; true";
}

function num(raw) {
    var v = parseFloat(raw);
    return isNaN(v) ? NaN : v;
}

// Werte, die nur die vollständige Messung liest; bei einer leichten übernimmt parse() sie aus prev
var slowFields = ["vramTotal", "cap", "capMin", "capDefault", "capMax", "profiles", "sclkLimit", "voltOffset",
    "voltSaved", "fanTarget", "fanStop"];

function parse(text, prev) {
    var raw = {};
    var profiles = [];
    String(text).split("\n").forEach(function (line) {
        var i = line.indexOf(":");
        if (i < 0) return;
        var key = line.slice(0, i);
        var value = line.slice(i + 1).trim();
        if (key === "profil") {
            var m = /^\s*\d+\s+([A-Z0-9_]+)\s*\*/.exec(line.slice(i + 1));
            if (m) profiles.push(m[1]);
            return;
        }
        raw[key.slice(key.lastIndexOf("/") + 1)] = value;
    });
    var full = raw.voll === "1";
    var power = num(raw.power1_input);
    if (isNaN(power)) power = num(raw.power1_average);
    var stored = raw.modus || "";
    var r = {
        load: num(raw.gpu_busy_percent),
        memLoad: num(raw.mem_busy_percent),
        vramUsed: num(raw.mem_info_vram_used),
        vramTotal: num(raw.mem_info_vram_total),
        level: raw.power_dpm_force_performance_level || "",
        watts: power / 1e6,
        cap: num(raw.power1_cap) / 1e6,
        capMin: num(raw.power1_cap_min) / 1e6,
        capDefault: num(raw.power1_cap_default) / 1e6,
        capMax: num(raw.power1_cap_max) / 1e6,
        tempEdge: num(raw.temp1_input) / 1000,
        tempHotspot: num(raw.temp2_input) / 1000,
        tempMem: num(raw.temp3_input) / 1000,
        sclk: num(raw.freq1_input) / 1e6,
        mclk: num(raw.freq2_input) / 1e6,
        fan: num(raw.fan1_input),
        profiles: profiles,
        storedMode: allModes.indexOf(stored) >= 0 ? stored : "",
        // nur gesetzt, solange der Automatik-Dienst läuft
        autoMode: modes.indexOf(raw["auto-modus"]) >= 0 ? raw["auto-modus"] : "",
        autoReason: raw["auto-grund"] || "",
        sclkLimit: num(raw.odsclk),
        voltOffset: num(raw.odvolt),
        // Stufe, die der Helfer gesetzt hat (gilt bis zum Neustart), und die als stabil bestätigte
        voltRun: raw.spannung !== undefined ? num(raw.spannung) : 0,
        voltSaved: raw["spannung-bestaetigt"] !== undefined ? num(raw["spannung-bestaetigt"]) : 0,
        fanTarget: num(raw.fanziel),
        fanStop: num(raw.fanstopp),
        full: full
    };
    if (!full && prev) slowFields.forEach(function (k) { r[k] = prev[k]; });
    return r;
}

// Feste Spannungsstufen in mV (wie im Helfer); 0 = Werkseinstellung
var voltLevels = [0, -25, -50, -75];

function voltCommand(mv) {
    return mv === 0 ? "spannung-aus" : "spannung" + mv;
}

// Takt- und Lüftervorgaben je Modus (wie im Helfer), NaN = Werkseinstellung
var modeSclk = { stromsparen: 1800, ki: 2000 };
var modeFanTarget = { stromsparen: 95, spiel: 80, ki: 85 };

// Reihenfolge beim Durchschalten per Klick
var cycleOrder = ["automatik", "stromsparen", "normal", "spiel", "ki"];

function nextMode(mode, step) {
    var i = cycleOrder.indexOf(mode);
    if (i < 0) return step < 0 ? cycleOrder[cycleOrder.length - 1] : cycleOrder[0];
    return cycleOrder[(i + (step < 0 ? cycleOrder.length - 1 : 1)) % cycleOrder.length];
}

// Leistungsgrenze in Watt, die gpu-modus für einen Modus setzt (gleiche Rechnung wie im Helfer)
function capFor(mode, s) {
    var cap;
    if (mode === "stromsparen") cap = s.capMin;
    else if (mode === "spiel") cap = s.capMax;
    else if (mode === "ki") cap = Math.floor(s.capDefault * 0.93);
    else cap = s.capDefault;
    return Math.max(s.capMin, Math.min(s.capMax, cap));
}

// Modus, den die Karte gerade hat: der gemerkte Modus, sonst aus dem Profil abgeleitet
function currentMode(s) {
    if (s.storedMode) return s.storedMode;
    // ohne gemerkten Modus: BOOTUP_DEFAULT ist Normal (Stromsparen erkennt man nur am gemerkten Modus)
    for (var i = 1; i < modes.length; i++) {
        if (s.profiles.length === 1 && s.profiles[0] === modeProfiles[modes[i]]) return modes[i];
    }
    return "";
}

// Modus, den die Karte tatsächlich haben soll: bei Automatik der von ihr gewählte
function effectiveMode(s) {
    var mode = currentMode(s);
    return mode === "automatik" ? s.autoMode : mode;
}

// true, wenn Profil, Stufe oder Leistungsgrenze nicht zum Modus passen (z. B. von Hand geändert)
function deviates(mode, s) {
    if (!mode || isNaN(s.cap)) return false;
    if (s.level !== "auto") return true;
    if (s.profiles.indexOf(modeProfiles[mode]) < 0) return true;
    // der Treiber rundet die Grenze (280 W geschrieben, 278 W gelesen)
    return Math.abs(s.cap - capFor(mode, s)) > 5;
}

function historyAdd(list, time, value, span) {
    var next = list.filter(function (p) { return p.time >= time - span && p.time < time; });
    if (!isNaN(value)) next.push({ time: time, value: value });
    return next;
}

function sparkline(list, now, span, bottom, top) {
    list.forEach(function (p) { top = Math.max(top, p.value); });
    return list.map(function (p) {
        return {
            x: Math.max(0, Math.min(1, 1 - (now - p.time) / span)),
            y: Math.max(0, (p.value - bottom) / (top - bottom))
        };
    });
}

function formatGiB(bytes) {
    return isNaN(bytes) ? "–" : (bytes / 1073741824).toFixed(1).replace(".", ",") + " GiB";
}

function formatMHz(mhz) {
    if (isNaN(mhz)) return "–";
    return mhz >= 1000 ? (mhz / 1000).toFixed(2).replace(".", ",") + " GHz" : Math.round(mhz) + " MHz";
}

// Meldung von sudo bzw. gpu-modus in einen verständlichen Satz übersetzen
function switchError(stderr) {
    var e = String(stderr || "").trim();
    if (/password is required|terminal is required|a password|Passwort/i.test(e)) {
        return "Keine Berechtigung ohne Passwort – bitte einmal „sudo ./install.sh“ im Projektordner ausführen.";
    }
    if (/command not found|No such file|nicht gefunden/.test(e) && e.indexOf("gpu-modus:") < 0) {
        return "Helfer /usr/local/bin/gpu-modus fehlt – bitte „sudo ./install.sh“ ausführen.";
    }
    return e.replace(/^gpu-modus:\s*/, "") || "Umschalten fehlgeschlagen.";
}
