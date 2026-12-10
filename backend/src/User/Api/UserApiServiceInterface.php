<?php

namespace App\User\Api;

interface UserApiServiceInterface
{
    public function getUser(string $id): ?array;
    public function getUsers(): array;
    public function createUser(string $id, string $name, string $surname): array;
    public function registerWithCrops(string $name, string $surname, array $imageBinaries): array;
    public function identifyCrop(string $imageBinary, string $roomId): ?array;
    public function updateUser(string $id, string $name, string $surname): ?array;
    public function deleteUser(string $id): bool;

    /**
     * Подтвердить регистрацию пользователя (установить Confirmed = TRUE).
     *
     * @return bool true если пользователь найден и подтверждён, иначе false
     */
    public function confirmUser(string $id): bool;
}
