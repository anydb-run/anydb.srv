#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "Missing docker/.env (expected symlink to ../conf/docker/env)" >&2
  exit 1
fi

set -a
. ./.env
set +a

docker compose -p "${COMPOSE_PROJECT_NAME:-anydb-srv}" -f compose.yaml up -d --wait
node ./init.js
