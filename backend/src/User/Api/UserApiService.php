<?php

namespace App\User\Api;

use App\Common\Services\EmbProviderInterface;
use App\Dto\User\UserDto;
use App\Permissions\Service\PermissionServiceInterface;
use App\Permissions\Service\RoomAccessDeniedException;
use App\User\Service\UserServiceInterface;

final class UserApiService implements UserApiServiceInterface
{
    public function __construct(
        private readonly UserServiceInterface $service,
        private readonly EmbProviderInterface $embProvider,
        private readonly PermissionServiceInterface $permissionService,
    ) {
    }

    public function getUser(string $id): ?array
    {
        return $this->service->getUser($id);
    }

    public function getUsers(): array
    {
        return $this->service->getAllUsers();
    }

    public function createUser(string $id, string $name, string $surname): array
    {
        return $this->service->createUser($id, $name, $surname);
    }

    /**
     * Register a user from 3 face crops.
     *
     * ВРЕМЕННО (эксперимент): на Python отправляется только анфас — первый
     * кроп; полученный эмбеддинг пишется в БД как есть, без усреднения.
     * Возврат к усреднению: embProvider->getEmbeddings($imageBinaries) и
     * передача всех 3 эмбеддингов в createUserWithEmbeddings.
     *
     * @param list<string> $imageBinaries binary image data of the 3 crops
     * @throws \Symfony\Contracts\HttpClient\Exception\ExceptionInterface
     * @throws \InvalidArgumentException
     */
    public function registerWithCrops(string $name, string $surname, array $imageBinaries): array
    {
        if (\count($imageBinaries) !== 3) {
            throw new \InvalidArgumentException('Exactly 3 crops are required.');
        }

        $embeddings = [$this->embProvider->getEmbedding($imageBinaries[0])];

        $id = \Symfony\Component\Uid\Uuid::v4()->toRfc4122();

        return $this->service->createUserWithEmbeddings($id, $name, $surname, $embeddings);
    }

    /**
     * Identify a person from a single face crop (IoT camera flow).
     * One crop -> one embedding via the Python server -> cosine match in DB,
     * then check that the matched user may enter $roomId.
     *
     * @param string $imageBinary raw image bytes of the crop
     * @return array{userid: string, similarity: float}|null null when no face matched
     * @throws \App\Permissions\Service\RoomAccessDeniedException identified, but no access to room
     * @throws \Symfony\Contracts\HttpClient\Exception\ExceptionInterface
     * @throws \InvalidArgumentException
     */
    public function identifyCrop(string $imageBinary, string $roomId): ?array
    {
        $embedding = $this->embProvider->getEmbedding($imageBinary);

        $match = $this->service->identifyByEmbedding($embedding);
        if ($match === null) {
            return null;
        }

        try {
            $this->permissionService->assertAccess($match['userid'], $roomId);
        } catch (RoomAccessDeniedException $e) {
            // Передаём вычисленное сходство, чтобы отразить его в логе и ответе
            throw new RoomAccessDeniedException($e->userId, $e->roomId, $match['similarity']);
        }

        return $match;
    }

    public function updateUser(string $id, string $name, string $surname): ?array
    {
        return $this->service->updateUser($id, $name, $surname);
    }

    public function deleteUser(string $id): bool
    {
        return $this->service->deleteUser($id);
    }

    public function confirmUser(string $id): bool
    {
        return $this->service->confirmUser($id);
    }
}
