<?php

namespace App\Permissions\Infrastructure;

interface PermissionQueryServiceInterface
{
    /**
     * Есть ли у пользователя разрешение на локацию.
     */
    public function hasAccess(string $userId, string $locationId): bool;
}
