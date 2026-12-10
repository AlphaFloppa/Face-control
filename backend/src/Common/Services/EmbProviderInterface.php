<?php

namespace App\Common\Services;

interface EmbProviderInterface
{
    /**
     * Send three image binaries to the Python ONNX server in a single
     * multipart/form-data request and return their embeddings.
     *
     * @param list<string> $imageBinaries exactly 3 raw image binaries
     * @return list<list<float>> three 512-dimensional embeddings
     * @throws \Symfony\Contracts\HttpClient\Exception\ExceptionInterface
     * @throws \InvalidArgumentException when the python server returns an error
     */
    public function getEmbeddings(array $imageBinaries): array;

    /**
     * Send one image binary to the Python ONNX server and return its embedding.
     *
     * @param string $imageBinary raw image bytes
     * @return list<float> one 512-dimensional embedding
     * @throws \Symfony\Contracts\HttpClient\Exception\ExceptionInterface
     * @throws \InvalidArgumentException when the python server returns an error
     */
    public function getEmbedding(string $imageBinary): array;
}
