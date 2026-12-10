-- Миграция: добавление столбца Confirmed в таблицу "user"
-- Значение по умолчанию FALSE для всех существующих и новых пользователей.

ALTER TABLE "user"
    ADD COLUMN IF NOT EXISTS Confirmed BOOLEAN NOT NULL DEFAULT FALSE;
