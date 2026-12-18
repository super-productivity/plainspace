#!/bin/sh
set -e

cd /app

# Docker-secrets style: the database password stays out of DATABASE_URL and the
# container config. postgres.js reads PGPASSWORD when the URL has none.
if [ -n "${PGPASSWORD_FILE:-}" ]; then
  PGPASSWORD="$(cat "$PGPASSWORD_FILE")"
  export PGPASSWORD
fi

echo "==> Checking keys"
( cd packages/server && /app/node_modules/.bin/tsx src/scripts/ensure-keys.ts )

# Keys not set in the environment come from the keys directory, into this
# process's environment only (never the container config).
keys_dir="${PLAINSPACE_KEYS_DIR:-/keys}"
load_key() {
  eval "current=\${$1:-}"
  if [ -z "$current" ] && [ -s "$keys_dir/$2" ]; then
    export "$1=$(cat "$keys_dir/$2")"
  fi
}
load_key PLAINSPACE_EMAIL_ENC_KEY email-enc-key
load_key PLAINSPACE_EMAIL_INDEX_KEY email-index-key
load_key VAPID_PUBLIC_KEY vapid-public-key
load_key VAPID_PRIVATE_KEY vapid-private-key

echo "==> Running database migrations"
# migrate.ts references ./drizzle relative to cwd, so run from packages/server.
( cd packages/server && /app/node_modules/.bin/tsx src/db/migrate.ts )

echo "==> Starting server on :${PORT:-3000}"
exec /app/node_modules/.bin/tsx packages/server/src/index.ts
