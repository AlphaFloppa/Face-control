<?php

namespace App\Controller;

use App\Rooms\Infrastructure\RoomRepositoryInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Uid\Uuid;

/**
 * Управление локациями (только ROLE_ADMIN, см. access_control).
 *
 * POST   /api/locations        — создать локацию {name} → 201 {id, name}
 * PATCH  /api/locations/{id}   — переименовать {name} → 200 {id, name}
 * DELETE /api/locations/{id}   — удалить → 204
 *
 * Создание локации не выдаёт никому разрешений — это ожидаемо.
 */
final class LocationApiController extends AbstractController
{
    private const NAME_MAX_LENGTH = 200;

    public function __construct(
        private readonly RoomRepositoryInterface $rooms,
    ) {
    }

    public function create(Request $request): JsonResponse
    {
        $name = $this->readName($request);
        if ($name === null) {
            return $this->invalidName();
        }

        return $this->json($this->rooms->create($name), Response::HTTP_CREATED);
    }

    public function update(string $id, Request $request): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        $name = $this->readName($request);
        if ($name === null) {
            return $this->invalidName();
        }

        $room = $this->rooms->rename($id, $name);
        if ($room === null) {
            return $this->json(['error' => 'Room not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json($room);
    }

    public function delete(string $id): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        if (!$this->rooms->delete($id)) {
            return $this->json(['error' => 'Room not found.'], Response::HTTP_NOT_FOUND);
        }

        return new JsonResponse(null, Response::HTTP_NO_CONTENT);
    }

    private function readName(Request $request): ?string
    {
        $data = json_decode($request->getContent(), true);
        if (!\is_array($data) || !isset($data['name']) || !\is_string($data['name'])) {
            return null;
        }

        $name = trim($data['name']);
        if ($name === '' || mb_strlen($name) > self::NAME_MAX_LENGTH) {
            return null;
        }

        return $name;
    }

    private function invalidName(): JsonResponse
    {
        return $this->json(
            ['error' => sprintf('Field "name" must be a non-empty string up to %d characters.', self::NAME_MAX_LENGTH)],
            Response::HTTP_UNPROCESSABLE_ENTITY,
        );
    }
}
