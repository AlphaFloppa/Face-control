<?php

namespace App\Admin\Infrastructure;

use App\Common\DatabaseConnectionInterface;

final class PdoIdentifyLogRepository implements IdentifyLogRepositoryInterface
{
    public function __construct(
        private readonly DatabaseConnectionInterface $connection,
    ) {
    }

    public function getPdo(): \PDO
    {
        return $this->connection->getPdo();
    }

    public function save(string $id, ?string $userId, ?string $roomId, string $status, ?float $similarity): void
    {
        $stmt = $this->connection->getPdo()->prepare(
            'INSERT INTO identify_logs (id, userid, roomid, status, similarity, created_at)
             VALUES (:id, :userid, :roomid, :status, :similarity, NOW())'
        );
        $stmt->execute([
            'id' => $id,
            'userid' => $userId,
            'roomid' => $roomId,
            'status' => $status,
            'similarity' => $similarity,
        ]);
    }
    /**
     * @return list<array{id: string, userid: string|null, roomid: string|null, name: string|null, surname: string|null, status: string, similarity: float|null, created_at: string}>
     */
    public function index(): array
    {
        $stmt = $this->connection->getPdo()->query(
            'SELECT il.id, il.userid, il.roomid, il.status, il.similarity, il.created_at::text,
                    u.name, u.surname
             FROM identify_logs il
             LEFT JOIN "user" u ON u.id = il.userid
             ORDER BY il.created_at DESC'
        );

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [
                'id' => (string) $row['id'],
                'userid' => $row['userid'] ? (string) $row['userid'] : null,
                'roomid' => $row['roomid'] ? (string) $row['roomid'] : null,
                'name' => $row['name'] ? (string) $row['name'] : null,
                'surname' => $row['surname'] ? (string) $row['surname'] : null,
                'status' => (string) $row['status'],
                'similarity' => $row['similarity'] !== null ? (float) $row['similarity'] : null,
                'created_at' => (string) $row['created_at'],
            ];
        }

        return $rows;
    }

    /** @return list<array{id: string, userid: string|null, roomid: string|null, status: string, similarity: float|null, created_at: string}> */
    public function findRecent(int $limit = 50): array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT id, userid, roomid, status, similarity, created_at::text
             FROM identify_logs
             ORDER BY created_at DESC
             LIMIT :limit'
        );
        $stmt->bindValue('limit', (int) $limit, \PDO::PARAM_INT);
        $stmt->execute();

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [
                'id' => (string) $row['id'],
                'userid' => $row['userid'] ? (string) $row['userid'] : null,
                'roomid' => $row['roomid'] ? (string) $row['roomid'] : null,
                'status' => (string) $row['status'],
                'similarity' => $row['similarity'] !== null ? (float) $row['similarity'] : null,
                'created_at' => (string) $row['created_at'],
            ];
        }

        return $rows;
    }

    /** @return list<array{id: string, userid: string|null, roomid: string|null, status: string, similarity: float|null, created_at: string}> */
    public function findAfter(string $afterId): array
    {
        $stmt = $this->connection->getPdo()->prepare(
            'SELECT id, userid, roomid, status, similarity, created_at::text
             FROM identify_logs
             WHERE id > :afterId
             ORDER BY created_at ASC'
        );
        $stmt->execute(['afterId' => $afterId]);

        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [
                'id' => (string) $row['id'],
                'userid' => $row['userid'] ? (string) $row['userid'] : null,
                'roomid' => $row['roomid'] ? (string) $row['roomid'] : null,
                'status' => (string) $row['status'],
                'similarity' => $row['similarity'] !== null ? (float) $row['similarity'] : null,
                'created_at' => (string) $row['created_at'],
            ];
        }

        return $rows;
    }
}
