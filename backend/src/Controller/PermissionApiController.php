<?php

namespace App\Controller;

use App\Permissions\Infrastructure\PermissionRepositoryInterface;
use App\User\Api\UserApiServiceInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Uid\Uuid;

/**
 * Управление разрешениями студентов на локации.
 *
 * GET  /api/locations                         — список локаций;
 * GET  /api/permissions                       — все выданные разрешения;
 * GET  /api/users/{id}/permissions            — разрешения пользователя;
 * PUT  /api/users/{id}/permissions            — заменить набор разрешений.
 */
final class PermissionApiController extends AbstractController
{
    public function __construct(
        private readonly PermissionRepositoryInterface $repository,
        private readonly UserApiServiceInterface $userApiService,
    ) {
    }

    public function locations(): JsonResponse
    {
        return $this->json($this->repository->listLocations());
    }

    public function index(): JsonResponse
    {
        return $this->json($this->repository->listAll());
    }

    public function show(string $id): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        if ($this->userApiService->getUser($id) === null) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json([
            'userid' => $id,
            'locations' => $this->repository->getUserLocationIds($id),
        ]);
    }

    public function update(string $id, Request $request): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        if ($this->userApiService->getUser($id) === null) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        $data = json_decode($request->getContent(), true);
        if (!\is_array($data) || !isset($data['locations']) || !\is_array($data['locations'])) {
            return $this->json(
                ['error' => 'Field "locations" must be an array of location UUIDs.'],
                Response::HTTP_UNPROCESSABLE_ENTITY
            );
        }

        $known = [];
        foreach ($this->repository->listLocations() as $location) {
            $known[$location['id']] = true;
        }

        $locationIds = [];
        foreach ($data['locations'] as $locationId) {
            if (!\is_string($locationId) || !Uuid::isValid($locationId) || !isset($known[$locationId])) {
                return $this->json(
                    ['error' => 'Unknown or invalid location id: ' . (\is_scalar($locationId) ? (string) $locationId : '')],
                    Response::HTTP_UNPROCESSABLE_ENTITY
                );
            }
            $locationIds[$locationId] = true;
        }

        $this->repository->replaceUserPermissions($id, array_keys($locationIds));

        return $this->json([
            'userid' => $id,
            'locations' => $this->repository->getUserLocationIds($id),
        ]);
    }
}
