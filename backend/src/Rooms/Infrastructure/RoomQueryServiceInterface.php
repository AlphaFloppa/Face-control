<?php

namespace App\Rooms\Infrastructure;

interface RoomQueryServiceInterface
{
    /**
     * Найти локацию по имени.
     *
     * @return array{id: string, name: string}|null null, если локации нет
     */
    public function findByName(string $name): ?array;
}
