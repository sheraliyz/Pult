#!/usr/bin/env bash
# Captures the real app for the promo video: every state the video shows, at 3x,
# against a fresh mock server, with element positions (*.json) next to each PNG.
#   dev/promo/capture.sh <out-dir> [light|dark]
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=$(realpath -m "${1:?out dir}")
THEME=${2:-light}
WORK=$(mktemp -d)
trap 'kill $MOCK 2>/dev/null || true; rm -rf "$WORK"' EXIT

mkdir -p "$OUT" "$WORK/mock"
ssh-keygen -q -t ed25519 -N '' -C promo -f "$WORK/id_demo"
MOCK_ROOT="$WORK/mock" MOCK_KEYS=1 MOCK_HTTP_PORT=18080 node dev/mock-server.js >"$WORK/mock.log" 2>&1 &
MOCK=$!
for _ in $(seq 40); do ss -ltn | grep -q '127.0.0.1:2222 ' && break; sleep 0.25; done

SHOT_THEME=$THEME SHOT_SCALE=3 SHOT_SIZE=1280x800 SHOT_KEY="$WORK/id_demo" MOCK_ROOT="$WORK/mock" \
  xvfb-run -a -s "-screen 0 4000x2600x24" node_modules/.bin/electron dev/shot.js promo "$WORK/shots" --no-sandbox 2>&1 \
  | grep -E '^(shot|step failed|NOTIFY)' | sed "s#$WORK/shots/##"

for f in "$WORK"/shots/p-*; do mv "$f" "$OUT/$(basename "$f" | sed "s/-light\././")"; done
echo "saved to $OUT"
