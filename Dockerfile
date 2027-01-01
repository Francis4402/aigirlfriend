FROM node:24-bookworm-slim AS node
FROM php:8.4-cli-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && apt-get update && apt-get install -y --no-install-recommends git unzip libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV APP_ENV=production APP_DEBUG=false LOG_CHANNEL=stderr SESSION_DRIVER=cookie \
    SESSION_SECURE_COOKIE=true CACHE_STORE=file QUEUE_CONNECTION=sync
COPY . .
RUN composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader \
    && npm ci --include=dev --no-audit --no-fund \
    && npm run build \
    && gzip -nk public/build/assets/*.wasm public/build/assets/*.js \
    && npm prune --omit=dev --no-audit --no-fund \
    && chown -R www-data:www-data storage bootstrap/cache
USER www-data
CMD ["node", "assistant/render.mjs"]
