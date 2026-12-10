<?php

namespace App\Controller;

use App\Rooms\Infrastructure\RoomQueryServiceInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Публичная проверка локации для IoT-эмулятора.
 *
 * GET /api/rooms?name=<location-name> — 200 {id, name}, 404 если локации нет,
 * 400 если имя не передано. Эмулятор при запуске получает здесь UUID локации,
 * чтобы пользователю не приходилось вводить длинную строку вручную.
 */
final class RoomApiController extends AbstractController
{
    public function __construct(
        private readonly RoomQueryServiceInterface $rooms,
    ) {
    }

    public function show(Request $request): JsonResponse
    {
        $name = trim((string) $request->query->get('name', ''));
        if ($name === '') {
            return $this->json(
                ['error' => 'Missing "name" query parameter.'],
                Response::HTTP_BAD_REQUEST
            );
        }

        $room = $this->rooms->findByName($name);
        if ($room === null) {
            return $this->json(['error' => 'Room not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json($room);
    }
}
