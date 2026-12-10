<?php

namespace App\Rooms\Infrastructure;

use App\Common\DatabaseConnectionInterface;
use Symfony\Component\Uid\Uuid;

final class PdoRoomRepository implements RoomRepositoryInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function create(string $name): array
    {
        $id = Uuid::v4()->toRfc4122();

        $stmt = $this->connection->getPdo()->prepare(
            'INSERT INTO location (id, name) VALUES (:id, :name)'
        );
        $stmt->execute(['id' => $id, 'name' => $name]);

        return ['id' => $id, 'name' => $name];
    }

    public function rename(string $id, string $name): ?array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'UPDATE location SET name = :name WHERE id = :id RETURNING id, name'
        );
        $stmt->execute(['id' => $id, 'name' => $name]);
        $room = $stmt->fetch(\PDO::FETCH_ASSOC);

        if ($room === false) {
            return null;
        }

        return [
            'id' => (string) $room['id'],
            'name' => (string) $room['name'],
        ];
    }

    public function delete(string $id): bool
    {
        $stmt = $this->connection->getPdo()->prepare(
            'DELETE FROM location WHERE id = :id'
        );
        $stmt->execute(['id' => $id]);

        return $stmt->rowCount() > 0;
    }
}
