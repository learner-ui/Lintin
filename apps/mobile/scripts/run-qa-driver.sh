#!/bin/bash
# Exploratory simulator QA: run a JSON step list against the installed app (see tests/ios/QADriverUITests.swift).
# Usage: scripts/run-qa-driver.sh <simulator-udid> <steps.json> <output-dir> [--build]
set -euo pipefail
mobile_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$mobile_root"
device="$1"; steps="$2"; out="$3"
export LINTIN_QA_SOURCES="$mobile_root/tests/ios/QADriverUITests.swift"
mkdir -p build/qa-driver "$out"
if [[ "${4:-}" == "--build" || ! -d build/qa-driver-derived/Build/Products ]]; then
  xcodegen --spec tests/ios/qa-project.yml --project-root build/qa-driver --project build/qa-driver >/dev/null
  xcodebuild -project build/qa-driver/LintinQADriver.xcodeproj -scheme QADriverUITests \
    -destination "platform=iOS Simulator,id=$device" -derivedDataPath build/qa-driver-derived \
    build-for-testing CODE_SIGNING_ALLOWED=NO >/dev/null
fi
TEST_RUNNER_QA_STEPS="$steps" TEST_RUNNER_QA_OUT="$out" xcodebuild -project build/qa-driver/LintinQADriver.xcodeproj \
  -scheme QADriverUITests -destination "platform=iOS Simulator,id=$device" -derivedDataPath build/qa-driver-derived \
  -parallel-testing-enabled NO test-without-building CODE_SIGNING_ALLOWED=NO >"$out/xcodebuild.log" 2>&1 || true
cat "$out/log.txt" 2>/dev/null || tail -20 "$out/xcodebuild.log"
