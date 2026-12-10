<?php

namespace App\Mercure;

/**
 * Генерация JWT для Mercure Hub (HS256, классический протокол).
 *
 * Токены нужны двум сторонам:
 *  - серверу — чтобы публиковать обновления (publisher);
 *  - браузеру админки — чтобы подписаться на топики через EventSource (subscriber).
 */
final class MercureJwtFactory
{
    public function __construct(
        private readonly string $secret,
    ) {
    }

    /**
     * Токен на публикацию в указанные топики.
     *
     * @param list<string> $topics
     */
    public function publisherToken(array $topics = ['*']): string
    {
        return $this->create(['publish' => $topics]);
    }

    /**
     * Токен на подписку на указанные топики.
     *
     * @param list<string> $topics
     */
    public function subscriberToken(array $topics = ['*']): string
    {
        return $this->create(['subscribe' => $topics]);
    }

    /**
     * @param array<string, mixed> $mercure
     */
    private function create(array $mercure, int $ttl = 3600): string
    {
        $header = $this->base64UrlEncode(json_encode(
            ['alg' => 'HS256', 'typ' => 'JWT'],
            JSON_THROW_ON_ERROR,
        ));

        $payload = $this->base64UrlEncode(json_encode(
            ['mercure' => $mercure, 'exp' => time() + $ttl],
            JSON_THROW_ON_ERROR,
        ));

        $signature = $this->base64UrlEncode(
            hash_hmac('sha256', $header . '.' . $payload, $this->secret, true),
        );

        return $header . '.' . $payload . '.' . $signature;
    }

    private function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }
}
