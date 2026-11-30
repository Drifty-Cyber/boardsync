# Boardsync API for a single Render web service (free tier, 512 MB).
#
# Render settings: Dockerfile path infra/render/api.Dockerfile, Docker build
# context ./api. One container runs the web server (FrankenPHP on $PORT) and
# the Laravel scheduler under supervisord. There are no queued jobs, so there
# is no queue worker. See docs/deploy-render-vercel.md.

# --- Composer dependencies (no dev packages) ---------------------------------
FROM composer:2 AS vendor
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-interaction --prefer-dist --no-scripts --no-autoloader \
      --ignore-platform-req=ext-*
COPY . .
RUN composer dump-autoload --no-dev --optimize --classmap-authoritative --no-scripts

# --- Runtime -----------------------------------------------------------------
FROM dunglas/frankenphp:1-php8.4-alpine

RUN install-php-extensions pdo_pgsql intl opcache \
 && apk add --no-cache supervisor \
 && addgroup -S boardsync && adduser -S -G boardsync -h /app boardsync

WORKDIR /app
COPY --from=vendor --chown=boardsync:boardsync /app /app
COPY docker/render/Caddyfile /etc/frankenphp/Caddyfile.render
COPY docker/render/supervisord.conf /etc/supervisord.render.conf
COPY --chmod=0755 docker/render/entrypoint.sh /usr/local/bin/boardsync-render

# Writable paths only; the code itself stays read-only to the app user.
RUN rm -rf .env storage/logs/* bootstrap/cache/*.php tests \
 && chown -R boardsync:boardsync storage bootstrap/cache \
 && mkdir -p /data/caddy /config/caddy && chown -R boardsync:boardsync /data /config

ENV APP_ENV=production \
    APP_DEBUG=false \
    LOG_CHANNEL=stderr \
    MAIL_MAILER=log \
    CACHE_STORE=database \
    SESSION_DRIVER=array \
    QUEUE_CONNECTION=sync \
    PORT=8000 \
    XDG_DATA_HOME=/data \
    XDG_CONFIG_HOME=/config

USER boardsync
EXPOSE 8000

CMD ["boardsync-render"]
