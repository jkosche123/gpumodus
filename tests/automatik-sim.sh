#!/bin/bash
# Aufruf: tests/automatik-sim.sh system/gpu-modus – spielt einen Lastverlauf durch die Automatik (ohne root, ohne Karte)
# Simulation der Automatik: Lastverlauf aus $SCRIPT, Zeitsprung 2 s pro Takt
set -euo pipefail
src=$(sed -n "/^TICK=/,/^RECHECK=/p" "$1"; sed -n "/^# Erste AMD-Karte/,/^status()/p" "$1" | sed "\$d")
eval "$src"
RUN_DIR=$(mktemp -d)
T=1000; STEP=0
# Lastverlauf: "busy:art" pro Takt; art g=3D, c=Compute(Vulkan), k=ROCm(kfd)
mapfile -t SCRIPT < <(
  for i in $(seq 1 5); do echo 3:-; done            # Leerlauf
  for i in $(seq 1 3); do echo 25:-; done           # Video/Browser
  for i in $(seq 1 15); do echo 97:g; done          # Spiel
  for i in $(seq 1 20); do echo 5:-; done           # Spiel zu
  for i in $(seq 1 10); do echo 95:k; done          # ollama ROCm
  for i in $(seq 1 3); do echo 60:c; done           # Vulkan-Compute statt 3D-Ausreißer während KI-Haltezeit
  for i in $(seq 1 50); do echo 2:-; done           # Leerlauf
)
date() { echo $T; }
sleep() { T=$((T+2)); STEP=$((STEP+1)); [ $STEP -lt ${#SCRIPT[@]} ] || exit 0; }
wait_card() { echo /tmp/gm-sim-dev; }
find_hwmon() { echo /tmp/gm-sim-dev; }
readlink() { echo /x/0000:28:00.0; }
cat() { if [ "$1" = /tmp/gm-sim-dev/gpu_busy_percent ]; then echo "${SCRIPT[$STEP]%%:*}"; else command cat "$@"; fi; }
engine_times() { local i G=0 C=0; for ((i=0;i<=STEP;i++)); do case ${SCRIPT[$i]##*:} in g) G=$((G+1900000000));; c) C=$((C+1900000000));; esac; done; echo "1 4242 $G $C"; }
comm_of() { case ${SCRIPT[$STEP]##*:} in g) echo spiel.exe;; c) echo llama-vulkan;; *) echo kwin;; esac; }
kfd_process() { [ "${SCRIPT[$STEP]##*:}" = k ] && echo ollama; }
lock_try() { return 0; }
flock() { :; }
card_matches() { return 0; }
LAST=""
set_card() { echo "t=$((T-1000))s Takt $STEP Last ${SCRIPT[$STEP]}  →  $3"; }
logger() { :; }
write_auto() { if [ "$1" != "${LAST%% *}" ] || [ $((STEP % 10)) = 0 ]; then echo "t=$((T-1000))s Last ${SCRIPT[$STEP]%%:*}%  →  $1 ($2)"; LAST="$1 $2"; fi; }
automatik_dienst
