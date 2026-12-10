<?php

namespace App\Permissions\Service;

final class RoomAccessDeniedException extends \RuntimeException
{
    public function __construct(
        public readonly string $userId,
        public readonly string $roomId,
        public readonly ?float $similarity = null,
    ) {
        parent::__construct(sprintf('User %s has no access to location %s.', $userId, $roomId));
    }
}
