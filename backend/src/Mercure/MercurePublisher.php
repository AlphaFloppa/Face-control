<?php

namespace App\Mercure;

use Symfony\Contracts\HttpClient\Exception\TransportExceptionInterface;
use Symfony\Contracts\HttpClient\HttpClientInterface;

final class MercurePublisher implements MercurePublisherInterface
{
    public function __construct(
        private readonly string $hubUrl,
        private readonly HttpClientInterface $httpClient,
        private readonly MercureJwtFactory $jwtFactory,
    ) {
    }

    /**
     * @param array<string, mixed> $data
     */
    public function publish(string $topic, array $data): void
    {
        try {
            $this->httpClient->request('POST', $this->hubUrl, [
                'headers' => [
                    'Content-Type' => 'application/x-www-form-urlencoded',
                    'Authorization' => 'Bearer ' . $this->jwtFactory->publisherToken(),
                ],
                'body' => http_build_query([
                    'topic' => $topic,
                    'data' => json_encode($data),
                ]),
            ]);
        } catch (TransportExceptionInterface $e) {
            // Hub not reachable — silently skip, SSE long-polling still works
        }
    }
}
