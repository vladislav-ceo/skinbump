#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root="$PWD/.runtime/postgres"
socket="$root/socket"
data="$root/data"

if ! command -v pg_ctl >/dev/null 2>&1 && [ -x /opt/homebrew/opt/postgresql@15/bin/pg_ctl ]; then
  PATH="/opt/homebrew/opt/postgresql@15/bin:$PATH"
fi
command -v pg_ctl >/dev/null 2>&1 || { echo 'Install PostgreSQL 15+ or configure DATABASE_URL.' >&2; exit 1; }

case "${1:-up}" in
  up)
    umask 077
    mkdir -p "$socket"
    if [ ! -f "$data/PG_VERSION" ]; then
      initdb -D "$data" -U upgrader --auth-local=trust --auth-host=scram-sha-256 --encoding=UTF8 --locale=C
    fi
    if ! pg_ctl -D "$data" status >/dev/null 2>&1; then
      pg_ctl -D "$data" -l "$root/server.log" -o "-c listen_addresses='' -k '$socket' -p 55432" -w start
    fi
    if [ "$(psql -h "$socket" -p 55432 -U upgrader -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = 'upgrader'")" != 1 ]; then
      createdb -h "$socket" -p 55432 -U upgrader upgrader
    fi
    ;;
  down) pg_ctl -D "$data" -m fast -w stop ;;
  status) pg_ctl -D "$data" status ;;
  *) echo 'Usage: npm run db:local -- up|down|status' >&2; exit 2 ;;
esac
