<?php

namespace App\Controller;

use App\Admin\Infrastructure\IdentifyLogRepositoryInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\EventStreamResponse;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ServerEvent;

final class AdminLogController extends AbstractController
{
    public function __construct(
        private readonly IdentifyLogRepositoryInterface $logRepository,
    ) {
    }

    public function index(): JsonResponse
    {
        return new JsonResponse($this->logRepository->index());
    }

    public function logs(): Response
    {
        $response = new EventStreamResponse(function () {
            $recent = $this->logRepository->findRecent(50);
            foreach ($recent as $row) {
                yield new ServerEvent(
                    json_encode($row, JSON_UNESCAPED_UNICODE),
                    'identify_log',
                    id: $row['id'],
                );
            }

            $lastId = $recent[0]['id'] ?? null;

            while (true) {
                if ($lastId !== null) {
                    $rows = $this->logRepository->findAfter($lastId);

                    foreach ($rows as $row) {
                        yield new ServerEvent(
                            json_encode($row, JSON_UNESCAPED_UNICODE),
                            'identify_log',
                            id: $row['id'],
                        );
                        $lastId = $row['id'];
                    }
                }

                usleep(200000);
            }
        });

        return $response;
    }
}
