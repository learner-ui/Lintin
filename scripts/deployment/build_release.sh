#!/usr/bin/env bash
# Build a new release directory as the deployment user. Never builds in place:
#   bash build_release.sh <source.tar.gz> <expected_sha256> <new_release_path>
set -euo pipefail
archive=$1; expected=$2; release=$3
[ ! -e "$release" ]
printf '%s  %s\n' "$expected" "$archive" | sha256sum --check
mkdir -m 2750 "$release"
tar -xzf "$archive" -C "$release"
cd "$release"
python3 - <<'PY'
import hashlib, json
from pathlib import Path
manifest = json.loads(Path("deployment-manifest.json").read_text())
for item in manifest["files"]:
    assert hashlib.sha256(Path(item["path"]).read_bytes()).hexdigest() == item["sha256"], item["path"]
print("Source files verified:", len(manifest["files"]))
PY
uv sync --frozen --no-dev
test -x .venv/bin/pnlab && test -f scripts/import_local_episode.py
cd web
npm ci --no-audit --no-fund --prefer-offline --loglevel=error
PNLAB_API_ORIGIN=http://127.0.0.1:8877 NEXT_PUBLIC_PNLAB_BETA_READ_ONLY=0 NEXT_PUBLIC_PNLAB_HOSTED=1 \
  NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=1536 npm run build >/tmp/lintin-build.log 2>&1 \
  || { tail -40 /tmp/lintin-build.log; exit 1; }
echo "BUILD_ID $(cat .next/BUILD_ID)"
cd ..
sudo chgrp -R lintin "$release"
sudo chmod -R g+rX "$release"
sudo chown -R lintin:lintin web/.next/cache
.venv/bin/python - <<'PY'
from tempfile import TemporaryDirectory
from fastapi.testclient import TestClient
from podcast_news_lab.api.server import create_server_app
with TemporaryDirectory() as root, TestClient(
    create_server_app({"PNLAB_DATA_ROOT": root, "PNLAB_COOKIE_SECURE": "0"})
) as client:
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/episodes").status_code == 401
    assert client.get("/api/auth/me").json()["mode"] == "hosted"
print("Isolated hosted smoke test passed")
PY
