<?php

namespace App\Admin\Infrastructure;

interface IdentifyLogRepositoryInterface
{
    public function save(string $id, ?string $userId, ?string $roomId, string $status, ?float $similarity): void;

    /** @return list<array{id: string, userid: string|null, roomid: string|null, room: string|null, status: string, similarity: float|null, created_at: string}> */
    public function findRecent(int $limit = 50): array;
}
