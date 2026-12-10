-- pgvector доступен в образе pgvector/pgvector, но расширение нужно включить
-- до создания таблицы emb с типом vector(512).
CREATE EXTENSION IF NOT EXISTS vector;
