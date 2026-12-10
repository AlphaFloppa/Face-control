<?php

namespace App\Rooms\Infrastructure;

interface RoomRepositoryInterface
{
    /**
     * Создать локацию. Разрешения на неё никому не выдаются.
     *
     * @return array{id: string, name: string}
     */
    public function create(string $name): array;

    /**
     * Переименовать локацию.
     *
     * @return array{id: string, name: string}|null null, если локации нет
     */
    public function rename(string $id, string $name): ?array;

    /**
     * Удалить локацию (права на неё удаляются каскадно).
     *
     * @return bool false, если локации не было
     */
    public function delete(string $id): bool;
}
