#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
bun i
if [[ ! -e .env.local ]]; then
  (
    umask 077
    set -C
    printf 'POSTGRES_PASSWORD=%s\nSRV_TOKEN=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" > .env.local
  )
fi
