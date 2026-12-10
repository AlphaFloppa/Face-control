<?php

namespace App\Common;

interface DatabaseConnectionInterface
{
    public function getPdo(): \PDO;
}
