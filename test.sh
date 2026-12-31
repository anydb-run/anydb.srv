#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

bun i --frozen-lockfile
bun test pkg/connect/test pkg/cookie/test pkg/cert/test pkg/cloud/sign/test pkg/x509/test pkg/acme/test pkg/dns/core/test pkg/dns/cloudflare/test pkg/dns/huawei/test pkg/dns/aliyun/test pkg/dns/tencent/test pkg/cdn/aliyun/test pkg/cdn/tencent/test pkg/cdn/cloudflare/test pkg/cert-flow/test pkg/trigger/test pkg/smtp/test pkg/watch/test pkg/serve/test pkg/kill/test pkg/build/test pkg/hook/test pkg/deploy/cloudflare/test pkg/deploy/anydb/test pkg/cli/test

PG_IMAGE="${PG_IMAGE:-anydb/pg:latest}"

CID="anydb-srv-test-$$-$(openssl rand -hex 4)"
PG_PASS="$(openssl rand -hex 16)"
PG_PORT="${TEST_PG_PORT:-$((49000 + RANDOM % 10000))}"
INIT_ARGS=()
if [[ -d ../docker/pg/initdb ]]; then
  INIT_ARGS=(-v "$(cd ../docker/pg/initdb && pwd):/docker-entrypoint-initdb.d:ro")
fi

trap 'docker rm -f "$CID" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$CID" \
  -e POSTGRES_USER=anydb \
  -e POSTGRES_PASSWORD="$PG_PASS" \
  -e POSTGRES_DB=anydb \
  -p "127.0.0.1:${PG_PORT}:5432" \
  "${INIT_ARGS[@]}" \
  "$PG_IMAGE" >/dev/null

for i in $(seq 1 60); do
  if docker exec "$CID" pg_isready -U anydb -d anydb >/dev/null 2>&1 &&
    docker exec "$CID" psql -U anydb -d anydb -tAc "SELECT 1::u64" >/dev/null 2>&1; then
    break
  fi
  if [[ "$i" -eq 60 ]]; then
    echo "PG container failed to become ready" >&2
    exit 1
  fi
  sleep 1
done

TEST_URL="postgresql://anydb:${PG_PASS}@127.0.0.1:${PG_PORT}/anydb"
(cd pkg/pg && ANYDB_PG_TEST_URL="$TEST_URL" bun test)
GEN_TEST_PG_URL="$TEST_URL" bun test --timeout 60000 pkg/gen/test
MOD_TEST_PG_URL="$TEST_URL" bun test --timeout 60000 mod/test
./sslops/sh/gen.js
SSLOPS_TEST_PG_URL="$TEST_URL" bun test --timeout 60000 sslops/test
