<?php

namespace App\Controller;

use App\Admin\Infrastructure\IdentifyLogRepositoryInterface;
use App\Permissions\Service\RoomAccessDeniedException;
use App\User\Api\UserApiServiceInterface;
use App\Mercure\MercurePublisherInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Uid\Uuid;
use Symfony\Component\HttpFoundation\File\UploadedFile;

final class UserApiController extends AbstractController
{
    public function __construct(
        private readonly UserApiServiceInterface $userApiService,
        private readonly IdentifyLogRepositoryInterface $logRepository,
        private readonly MercurePublisherInterface $mercurePublisher,
    ) {
    }

    public function index(): JsonResponse
    {
        return $this->json($this->userApiService->getUsers());
    }

    public function show(string $id): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        $user = $this->userApiService->getUser($id);
        if ($user === null) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json($user);
    }

    /**
     * Register a user from 3 face crops + name/surname.
     * Accepts multipart/form-data with fields: name, surname, crop1, crop2, crop3.
     * Each crop can be an uploaded file or a base64-encoded string.
     */
    public function register(Request $request): Response
    {
        $name = trim((string) $request->request->get('name', ''));
        $surname = trim((string) $request->request->get('surname', ''));

        $errors = [];
        if ($name === '') {
            $errors[] = 'Name is required.';
        }
        if ($surname === '') {
            $errors[] = 'Surname is required.';
        }
        if (mb_strlen($name) > 200) {
            $errors[] = 'Name must be no longer than 200 characters.';
        }
        if (mb_strlen($surname) > 200) {
            $errors[] = 'Surname must be no longer than 200 characters.';
        }

        // Collect 3 crop binaries
        $imageBinaries = [];
        for ($i = 1; $i <= 3; $i++) {
            $field = 'crop' . $i;
            $file = $request->files->get($field);
            if ($file instanceof UploadedFile && $file->isValid()) {
                $imageBinaries[] = file_get_contents($file->getRealPath());
                continue;
            }

            $raw = $request->request->get($field);
            if (\is_string($raw) && $raw !== '') {
                $decoded = base64_decode($raw, true);
                if ($decoded !== false) {
                    $imageBinaries[] = $decoded;
                } else {
                    $imageBinaries[] = $raw;
                }
                continue;
            }

            $errors[] = sprintf('Crop %d is missing.', $i);
        }

        if ($errors !== []) {
            return $this->json(['errors' => $errors], Response::HTTP_UNPROCESSABLE_ENTITY);
        }

        try {
            $user = $this->userApiService->registerWithCrops($name, $surname, $imageBinaries);
        } catch (\InvalidArgumentException $e) {
            return $this->json(['error' => $e->getMessage()], Response::HTTP_UNPROCESSABLE_ENTITY);
        } catch (\Symfony\Contracts\HttpClient\Exception\ExceptionInterface $e) {
            return $this->json(
                ['error' => 'Embedding service unavailable: ' . $e->getMessage()],
                Response::HTTP_BAD_GATEWAY
            );
        }

        return $this->json($user, Response::HTTP_CREATED);
    }

    /**
     * Identify a person from a single face crop (IoT camera flow).
     * Accepts multipart/form-data with a "crop" file and a "roomId" field,
     * or a raw binary body with roomId passed as a query parameter (?roomId=...).
     *
     * Responses: 200 (identified + allowed), 403 (identified, no access),
     * 404 (no face match), 422 (invalid request).
     */
    public function identify(Request $request): JsonResponse
    {
        $file = $request->files->get('crop');
        if ($file instanceof UploadedFile && $file->isValid()) {
            $binary = file_get_contents($file->getRealPath());
        } else {
            $binary = $request->getContent();
        }

        if (!\is_string($binary) || $binary === '') {
            return $this->json(
                ['error' => 'Missing crop: send a "crop" file in multipart or a raw binary body.'],
                Response::HTTP_UNPROCESSABLE_ENTITY
            );
        }

        // roomId: из multipart-поля либо из query (для raw-бинарного тела).
        $roomId = $request->request->get('roomId') ?? $request->query->get('roomId');

        if (!\is_string($roomId) || trim($roomId) === '') {
            return $this->json(
                ['error' => 'Missing roomId (a "roomId" field in multipart or ?roomId= in query).'],
                Response::HTTP_UNPROCESSABLE_ENTITY
            );
        }
        $roomId = trim($roomId);
        if (!Uuid::isValid($roomId)) {
            return $this->json(['error' => 'roomId must be a valid UUID.'], Response::HTTP_UNPROCESSABLE_ENTITY);
        }

        try {
            $match = $this->userApiService->identifyCrop($binary, $roomId);
        } catch (RoomAccessDeniedException $e) {
            $this->logIdentify($e->userId, $roomId, 'denied', $e->similarity);

            $this->publishMercure($e->userId, $roomId, 'denied', $e->similarity);

            return $this->json(
                [
                    'error' => $e->getMessage(),
                    'userid' => $e->userId,
                    'roomId' => $e->roomId,
                    'similarity' => $e->similarity,
                ],
                Response::HTTP_FORBIDDEN
            );
        } catch (\InvalidArgumentException $e) {
            return $this->json(['error' => $e->getMessage()], Response::HTTP_UNPROCESSABLE_ENTITY);
        } catch (\Symfony\Contracts\HttpClient\Exception\ExceptionInterface $e) {
            return $this->json(
                ['error' => 'Embedding service unavailable: ' . $e->getMessage()],
                Response::HTTP_BAD_GATEWAY
            );
        }

        if ($match === null) {
            $this->logIdentify(null, $roomId, 'not_found', null);

            $this->publishMercure(null, $roomId, 'not_found', null);

            return $this->json(['error' => 'No face match found.'], Response::HTTP_NOT_FOUND);
        }

        $this->logIdentify($match['userid'], $roomId, 'pass', $match['similarity'] ?? null);

        $this->publishMercure($match['userid'], $roomId, 'pass', $match['similarity'] ?? null);

        return $this->json($match);
    }

    public function update(string $id, Request $request): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        $payload = $this->parsePayload($request);
        if ($payload instanceof JsonResponse) {
            return $payload;
        }

        [$name, $surname] = $payload;
        $user = $this->userApiService->updateUser($id, $name, $surname);
        if ($user === null) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json($user);
    }

    public function delete(string $id): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        if (!$this->userApiService->deleteUser($id)) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json(null, Response::HTTP_NO_CONTENT);
    }

    /**
     * Подтвердить регистрацию пользователя (установить Confirmed = TRUE).
     * PATCH /api/users/{id}/confirm
     */
    public function confirm(string $id): JsonResponse
    {
        if (!Uuid::isValid($id)) {
            return $this->json(['error' => 'Invalid UUID.'], Response::HTTP_BAD_REQUEST);
        }

        if (!$this->userApiService->confirmUser($id)) {
            return $this->json(['error' => 'User not found.'], Response::HTTP_NOT_FOUND);
        }

        return $this->json(['id' => $id, 'confirmed' => true]);
    }

    /** @return array{0: string, 1: string}|JsonResponse */
    private function parsePayload(Request $request): array|JsonResponse
    {
        $data = json_decode($request->getContent(), true);
        if (!\is_array($data)) {
            return $this->json(['error' => 'Invalid JSON body.'], Response::HTTP_BAD_REQUEST);
        }

        $name = $data['name'] ?? null;
        $surname = $data['surname'] ?? null;
        if (!\is_string($name) || trim($name) === '' || !\is_string($surname) || trim($surname) === '') {
            return $this->json(['error' => 'Fields "name" and "surname" are required.'], Response::HTTP_UNPROCESSABLE_ENTITY);
        }

        $name = trim($name);
        $surname = trim($surname);
        if (mb_strlen($name) > 200 || mb_strlen($surname) > 200) {
            return $this->json(['error' => 'Fields "name" and "surname" must be <= 200 chars.'], Response::HTTP_UNPROCESSABLE_ENTITY);
        }

        return [$name, $surname];
    }

    private function logIdentify(?string $userId, string $roomId, string $status, ?float $similarity): void
    {
        $this->logRepository->save(
            Uuid::v4()->toRfc4122(),
            $userId,
            $roomId,
            $status,
            $similarity,
        );
    }

        private function publishMercure(?string $userId, string $roomId, string $status, ?float $similarity): void
    {
        $this->mercurePublisher->publish('/logs/identify', [
            'ts' => (new \DateTimeImmutable())->format(\DateTimeInterface::ATOM),
            'userid' => $userId,
            'roomid' => $roomId,
            'status' => $status,
            'similarity' => $similarity,
        ]);
    }
}

