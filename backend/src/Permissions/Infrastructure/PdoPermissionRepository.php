<?php

namespace App\Permissions\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoPermissionRepository implements PermissionRepositoryInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function listLocations(): array
    {
        $stmt = $this->connection->getPdo()->query(
            'SELECT id, name FROM location ORDER BY name NULLS LAST, name'
        );

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [
                'id' => (string) $row['id'],
                'name' => (string) $row['name'],
            ];
        }

        return $rows;
    }

    public function listAll(): array
    {
        $stmt = $this->connection->getPdo()->query(
            'SELECT p.userid, p.locationid, l.name AS location
             FROM permission p
             JOIN location l ON l.id = p.locationid
             ORDER BY l.name NULLS LAST, l.name'
        );

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [
                'userid' => (string) $row['userid'],
                'locationid' => (string) $row['locationid'],
                'location' => (string) $row['location'],
            ];
        }

        return $rows;
    }

    public function getUserLocationIds(string $userId): array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT locationid FROM permission WHERE userid = :userid'
        );
        $stmt->execute(['userid' => $userId]);

        return array_map('strval', $stmt->fetchAll(\PDO::FETCH_COLUMN));
    }

    public function replaceUserPermissions(string $userId, array $locationIds): void
    {
        $pdo = $this->connection->getPdo();
        $pdo->beginTransaction();

        try {
            $delete = $pdo->prepare('DELETE FROM permission WHERE userid = :userid');
            $delete->execute(['userid' => $userId]);

            $insert = $pdo->prepare(
                'INSERT INTO permission (userid, locationid) VALUES (:userid, :locationid)'
            );
            foreach ($locationIds as $locationId) {
                $insert->execute(['userid' => $userId, 'locationid' => $locationId]);
            }

            $pdo->commit();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }
}
