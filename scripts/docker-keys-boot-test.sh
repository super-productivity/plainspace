#!/usr/bin/env bash
# Boot test for the image's first-boot key generation (docker/entrypoint.sh,
# packages/server/src/lib/instance-keys.ts): boot with no keys in the
# environment, check they are generated into the keys volume and survive a new
# container, then check a lost keys volume with an initialized database refuses
# to boot. Run by CI's docker-smoke job after the env-keys boot.
#
#   scripts/docker-keys-boot-test.sh plainspace-app:ci
#
# Needs the CI Postgres on 127.0.0.1:5434 (user/password spaces).
set -euo pipefail

image="${1:?usage: docker-keys-boot-test.sh <image>}"
db_name=keys_boot
volume="plainspace-keys-boot-$$"
work_dir="$(mktemp -d)"
port=3001

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs keys-app >&2 2>&1 || true; fi
  docker rm -f keys-app >/dev/null 2>&1 || true
  docker volume rm -f "$volume" >/dev/null 2>&1 || true
  rm -rf "$work_dir"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

docker run --rm --network host -e PGPASSWORD=spaces postgres:16-alpine \
  psql -h 127.0.0.1 -p 5434 -U spaces -d postgres -qc "CREATE DATABASE $db_name" >/dev/null
# Also covers PGPASSWORD_FILE: the URL carries no password. World-readable is
# fine for this throwaway CI value; the container runs as uid 10001.
printf spaces >"$work_dir/db-password"
chmod 0644 "$work_dir/db-password"

start() {
  docker rm -f keys-app >/dev/null 2>&1 || true
  docker run -d --name keys-app --network host \
    -e PORT="$port" \
    -e DATABASE_URL="postgres://spaces@127.0.0.1:5434/$db_name" \
    -e PGPASSWORD_FILE=/run/db-password \
    -v "$work_dir/db-password:/run/db-password:ro" \
    -v "$volume:/keys" \
    -e APP_URL="http://127.0.0.1:$port" \
    -e SMTP_HOST=smtp.invalid \
    -e VAPID_SUBJECT=mailto:ci@plainspace.org \
    "$image" >/dev/null
}

wait_health() {
  curl -fsS --retry 30 --retry-delay 2 --retry-all-errors --retry-connrefused \
    "http://127.0.0.1:$port/health" >/dev/null || fail "no /health on :$port"
}

# Hash only: the keys themselves are never printed.
fingerprint() {
  docker exec keys-app sh -c 'cat /keys/email-enc-key /keys/email-index-key /keys/vapid-public-key /keys/vapid-private-key | sha256sum' |
    cut -d' ' -f1
}

echo "==> First boot without keys"
start
wait_health
first="$(fingerprint)"
# Read into a variable: with pipefail, `docker logs | grep -q` can fail on
# SIGPIPE when grep exits at an early match.
logs="$(docker logs keys-app 2>&1)"
grep -q 'Back up this directory now' <<<"$logs" || fail "no key generation notice"
config_env="$(docker inspect -f '{{json .Config.Env}}' keys-app)"
if grep -qE 'EMAIL_ENC_KEY=|VAPID_PRIVATE_KEY=|PGPASSWORD=' <<<"$config_env"; then
  fail "a secret is in the container config"
fi

echo "==> New container, same keys volume"
start
wait_health
[ "$(fingerprint)" = "$first" ] || fail "keys changed across containers"

echo "==> Lost keys volume with an initialized database"
docker rm -f keys-app >/dev/null
docker volume rm "$volume" >/dev/null
start
status="$(docker wait keys-app)"
[ "$status" != 0 ] || fail "booted although its keys were lost"
logs="$(docker logs keys-app 2>&1)"
grep -q 'Restore the keys from your backup' <<<"$logs" || fail "did not explain the lost keys"
docker volume inspect "$volume" >/dev/null 2>&1 && [ -z "$(docker run --rm -v "$volume:/k" --entrypoint ls "$image" -A /k)" ] ||
  fail "wrote new keys although the database has data"

echo "PASS: keys boot test"
