#!/bin/bash
set -euo pipefail
mobile_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$mobile_root"
pilot_device="${LINTIN_SIMULATOR_UDID:?Set the dedicated test simulator UDID}"
# Keep the test on its dedicated simulator and preserve the installed app's sandbox.
xcrun simctl get_app_container "$pilot_device" app.wind4557.anteater5891 app >/dev/null
export LINTIN_PILOT_UI_SOURCES="$mobile_root/tests/ios/PilotUITests.swift"
export LINTIN_PILOT_PUBLIC_RSS=0
export LINTIN_PILOT_WEB_RELOAD=0
export LINTIN_PILOT_FEED_URL="${LINTIN_PILOT_FEED_URL:-}"
if [[ "${1:-}" == "--web-reload" ]]; then
  export LINTIN_PILOT_WEB_RELOAD=1
  export LINTIN_PILOT_PUBLIC_RSS=1
  shift
fi
if [[ "${1:-}" == "--public-rss" ]]; then
  export LINTIN_PILOT_PUBLIC_RSS=1
  shift
fi
pilot_stamp="$(date +%Y%m%dT%H%M%S)"
mkdir -p build/pilot-ui
xcodegen --spec tests/ios/project.yml --project-root build/pilot-ui --project build/pilot-ui
xcodebuild -project build/pilot-ui/LintinPilotUI.xcodeproj -scheme PilotUITests \
  -destination "platform=iOS Simulator,id=$pilot_device" -parallel-testing-enabled NO \
  -test-timeouts-enabled YES -default-test-execution-time-allowance 240 -maximum-test-execution-time-allowance 300 \
  -derivedDataPath build/pilot-ui-derived -resultBundlePath "build/pilot-ui-$pilot_stamp.xcresult" \
  test CODE_SIGNING_ALLOWED=NO "$@"
