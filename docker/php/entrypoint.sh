#!/bin/sh
set -e

cd /app

# В dev-режиме /app перекрыт bind-mount'ом, а vendor/var — именованными
# volume'ами. Если vendor пуст (volume создан впервые), ставим зависимости.
if [ ! -f vendor/autoload_runtime.php ]; then
    composer install --no-interaction --prefer-dist
fi

exec "$@"
