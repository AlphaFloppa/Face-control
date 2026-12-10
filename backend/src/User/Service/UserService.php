<?php

namespace App\User\Service;

use App\User\Infrastructure\UserQueryServiceInterface;
use App\User\Infrastructure\UserRepositoryInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class UserService implements UserServiceInterface
{
    public function __construct(
        private readonly UserRepositoryInterface $repository,
        private readonly UserQueryServiceInterface $queryService,
        #[Autowire('%app.identify_cosine_tolerance%')]
        private readonly float $cosineTolerance,
    ) {
    }

    public function getUser(string $id): ?array
    {
        return $this->queryService->findById($id);
    }

    public function getAllUsers(): array
    {
        return $this->queryService->findAll();
    }

    public function createUser(string $id, string $name, string $surname): array
    {
        $this->repository->save($id, $name, $surname);
        return $this->queryService->findById($id) ?? ['id' => $id, 'name' => $name, 'surname' => $surname];
    }

    public function createUserWithEmbeddings(string $id, string $name, string $surname, array $embeddings): array
    {
        // ВРЕМЕННО: допускается ровно 1 эмбеддинг (анфас) — пишется в БД без
        // усреднения. 3 эмбеддинга по-прежнему усредняются (старое поведение).
        $count = \count($embeddings);
        if ($count !== 3 && $count !== 1) {
            throw new \InvalidArgumentException('1 or 3 embeddings are required.');
        }

        if ($count === 1) {
            $this->repository->save($id, $name, $surname);
            $this->repository->saveEmbedding($id, $embeddings[0]);

            return $this->queryService->findById($id) ?? [
                'id' => $id,
                'name' => $name,
                'surname' => $surname,
                'embedding' => $embeddings[0],
            ];
        }

        // Поэлементное усреднение 3 эмбеддингов -> один 512-мерный вектор
        $dimension = \count($embeddings[0]);
        $averaged = [];
        for ($i = 0; $i < $dimension; $i++) {
            $sum = 0.0;
            foreach ($embeddings as $embedding) {
                $sum += $embedding[$i];
            }
            $averaged[] = $sum / 3;
        }

        $this->repository->save($id, $name, $surname);
        $this->repository->saveEmbedding($id, $averaged);

        return $this->queryService->findById($id) ?? [
            'id' => $id,
            'name' => $name,
            'surname' => $surname,
            'embedding' => $averaged,
        ];
    }

    public function updateUser(string $id, string $name, string $surname): ?array
    {
        if ($this->queryService->findById($id) === null) {
            return null;
        }
        $this->repository->update($id, $name, $surname);
        return $this->queryService->findById($id);
    }

    public function deleteUser(string $id): bool
    {
        if ($this->queryService->findById($id) === null) {
            return false;
        }
        $this->repository->delete($id);
        return true;
    }

    public function confirmUser(string $id): bool
    {
        if ($this->queryService->findById($id) === null) {
            return false;
        }

        return $this->repository->confirm($id);
    }

    /**
     * Сопоставляет эмбеддинг кропа с сохранёнными: берёт ближайшего соседа и
     * проверяет, что косинусное расстояние (1 - similarity) не больше допуска
     * из IDENTIFY_COSINE_TOLERANCE.
     */
    public function identifyByEmbedding(array $embedding): ?array
    {
        if ($embedding === []) {
            throw new \InvalidArgumentException('Embedding is empty.');
        }

        $bestUserId = null;
        $bestSimilarity = -1.0;

        foreach ($this->queryService->findAllEmbeddings() as $row) {
            $similarity = $this->cosineSimilarity($embedding, $row['embedding']);
            if ($similarity > $bestSimilarity) {
                $bestSimilarity = $similarity;
                $bestUserId = $row['userid'];
            }
        }

        if ($bestUserId === null || $bestSimilarity < 1.0 - $this->cosineTolerance) {
            return null;
        }

        return ['userid' => $bestUserId, 'similarity' => \round($bestSimilarity, 6)];
    }

    /**
     * @param list<float> $a
     * @param list<float> $b
     */
    private function cosineSimilarity(array $a, array $b): float
    {
        $dimension = \min(\count($a), \count($b));
        if ($dimension === 0) {
            return 0.0;
        }

        $dot = 0.0;
        $normA = 0.0;
        $normB = 0.0;
        for ($i = 0; $i < $dimension; $i++) {
            $dot += $a[$i] * $b[$i];
            $normA += $a[$i] * $a[$i];
            $normB += $b[$i] * $b[$i];
        }

        if ($normA == 0.0 || $normB == 0.0) {
            return 0.0;
        }

        return $dot / (\sqrt($normA) * \sqrt($normB));
    }
}
