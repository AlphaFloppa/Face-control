<?php

namespace App\Dto\User;

final class UserDto
{
    public function __construct(
        public readonly string $id,
        public readonly string $name,
        public readonly string $surname,
        /**
         * @param list<list<float>> $embeddings list of 512-float embeddings from ArcFace
         */
        public readonly array $embeddings = [],
    ) {
    }
}
