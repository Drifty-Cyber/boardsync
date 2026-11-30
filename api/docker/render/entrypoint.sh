#!/bin/sh
# Starts the Boardsync API on Render: prepare, migrate, then run the web
# server and the scheduler under supervisord.
set -eu

# Render's generateValue gives a bare base64 256-bit key; Laravel wants the prefix.
case "${APP_KEY:-}" in
  "") echo "APP_KEY is not set" >&2; exit 1 ;;
  base64:*) ;;
  *) APP_KEY="base64:${APP_KEY}"; export APP_KEY ;;
esac

# Configuration comes from the environment, so cache it at start.
php artisan config:cache
php artisan route:cache
php artisan event:cache

# Boardsync lives in its own schema on a shared database. Create it if missing,
# then apply new migrations. Nothing is ever dropped here.
php artisan boardsync:ensure-schema
php artisan migrate --force --no-interaction

exec supervisord -c /etc/supervisord.render.conf
