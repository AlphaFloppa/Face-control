<?php

namespace App\Tests\Controller;

use App\Rooms\Infrastructure\RoomQueryServiceInterface;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;

final class RoomApiControllerTest extends WebTestCase
{
    private const EXISTING_ROOM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    private const EXISTING_ROOM_NAME = 'Аудитория 101';
    private const UNKNOWN_ROOM_NAME = 'Несуществующая аудитория';

    protected function setUp(): void
    {
        self::createClient();

        // Изолируем контроллер от реальной БД: подменяем сервис локаций.
        self::getContainer()->set(
            RoomQueryServiceInterface::class,
            new class(self::EXISTING_ROOM_ID, self::EXISTING_ROOM_NAME) implements RoomQueryServiceInterface {
                public function __construct(
                    private readonly string $knownId,
                    private readonly string $knownName,
                ) {
                }

                public function findByName(string $name): ?array
                {
                    return $name === $this->knownName
                        ? ['id' => $this->knownId, 'name' => $this->knownName]
                        : null;
                }
            },
        );
    }

    public function testExistingRoomIsResolvedByName(): void
    {
        $client = self::getClient();
        $client->request('GET', '/api/rooms?'.http_build_query(['name' => self::EXISTING_ROOM_NAME]));

        self::assertResponseIsSuccessful();
        self::assertJsonStringEqualsJsonString(
            json_encode(
                ['id' => self::EXISTING_ROOM_ID, 'name' => self::EXISTING_ROOM_NAME],
                JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE,
            ),
            (string) $client->getResponse()->getContent(),
        );
    }

    public function testUnknownRoomNameReturns404(): void
    {
        $client = self::getClient();
        $client->request('GET', '/api/rooms?'.http_build_query(['name' => self::UNKNOWN_ROOM_NAME]));

        self::assertResponseStatusCodeSame(404);
    }

    public function testMissingNameReturns400(): void
    {
        $client = self::getClient();
        $client->request('GET', '/api/rooms');

        self::assertResponseStatusCodeSame(400);
    }
}
