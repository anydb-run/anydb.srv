#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
exec docker compose -p "${COMPOSE_PROJECT_NAME:-anydb-srv}" -f compose.yaml down "$@"
