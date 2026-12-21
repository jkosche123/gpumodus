// Tests für Plasma 5 und Cinnamon: gleiche Logik, gleiche Einstellungen, gleiche Version wie plasma6
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const APPLET = "cinnamon/gpumodus@local";
const read = rel => fs.readFileSync(path.join(ROOT, rel), "utf8");

function hasCommand(cmd) {
    try {
        execFileSync("sh", ["-c", "command -v " + cmd], { stdio: "pipe" });
        return true;
    } catch (e) {
        return false;
    }
}

// loadParse aus applet.js herauslösen und mit einem Datei-Leser ausführen, der das Repo liest
function cinnamonParse() {
    const fn = /function loadParse\(dir\) \{[\s\S]*?\n\}/.exec(read(APPLET + "/applet.js"));
    assert.ok(fn, "loadParse nicht gefunden");
    const readText = file => fs.readFileSync(file, "utf8");
    return new Function("readText", fn[0] + "\nreturn loadParse;")(readText)(path.join(ROOT, APPLET));
}

test("plasma5, plasma6 und cinnamon nutzen dieselbe parse.js und dieselben Symbole", () => {
    const p6 = read("plasma6/contents/code/parse.js");
    assert.equal(read("plasma5/contents/code/parse.js"), p6);
    assert.equal(read(APPLET + "/parse.js"), p6);
    for (const name of fs.readdirSync(path.join(ROOT, "plasma6/contents/icons"))) {
        const svg = read("plasma6/contents/icons/" + name);
        assert.equal(read("plasma5/contents/icons/" + name), svg, name);
        assert.equal(read(APPLET + "/icons/" + name), svg, name);
    }
});

test("alle Varianten und build.sh haben dieselbe Version", () => {
    const version = /VERSION="([^"]+)"/.exec(read("build.sh"))[1];
    assert.equal(JSON.parse(read("plasma6/metadata.json")).KPlugin.Version, version);
    assert.equal(JSON.parse(read("plasma5/metadata.json")).KPlugin.Version, version);
    assert.equal(JSON.parse(read(APPLET + "/metadata.json")).version, version);
    assert.equal(JSON.parse(read(APPLET + "/metadata.json")).uuid, "gpumodus@local");
});

test("Cinnamon-Applet lädt parse.js trotz .pragma-Zeile", () => {
    const C = cinnamonParse();
    assert.deepEqual([...C.allModes], ["stromsparen", "normal", "spiel", "ki", "automatik"]);
    assert.equal(C.nextMode("ki", 1), "automatik");
    const s = C.parse("/sys/x/power1_average:11000000\n/var/lib/gpu-modus/modus:spiel\n");
    assert.equal(s.watts, 11);
    assert.equal(C.currentMode(s), "spiel");
});

test("Cinnamon-Applet nutzt nur Namen, die loadParse liefert", () => {
    const C = cinnamonParse();
    const used = new Set();
    for (const m of read(APPLET + "/applet.js").matchAll(/\bP\.(\w+)/g)) used.add(m[1]);
    assert.ok(used.size > 10);
    for (const name of used) assert.notEqual(C[name], undefined, "P." + name + " fehlt in loadParse");
});

test("Cinnamon-Einstellungen entsprechen der Plasma-Konfiguration", () => {
    const schema = JSON.parse(read(APPLET + "/settings-schema.json"));
    const xml = read("plasma6/contents/config/main.xml");
    assert.equal(read("plasma5/contents/config/main.xml"), xml);
    const entries = {};
    for (const m of xml.matchAll(/<entry name="(\w+)" type="\w+">\s*<default>([^<]+)<\/default>/g)) {
        entries[m[1]] = JSON.parse(m[2]);
    }
    assert.ok(Object.keys(entries).length >= 6);
    for (const key in entries) {
        assert.ok(schema[key], key + " fehlt im Cinnamon-Schema");
        assert.equal(schema[key].default, entries[key], key);
    }
    const applet = read(APPLET + "/applet.js");
    for (const key in entries) assert.match(applet, new RegExp("\"" + key + "\""), key + " wird im Applet nicht gebunden");
});

test("Cinnamon-Applet ruft den Helfer nur mit erlaubten Wörtern auf", () => {
    const applet = read(APPLET + "/applet.js");
    assert.match(applet, /"LC_ALL=C sudo -n " \+ HELPER \+ " " \+ key/);
    assert.match(applet, /const HELPER = "\/usr\/local\/bin\/gpu-modus";/);
    // nur Modi aus allModes und Spannungsbefehle aus voltCommand
    assert.match(applet, /_setMode\(key\) \{\s*if \(this\.P\.allModes\.indexOf\(key\) < 0/);
    assert.match(applet, /this\.P\.voltLevels\.indexOf\(mv\) < 0/);
});

test("Plasma 5: Qt-5-Imports, DataSource und Menü über setAction", () => {
    const main = read("plasma5/contents/ui/main.qml");
    assert.doesNotMatch(main, /plasma5support|PlasmoidItem|contextualActions|Plasmoid\.configuration/);
    assert.match(main, /PlasmaCore\.DataSource/);
    for (const file of ["main.qml", "FullView.qml", "configGeneral.qml"]) {
        for (const line of read("plasma5/contents/ui/" + file).split("\n").filter(l => /^import Qt|^import org/.test(l))) {
            assert.match(line, / \d+\.\d+( as \w+)?$/, file + ": " + line);
        }
    }
    for (const m of main.matchAll(/setAction\("(\w+)"/g)) {
        if (m[1] === "mode_title") continue;
        assert.match(main, new RegExp("function action_" + m[1] + "\\(\\)"), "action_" + m[1] + " fehlt");
    }
    for (const mode of ["stromsparen", "normal", "spiel", "ki", "automatik"]) {
        assert.match(main, new RegExp("function action_mode_" + mode + "\\(\\) \\{ setMode\\(\"" + mode + "\"\\)"));
    }
    const meta = JSON.parse(read("plasma5/metadata.json"));
    assert.equal(meta["X-Plasma-API"], "declarativeappletscript");
    assert.equal(meta.KPlugin.Id, JSON.parse(read("plasma6/metadata.json")).KPlugin.Id);
});

test("Plasma 5 und 6: gleicher Funktionsumfang in FullView", () => {
    const strip = s => s.split("\n").filter(l => !/^import /.test(l)).join("\n");
    assert.equal(strip(read("plasma5/contents/ui/FullView.qml")), strip(read("plasma6/contents/ui/FullView.qml")));
});

test("Plasma 5: qmllint (Syntax) ohne Fehler", { skip: !hasCommand("qmllint-qt5") && "qmllint-qt5 fehlt" }, () => {
    for (const file of ["ui/main.qml", "ui/FullView.qml", "ui/configGeneral.qml", "config/config.qml"]) {
        execFileSync("qmllint-qt5", [path.join(ROOT, "plasma5/contents", file)], { stdio: "pipe" });
    }
});

test("Cinnamon: applet.js ist gültiges JavaScript", () => {
    execFileSync(process.execPath, ["--check", path.join(ROOT, APPLET, "applet.js")], { stdio: "pipe" });
    JSON.parse(read(APPLET + "/settings-schema.json"));
});

test("Cinnamon: keine negativen Abstände im Stylesheet (zerlegen das Panel-Layout)", () => {
    // eine negative margin ergibt eine negative Mindestbreite, Clutter rechnet dann mit 2^32 Pixeln
    assert.doesNotMatch(read(APPLET + "/stylesheet.css"), /margin[\w-]*:\s*-/);
});
