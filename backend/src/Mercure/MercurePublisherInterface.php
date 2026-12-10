<?php

namespace App\Mercure;

interface MercurePublisherInterface
{
    public function publish(string $topic, array $data): void;
}
