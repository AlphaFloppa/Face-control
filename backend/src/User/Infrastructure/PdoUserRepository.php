<?php

namespace App\User\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoUserRepository implements UserRepositoryInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function save(string $id, string $name, string $surname): void
    {
        $stmt = $this->connection->getPdo()->prepare(
            'INSERT INTO "user" (id, name, surname) VALUES (:id, :name, :surname)'
        );
        $stmt->execute(['id' => $id, 'name' => $name, 'surname' => $surname]);
    }

    public function update(string $id, string $name, string $surname): void
    {
        $stmt = $this->connection->getPdo()->prepare(
            'UPDATE "user" SET name = :name, surname = :surname WHERE id = :id'
        );
        $stmt->execute(['id' => $id, 'name' => $name, 'surname' => $surname]);
    }

    public function delete(string $id): void
    {
        $stmt = $this->connection->getPdo()->prepare('DELETE FROM "user" WHERE id = :id');
        $stmt->execute(['id' => $id]);
    }

    public function confirm(string $id): bool
    {
        $stmt = $this->connection->getPdo()->prepare(
            'UPDATE "user" SET Confirmed = TRUE WHERE id = :id'
        );
        $stmt->execute(['id' => $id]);

        return $stmt->rowCount() > 0;
    }

    /**
     * @param list<float> $embedding 512-dimensional float vector
     */
    public function saveEmbedding(string $userId, array $embedding): void
    {
        // PostgreSQL vector literal: '[0.1,0.2,...]'
        $vectorLiteral = '[' . implode(',', array_map('strval', $embedding)) . ']';

        $stmt = $this->connection->getPdo()->prepare(
            'INSERT INTO emb (userid, emb) VALUES (:userid, :emb::vector)'
        );
        $stmt->execute(['userid' => $userId, 'emb' => $vectorLiteral]);
    }
}
