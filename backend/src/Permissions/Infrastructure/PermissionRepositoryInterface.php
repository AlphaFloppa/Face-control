<?php

namespace App\Permissions\Infrastructure;

interface PermissionRepositoryInterface
{
    /**
     * @return list<array{id: string, name: string}>
     */
    public function listLocations(): array;

    /**
     * Все выданные разрешения с названиями локаций.
     *
     * @return list<array{userid: string, locationid: string, location: string}>
     */
    public function listAll(): array;

    /**
     * @return list<string>
     */
    public function getUserLocationIds(string $userId): array;

    /**
     * Заменить набор разрешений пользователя (полная синхронизация).
     *
     * @param list<string> $locationIds
     */
    public function replaceUserPermissions(string $userId, array $locationIds): void;
}
