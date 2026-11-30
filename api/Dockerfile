# Boardsync API image. One image, three roles (web, scheduler, migrate), chosen by the
# container command. See infra/docker-compose.yml.

# --- Composer dependencies (no dev packages) ---------------------------------
FROM composer:2 AS vendor
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-interaction --prefer-dist --no-scripts --no-autoloader \
      --ignore-platform-req=ext-*
COPY . .
RUN composer dump-autoload --no-dev --optimize --classmap-authoritative --no-scripts

# --- Runtime -----------------------------------------------------------------
# FrankenPHP serves Laravel with many PHP threads in one process.
FROM dunglas/frankenphp:1-php8.4-alpine

RUN install-php-extensions pdo_pgsql intl opcache \
 && addgroup -S boardsync && adduser -S -G boardsync -h /app boardsync

WORKDIR /app
COPY --from=vendor --chown=boardsync:boardsync /app /app
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/boardsync-entrypoint

# Writable paths only; the code itself stays read-only to the app user.
RUN rm -rf .env storage/logs/* bootstrap/cache/*.php tests \
 && chown -R boardsync:boardsync storage bootstrap/cache

ENV APP_ENV=production \
    APP_DEBUG=false \
    LOG_CHANNEL=stderr \
    SERVER_NAME=:8000

USER boardsync
EXPOSE 8000

ENTRYPOINT ["boardsync-entrypoint"]
CMD ["web"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/up >/dev/null 2>&1 || exit 1
