<?php

namespace App\Controller;

use App\Mercure\MercureJwtFactory;
use App\Mercure\MercurePublisherInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;

/**
 * Пинг IoT-устройств через Mercure.
 *
 * Схема:
 *  1. Устройство при старте подключается к Mercure Hub и слушает /devices/{id}/commands.
 *  2. Админ нажимает «Пинг» → сервер публикует {type: "ping", requestId} в этот топик.
 *  3. Устройство отвечает публикацией {type: "pong", requestId} в /devices/{id}/telemetry.
 *  4. Админка (EventSource) получает pong и показывает задержку.
 *
 * IP устройства нигде не хранится: соединение всегда инициирует само устройство.
 */
final class DeviceController extends AbstractController
{
    public function __construct(
        private readonly MercurePublisherInterface $publisher,
        private readonly MercureJwtFactory $jwtFactory,
        private readonly string $publicHubUrl,
    ) {
    }

    /**
     * Параметры подключения к Mercure для админки (URL хаба + subscriber-токен).
     */
    public function mercure(): JsonResponse
    {
        return new JsonResponse([
            'hub' => $this->publicHubUrl,
            'token' => $this->jwtFactory->subscriberToken(['/devices/*']),
        ]);
    }

    /**
     * Отправить ping конкретному устройству.
     */
    public function ping(string $id): JsonResponse
    {
        if (1 !== preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id)) {
            return new JsonResponse(
                ['error' => 'Некорректный идентификатор устройства'],
                JsonResponse::HTTP_BAD_REQUEST,
            );
        }

        $requestId = bin2hex(random_bytes(8));
        $topic = sprintf('/devices/%s/commands', $id);

        $this->publisher->publish($topic, [
            'type' => 'ping',
            'deviceId' => $id,
            'requestId' => $requestId,
            'sentAt' => (new \DateTimeImmutable())->format(\DateTimeInterface::ATOM),
        ]);

        return new JsonResponse([
            'ok' => true,
            'requestId' => $requestId,
            'topic' => $topic,
        ], JsonResponse::HTTP_ACCEPTED);
    }
}
