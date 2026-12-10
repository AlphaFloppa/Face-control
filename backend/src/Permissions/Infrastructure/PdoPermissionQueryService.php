<?php

namespace App\Permissions\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoPermissionQueryService implements PermissionQueryServiceInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function hasAccess(string $userId, string $locationId): bool
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT 1 FROM permission WHERE userid = :userid AND locationid = :locationid'
        );
        $stmt->execute(['userid' => $userId, 'locationid' => $locationId]);

        return $stmt->fetch() !== false;
    }
}
