<?php

namespace App\User\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoUserQueryService implements UserQueryServiceInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function findById(string $id): ?array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT id, name, surname, Confirmed FROM "user" WHERE id = :id'
        );
        $stmt->execute(['id' => $id]);
        $row = $stmt->fetch();

        return $row === false ? null : $row;
    }

    public function findAll(): array
    {
        $stmt = $this->connection->getPdo()->query(
            'SELECT id, name, surname, Confirmed FROM "user" ORDER BY surname, name'
        );

        return $stmt->fetchAll();
    }

    public function findAllEmbeddings(): array
    {
        $stmt = $this->connection->getPdo()->query(
            'SELECT e.userid, e.emb::text AS emb
             FROM emb e
             INNER JOIN "user" u ON u.id = e.userid
             WHERE u.confirmed = TRUE'
        );

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            // pgvector text format: "[0.1,0.2,...]"
            $vector = trim((string) $row['emb'], '[]');
            $components = $vector === '' ? [] : \explode(',', $vector);
            $rows[] = [
                'userid' => (string) $row['userid'],
                'embedding' => array_map('floatval', $components),
            ];
        }

        return $rows;
    }
}
