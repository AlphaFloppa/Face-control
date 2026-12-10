<?php

namespace App\User\Infrastructure;

interface UserRepositoryInterface
{
    public function save(string $id, string $name, string $surname): void;

    public function update(string $id, string $name, string $surname): void;

    public function delete(string $id): void;

    /**
     * Подтвердить регистрацию пользователя (установить Confirmed = TRUE).
     *
     * @return bool true если пользователь найден и подтверждён, иначе false
     */
    public function confirm(string $id): bool;

    /**
     * Save one embedding vector for a user.
     *
     * @param list<float> $embedding 512-dimensional float vector
     */
    public function saveEmbedding(string $userId, array $embedding): void;
}
