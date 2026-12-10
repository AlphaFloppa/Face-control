<?php

namespace App\Common;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

final class ConnectionProvider implements DatabaseConnectionInterface
{
    private ?\PDO $pdo = null;

    public function __construct(
        #[Autowire('%env(DATABASE_DSN)%')]
        private readonly string $dsn,
        #[Autowire('%env(DATABASE_USER)%')]
        private readonly string $user,
        #[Autowire('%env(DATABASE_PASSWORD)%')]
        private readonly string $password,
    ) {
    }

    public function getPdo(): \PDO
    {
        if ($this->pdo === null) {
            $this->pdo = new \PDO($this->dsn, $this->user, $this->password, [
                \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
                \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
                \PDO::ATTR_EMULATE_PREPARES => false,
            ]);
        }

        return $this->pdo;
    }
}
