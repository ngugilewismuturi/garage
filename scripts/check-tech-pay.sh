#!/usr/bin/env bash
# Phase 10 checks for technician pay. Runs on its own empty test copy (.testdata2, port 8799),
# so it can run beside the test copy on port 8788. Never touches port 8787 (the shop).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
"$FREEBUFF_BUN" scripts/test-tech-pay.js
exit $?
