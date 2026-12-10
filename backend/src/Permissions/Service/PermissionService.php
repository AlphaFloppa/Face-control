<?php

namespace App\Permissions\Service;

use App\Permissions\Infrastructure\PermissionQueryServiceInterface;

final class PermissionService implements PermissionServiceInterface
{
    public function __construct(
        private readonly PermissionQueryServiceInterface $queryService,
    ) {
    }

    public function assertAccess(string $userId, string $roomId): void
    {
        if (!$this->queryService->hasAccess($userId, $roomId)) {
            throw new RoomAccessDeniedException($userId, $roomId);
        }
    }
}
