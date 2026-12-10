FROM php:8.4-cli

# pdo_pgsql — единственное расширение, нужное приложению.
# unzip/git нужны Composer'у, curl/ca-certificates — установщику Symfony CLI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libpq-dev \
        unzip \
        git \
        curl \
        ca-certificates \
    && docker-php-ext-install pdo_pgsql \
    && rm -rf /var/lib/apt/lists/*

# Symfony CLI — dev-сервер вместо голого php -S.
RUN curl -fsSL https://get.symfony.com/cli/installer \
    | bash -s -- --install-dir=/usr/local/bin \
    && symfony version

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /app

# Сначала зависимости — слой кэшируется, пока не меняются composer.json/lock.
COPY backend/composer.json backend/composer.lock ./
RUN composer install \
        --no-interaction \
        --no-scripts \
        --prefer-dist \
        --optimize-autoloader

# Код приложения. В dev-режиме всё равно перекрывается bind-mount'ом.
COPY backend/ ./

COPY docker/php/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 8000

ENTRYPOINT ["entrypoint.sh"]
CMD ["symfony", "serve", "--no-tls", "--allow-http", "--allow-all-ip", "--port=8000"]
