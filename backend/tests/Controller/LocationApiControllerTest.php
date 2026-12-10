<?php

namespace App\Tests\Controller;

use App\Rooms\Infrastructure\RoomRepositoryInterface;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;

final class FakeRoomRepository implements RoomRepositoryInterface
{
    public bool $deleted = false;

    public function create(string $name): array
    {
        return ['id' => 'created-uuid', 'name' => $name];
    }

    public function rename(string $id, string $name): ?array
    {
        return $id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
            ? ['id' => $id, 'name' => $name]
            : null;
    }

    public function delete(string $id): bool
    {
        $this->deleted = true;

        return $id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    }
}

final class LocationApiControllerTest extends WebTestCase
{
    private const ROOM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    private FakeRoomRepository $repository;

    protected function setUp(): void
    {
        $client = self::createClient();
        // Без disableReboot() ядро перезапускается на каждом запросе,
        // и подмена сервиса теряется после запроса логина.
        $client->disableReboot();

        $this->repository = new FakeRoomRepository();
        self::getContainer()->set(RoomRepositoryInterface::class, $this->repository);

        // CSRF включён: сначала берём токен из формы, потом логинимся.
        $crawler = $client->request('GET', '/login');
        $csrfToken = $crawler->filter('input[name="_csrf_token"]')->attr('value');

        $client->request('POST', '/login', [
            'username' => 'admin',
            'password' => 'admin',
            '_csrf_token' => $csrfToken,
        ]);
    }

    public function testCreateReturns201(): void
    {
        $client = self::getClient();

        $client->request(
            'POST',
            '/api/locations',
            [],
            [],
            ['CONTENT_TYPE' => 'application/json'],
            json_encode(['name' => 'Новая аудитория'], JSON_THROW_ON_ERROR),
        );

        self::assertResponseStatusCodeSame(201);
        self::assertJsonStringEqualsJsonString(
            json_encode(['id' => 'created-uuid', 'name' => 'Новая аудитория'], JSON_THROW_ON_ERROR),
            (string) $client->getResponse()->getContent(),
        );
    }

    public function testCreateRejectsEmptyName(): void
    {
        $client = self::getClient();

        $client->request(
            'POST',
            '/api/locations',
            [],
            [],
            ['CONTENT_TYPE' => 'application/json'],
            json_encode(['name' => '   '], JSON_THROW_ON_ERROR),
        );

        self::assertResponseStatusCodeSame(422);
    }

    public function testRenameUpdatesName(): void
    {
        $client = self::getClient();

        $client->request(
            'PATCH',
            '/api/locations/'.self::ROOM_ID,
            [],
            [],
            ['CONTENT_TYPE' => 'application/json'],
            json_encode(['name' => 'Переименованная'], JSON_THROW_ON_ERROR),
        );

        self::assertResponseIsSuccessful();
        self::assertJsonStringEqualsJsonString(
            json_encode(['id' => self::ROOM_ID, 'name' => 'Переименованная'], JSON_THROW_ON_ERROR),
            (string) $client->getResponse()->getContent(),
        );
    }

    public function testRenameUnknownReturns404(): void
    {
        $client = self::getClient();

        $client->request(
            'PATCH',
            '/api/locations/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            [],
            [],
            ['CONTENT_TYPE' => 'application/json'],
            json_encode(['name' => 'Куда-то'], JSON_THROW_ON_ERROR),
        );

        self::assertResponseStatusCodeSame(404);
    }

    public function testInvalidUuidReturns400(): void
    {
        $client = self::getClient();

        $client->request(
            'PATCH',
            '/api/locations/not-a-uuid',
            [],
            [],
            ['CONTENT_TYPE' => 'application/json'],
            json_encode(['name' => 'Имя'], JSON_THROW_ON_ERROR),
        );

        self::assertResponseStatusCodeSame(400);
    }

    public function testDeleteReturns204(): void
    {
        $client = self::getClient();

        $client->request('DELETE', '/api/locations/'.self::ROOM_ID);

        self::assertResponseStatusCodeSame(204);
        self::assertTrue($this->repository->deleted);
    }
}
