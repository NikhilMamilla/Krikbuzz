#!/usr/bin/env bash
# Runs the quality gate: typecheck, lint, the full test suite. Stops at the first failing command and exits non-zero.
# Output is never piped through another program, so a failure cannot be hidden by the pipe's exit status.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== typecheck"; npm run typecheck
echo "== lint";      npm run lint
echo "== test";      npm test
echo "== gate passed"
