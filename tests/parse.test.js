// Tests für plasma6/contents/code/parse.js – ausführen mit: node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const file = path.join(__dirname, "..", "plasma6", "contents", "code", "parse.js");
const P = {};
vm.runInNewContext(fs.readFileSync(file, "utf8").replace(/^\.pragma library\s*/, ""), P);

const D = "/sys/class/drm/card1/device";
const H = D + "/hwmon/hwmon2";

const SAMPLE = [
    D + "/gpu_busy_percent:4",
    D + "/mem_busy_percent:1",
    D + "/mem_info_vram_used:1213513728",
    D + "/mem_info_vram_total:17163091968",
    D + "/power_dpm_force_performance_level:auto",
    H + "/power1_average:11000000",
    H + "/power1_cap:219000000",
    H + "/power1_cap_min:212000000",
    H + "/power1_cap_default:236000000",
    H + "/power1_cap_max:280000000",
    H + "/temp1_input:50000",
    H + "/temp2_input:54000",
    H + "/temp3_input:52000",
    H + "/freq1_input:42000000",
    H + "/freq2_input:96000000",
    H + "/fan1_input:0",
    "/var/lib/gpu-modus/modus:ki",
    "profil: 5        COMPUTE*:",
    ""
].join("\n");

test("parseProbe", () => {
    assert.deepEqual({ ...P.parseProbe(D + "\n" + H + "\nhelper\n") }, { dev: D, hwmon: H, helper: true });
    assert.deepEqual({ ...P.parseProbe("\n") }, { dev: "", hwmon: "", helper: false });
});

test("parse liest alle Werte", () => {
    const s = P.parse(SAMPLE);
    assert.equal(s.load, 4);
    assert.equal(s.watts, 11);
    assert.equal(s.cap, 219);
    assert.equal(s.capMin, 212);
    assert.equal(s.tempHotspot, 54);
    assert.equal(s.sclk, 42);
    assert.equal(s.mclk, 96);
    assert.equal(s.fan, 0);
    assert.deepEqual([...s.profiles], ["COMPUTE"]);
    assert.equal(s.storedMode, "ki");
    assert.equal(P.currentMode(s), "ki");
    assert.equal(P.deviates("ki", s), false);
});

test("power1_input hat Vorrang vor power1_average", () => {
    const s = P.parse(SAMPLE + H + "/power1_input:25500000\n");
    assert.equal(s.watts, 25.5);
});

test("Leistungsgrenzen wie im Helfer", () => {
    const s = P.parse(SAMPLE);
    assert.equal(P.capFor("stromsparen", s), 212);
    assert.equal(P.capFor("normal", s), 236);
    assert.equal(P.capFor("spiel", s), 280);
    assert.equal(P.capFor("ki", s), 219);
});

test("Modus ohne gemerkten Wert aus dem Profil, mehrere Profile = unklar", () => {
    const base = SAMPLE.replace("/var/lib/gpu-modus/modus:ki\n", "");
    assert.equal(P.currentMode(P.parse(base.replace("COMPUTE", "3D_FULL_SCREEN"))), "spiel");
    assert.equal(P.currentMode(P.parse(base + "profil: 0 BOOTUP_DEFAULT*:\n")), "");
});

test("Abweichung bei falscher Grenze, Stufe oder Profil", () => {
    const s = P.parse(SAMPLE);
    assert.equal(P.deviates("normal", s), true);
    assert.equal(P.deviates("ki", P.parse(SAMPLE.replace(":auto", ":manual"))), true);
    assert.equal(P.deviates("ki", P.parse(SAMPLE.replace("219000000", "236000000"))), true);
    // gerundete Grenze (Spiel: 280 W geschrieben, 278 W gelesen) ist keine Abweichung
    const spiel = P.parse(SAMPLE.replace("219000000", "278000000").replace("COMPUTE", "3D_FULL_SCREEN").replace("modus:ki", "modus:spiel"));
    assert.equal(P.deviates("spiel", spiel), false);
});

test("Fehlermeldungen von sudo", () => {
    assert.match(P.switchError("sudo: a password is required"), /install\.sh/);
    assert.equal(P.switchError("gpu-modus: anderer Aufruf läuft noch"), "anderer Aufruf läuft noch");
});

test("readCommand läuft gegen die echte Karte (falls vorhanden)", { skip: !fs.existsSync(D + "/pp_power_profile_mode") }, () => {
    const out = execFileSync("sh", ["-c", P.readCommand(D, fs.readdirSync(D + "/hwmon").map(h => D + "/hwmon/" + h)[0], "/var/lib/gpu-modus/modus")], { encoding: "utf8" });
    const s = P.parse(out);
    assert.ok(s.profiles.length >= 1);
    assert.ok(s.capDefault > 0);
    assert.ok(!isNaN(s.tempEdge));
});

test("Automatik: gewählter Modus, Grund, Abweichung gegen den Automatik-Modus", () => {
    const auto = SAMPLE.replace("/var/lib/gpu-modus/modus:ki", "/var/lib/gpu-modus/modus:automatik")
        + "/run/gpu-modus/auto-modus:ki\n/run/gpu-modus/auto-grund:ollama, 97 % Last\n";
    const s = P.parse(auto);
    assert.equal(P.currentMode(s), "automatik");
    assert.equal(P.effectiveMode(s), "ki");
    assert.equal(s.autoReason, "ollama, 97 % Last");
    assert.equal(P.deviates(P.effectiveMode(s), s), false);
    // Dienst läuft nicht: kein Automatik-Modus, keine Abweichung, die Oberfläche warnt eigens
    const dead = P.parse(SAMPLE.replace("/var/lib/gpu-modus/modus:ki", "/var/lib/gpu-modus/modus:automatik"));
    assert.equal(P.effectiveMode(dead), "");
    assert.equal(P.deviates(P.effectiveMode(dead), dead), false);
});

test("Helfer: Shell-Syntax und Ablehnung ohne root", () => {
    const helper = path.join(__dirname, "..", "system", "gpu-modus");
    execFileSync("bash", ["-n", helper]);
    for (const arg of ["automatik", "automatik-dienst", "spiel"]) {
        assert.throws(() => execFileSync(helper, [arg], { stdio: "pipe" }), /root/);
    }
    assert.throws(() => execFileSync(helper, ["turbo"], { stdio: "pipe" }), /unbekannter Modus/);
});

test("Automatik-Simulation: hoch nach 6 s, runter mit Nachlauf", () => {
    const root = path.join(__dirname, "..");
    const out = execFileSync("bash", [path.join(__dirname, "automatik-sim.sh"), path.join(root, "system", "gpu-modus")], { encoding: "utf8" });
    const modes = out.trim().split("\n").map(l => /→\s+(\S+)/.exec(l)[1]);
    const order = modes.filter((m, i) => i === 0 || modes[i - 1] !== m);
    assert.deepEqual(order, ["normal", "spiel", "normal", "ki", "normal", "stromsparen"]);
    assert.match(out, /spiel \(spiel\.exe, 97 % Last\)/);
    assert.match(out, /ki \(ollama, 95 % Last\)/);
});

test("Klick-Reihenfolge und Spannungsbefehle", () => {
    assert.equal(P.nextMode("automatik", 1), "stromsparen");
    assert.equal(P.nextMode("ki", 1), "automatik");
    assert.equal(P.nextMode("automatik", -1), "ki");
    assert.equal(P.nextMode("", 1), "automatik");
    assert.equal(P.voltCommand(0), "spannung-aus");
    assert.equal(P.voltCommand(-50), "spannung-50");
});

test("Overdrive-Werte werden gelesen", () => {
    const s = P.parse(SAMPLE + "odsclk:1800Mhz\nodvolt:-50mV\nfanziel:95\nfanstopp:60\n/run/gpu-modus/spannung:-50\nspannung-bestaetigt:-50\n");
    assert.equal(s.sclkLimit, 1800);
    assert.equal(s.voltOffset, -50);
    assert.equal(s.voltRun, -50);
    assert.equal(s.voltSaved, -50);
    assert.equal(s.fanTarget, 95);
    assert.equal(s.fanStop, 60);
});

test("Helfer schreibt je Modus die richtigen Overdrive-Befehle (Simulation)", () => {
    const helper = path.join(__dirname, "..", "system", "gpu-modus");
    const sim = (...args) => execFileSync("bash", [path.join(__dirname, "od-sim.sh"), helper, ...args], { encoding: "utf8" }).trim().split("\n");
    const normal = sim("normal");
    assert.equal(normal[0], "pp_od_clk_voltage <- r");
    assert.equal(normal[normal.length - 1], "pp_od_clk_voltage <- c");
    assert.ok(!normal.some(l => /<- (s 1|vo|\d)/.test(l)), "Normal setzt nur zurück");
    assert.ok(sim("stromsparen").includes("pp_od_clk_voltage <- s 1 1800"));
    assert.ok(sim("ki").includes("pp_od_clk_voltage <- s 1 2000"));
    assert.ok(sim("spiel").includes("gpu_od/fan_ctrl/fan_target_temperature <- 80"));
    // Spannung bleibt in jedem Modus erhalten, auch wenn die Automatik umschaltet
    assert.ok(sim("spiel", "-50").includes("pp_od_clk_voltage <- vo -50"));
    assert.ok(!sim("spiel").some(l => l.includes("vo ")));
});

// Nachgebaute sysfs-Dateien mit den Formaten der RX 7800 XT
function fakeCard() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gpumodus-"));
    const dev = path.join(root, "device");
    const hw = path.join(dev, "hwmon", "hwmon9");
    const state = path.join(root, "state");
    fs.mkdirSync(hw, { recursive: true });
    fs.mkdirSync(path.join(dev, "gpu_od", "fan_ctrl"), { recursive: true });
    fs.mkdirSync(state);
    const w = (f, t) => fs.writeFileSync(f, t);
    w(dev + "/gpu_busy_percent", "97\n");
    w(dev + "/mem_busy_percent", "12\n");
    w(dev + "/mem_info_vram_used", "1073741824\n");
    w(dev + "/mem_info_vram_total", "17163091968\n");
    w(dev + "/power_dpm_force_performance_level", "auto\n");
    w(dev + "/pp_power_profile_mode", "PROFILE_INDEX(NAME) CLOCK_TYPE(NAME) FPS\n 0 BOOTUP_DEFAULT :\n"
        + "                    0(       GFXCLK)       0\n 5 COMPUTE*:\n                    0(       GFXCLK)       0\n");
    w(dev + "/pp_od_clk_voltage", "OD_SCLK:\n0: 500Mhz\n1: 2000Mhz\nOD_MCLK:\n0: 97Mhz\n1: 1219MHz\nOD_RANGE:\n"
        + "SCLK:     500Mhz       5000Mhz\nOD_VDDGFX_OFFSET:\n-25mV\n");
    w(dev + "/gpu_od/fan_ctrl/fan_target_temperature", "FAN_TARGET_TEMPERATURE:\n85\nOD_RANGE:\nTARGET_TEMPERATURE: 25 110\n");
    w(dev + "/gpu_od/fan_ctrl/fan_zero_rpm_stop_temperature", "FAN_ZERO_RPM_STOP_TEMPERATURE:\n55\nOD_RANGE:\n");
    for (const [f, v] of [["power1_average", "180000000"], ["power1_cap", "219000000"], ["power1_cap_min", "212000000"],
        ["power1_cap_default", "236000000"], ["power1_cap_max", "280000000"], ["temp1_input", "61000"],
        ["temp2_input", "78000"], ["temp3_input", "70000"], ["freq1_input", "2000000000"], ["freq2_input", "1218000000"],
        ["fan1_input", "1500"]]) w(hw + "/" + f, v + "\n");
    w(state + "/modus", "ki\n");
    w(state + "/spannung", "-25\n");
    return { root, dev, hw, stateFile: state + "/modus" };
}

test("readCommand: vollständige Messung liest Profil, Overdrive und Lüftervorgaben mit einem awk", () => {
    const c = fakeCard();
    try {
        const cmd = P.readCommand(c.dev, c.hw, c.stateFile);
        assert.equal(cmd.match(/\bawk\b/g).length, 1);
        assert.ok(!/\b(sed|grep|cat)\b/.test(cmd));
        const s = P.parse(execFileSync("sh", ["-c", cmd], { encoding: "utf8" }));
        assert.equal(s.full, true);
        assert.deepEqual(Array.from(s.profiles), ["COMPUTE"]);
        assert.equal(s.sclkLimit, 2000);
        assert.equal(s.voltOffset, -25);
        assert.equal(s.voltSaved, -25);
        assert.equal(s.fanTarget, 85);
        assert.equal(s.fanStop, 55);
        assert.deepEqual([s.cap, s.capMin, s.capDefault, s.capMax], [219, 212, 236, 280]);
        assert.equal(s.load, 97);
        assert.equal(s.storedMode, "ki");
        assert.equal(P.deviates("ki", s), false);
    } finally {
        fs.rmSync(c.root, { recursive: true, force: true });
    }
});

test("readCommand: leichte Messung mit einem grep, langsame Werte aus der letzten vollständigen", () => {
    const c = fakeCard();
    try {
        const light = P.readCommand(c.dev, c.hw, c.stateFile, false);
        assert.equal(light.match(/\bgrep\b/g).length, 1);
        for (const f of ["pp_power_profile_mode", "pp_od_clk_voltage", "power1_cap", "fan_target_temperature", "mem_info_vram_total"]) {
            assert.ok(!light.includes(f), f);
        }
        const full = P.parse(execFileSync("sh", ["-c", P.readCommand(c.dev, c.hw, c.stateFile)], { encoding: "utf8" }));
        fs.writeFileSync(c.dev + "/gpu_busy_percent", "3\n");
        const out = execFileSync("sh", ["-c", light], { encoding: "utf8" });
        const s = P.parse(out, full);
        assert.equal(s.full, false);
        assert.equal(s.load, 3);
        for (const k of P.slowFields) assert.deepEqual(s[k], full[k], k);
        // ohne vorige Messung bleiben die langsamen Werte leer, statt falsch zu sein
        assert.ok(Number.isNaN(P.parse(out).cap));
    } finally {
        fs.rmSync(c.root, { recursive: true, force: true });
    }
});

test("readCommand: fehlende Dateien stören nicht", () => {
    const out = execFileSync("sh", ["-c", P.readCommand("/nicht/da", "/nicht/da/hwmon0", "/nicht/da/modus")], { encoding: "utf8" });
    assert.equal(out, "voll:1\n");
});
