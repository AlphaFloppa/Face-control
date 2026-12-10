<?php

namespace App\Rooms\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoRoomQueryService implements RoomQueryServiceInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function findByName(string $name): ?array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT id, name FROM location WHERE name = :name ORDER BY id LIMIT 1'
        );
        $stmt->execute(['name' => $name]);
        $room = $stmt->fetch(\PDO::FETCH_ASSOC);

        if ($room === false) {
            return null;
        }

        return [
            'id' => (string) $room['id'],
            'name' => (string) $room['name'],
        ];
    }
}
