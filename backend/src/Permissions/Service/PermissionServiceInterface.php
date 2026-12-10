<?php

namespace App\Permissions\Service;

interface PermissionServiceInterface
{
    /**
     * Проверить доступ пользователя к локации.
     *
     * @throws RoomAccessDeniedException когда разрешения нет
     */
    public function assertAccess(string $userId, string $roomId): void;
}
