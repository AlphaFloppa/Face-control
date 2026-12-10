<?php

namespace App\User\Infrastructure;

interface UserQueryServiceInterface
{
    /** @return array{id: string, name: string, surname: string, confirmed: bool}|null */
    public function findById(string $id): ?array;

    /** @return list<array{id: string, name: string, surname: string, confirmed: bool}> */
    public function findAll(): array;

    /**
     * All stored face embeddings: one row per user (averaged vector).
     *
     * @return list<array{userid: string, embedding: list<float>}>
     */
    public function findAllEmbeddings(): array;
}
