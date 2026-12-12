<?php

namespace App\User\Infrastructure;

interface UserQueryServiceInterface
{
    /** @return array{id: string, name: string, surname: string, confirmed: bool}|null */
    public function findById(string $id): ?array;

    /** @return list<array{id: string, name: string, surname: string, confirmed: bool}> */
    public function findAll(): array;

    /**
     * Face embeddings of confirmed users only: one row per user (averaged vector).
     * Unconfirmed registrations must not be identified by the access point.
     *
     * @return list<array{userid: string, embedding: list<float>}>
     */
    public function findAllEmbeddings(): array;
}
