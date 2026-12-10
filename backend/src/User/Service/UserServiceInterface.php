<?php

namespace App\User\Service;

interface UserServiceInterface
{
    public function getUser(string $id): ?array;
    public function getAllUsers(): array;
    public function createUser(string $id, string $name, string $surname): array;
    public function createUserWithEmbeddings(string $id, string $name, string $surname, array $embeddings): array;
    public function updateUser(string $id, string $name, string $surname): ?array;
    public function deleteUser(string $id): bool;

    /**
     * Подтвердить регистрацию пользователя (установить Confirmed = TRUE).
     *
     * @return bool true если пользователь найден и подтверждён, иначе false
     */
    public function confirmUser(string $id): bool;

    /**
     * Nearest-neighbour match of a face embedding against stored embeddings.
     *
     * @param list<float> $embedding
     * @return array{userid: string, similarity: float}|null null when nothing
     *                                                      is within tolerance
     */
    public function identifyByEmbedding(array $embedding): ?array;
}
