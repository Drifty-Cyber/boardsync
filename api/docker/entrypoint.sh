#!/bin/sh
# Starts one role of the Boardsync API image.
set -eu

role="${1:-web}"

cache() {
  # Configuration comes from the container environment, so cache it at start.
  php artisan config:cache
  php artisan route:cache
  php artisan event:cache
}

case "$role" in
  web)
    cache
    exec frankenphp php-server --root /app/public --listen :8000
    ;;
  scheduler)
    cache
    exec php artisan schedule:work
    ;;
  migrate)
    cache
    exec php artisan migrate --force --no-interaction
    ;;
  *)
    exec "$@"
    ;;
esac
