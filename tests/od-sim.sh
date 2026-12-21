#!/bin/bash
# Aufruf: tests/od-sim.sh system/gpu-modus <modus> [spannung] – zeigt, was set_od an die Karte schreiben würde
set -euo pipefail
src=$(sed -n "/^# Höchster GPU-Takt/,/^od_summary()/p" "$1" | sed '$d')
eval "$src"
DIR=$(mktemp -d); trap 'rm -rf "$DIR"' EXIT
mkdir -p "$DIR/gpu_od/fan_ctrl"
printf 'OD_SCLK:\n0: 500Mhz\n1: 2660Mhz\nOD_MCLK:\n0: 97Mhz\n1: 1219MHz\n' > "$DIR/pp_od_clk_voltage"
VOLT_RUN=$DIR/spannung
[ -n "${3:-}" ] && echo "$3" > "$VOLT_RUN"
od_put() { echo "${1#$DIR/} <- $2"; }
set_od "$DIR" "$2"
