<?php

namespace App\Common\Services;

use Symfony\Component\HttpClient\HttpClient;
use Symfony\Contracts\HttpClient\Exception\DecodingExceptionInterface;
use Symfony\Contracts\HttpClient\Exception\ExceptionInterface;
use Symfony\Contracts\HttpClient\HttpClientInterface;

final class EmbProvider implements EmbProviderInterface
{
    public function __construct(
        private readonly string $pythonServerUrl,
        private readonly HttpClientInterface $httpClient,
    ) {
    }

    /**
     * Send three image binaries to the Python ONNX server in a single
     * multipart/form-data request and return their embeddings.
     *
     * @param list<string> $imageBinaries exactly 3 raw image binaries
     * @return list<list<float>> three 512-dimensional embeddings
     * @throws ExceptionInterface
     * @throws \InvalidArgumentException when the python server returns an error
     */
    public function getEmbeddings(array $imageBinaries): array
    {
        if (\count($imageBinaries) !== 3) {
            throw new \InvalidArgumentException('Exactly 3 image binaries are required.');
        }

        // Построим multipart/form-data через файловые дескрипторы php://temp.
        // Symfony HttpClient обнаруживает ресурсы в body и отправляет multipart автоматически.
        // Потоки не закрываем вручную — HttpClient читает тело лениво, и закрытие потока
        // перед первым доступом к ответу приводит к feof() ошибке.
        $body = [];
        $streams = [];
        foreach ($imageBinaries as $index => $binary) {
            $temp = \fopen('php://temp', 'r+');
            if ($temp === false) {
                throw new \RuntimeException('Cannot create temporary stream for multipart upload.');
            }
            \fwrite($temp, $binary);
            \rewind($temp);
            $key = 'crop' . ($index + 1);
            $body[$key] = $temp;
            $streams[$key] = $temp;
        }

        $response = $this->httpClient->request(
            'POST',
            rtrim($this->pythonServerUrl, '/') . '/embed-batch',
            [
                'body' => $body,
                'timeout' => 60,
            ]
        );

        $statusCode = $response->getStatusCode();
        if ($statusCode < 200 || $statusCode >= 300) {
            throw new \InvalidArgumentException(
                sprintf('Python embedding server returned HTTP %d', $statusCode)
            );
        }

        try {
            $data = $response->toArray(false);
        } catch (DecodingExceptionInterface $e) {
            throw new \InvalidArgumentException('Invalid JSON response from embedding server', 0, $e);
        }

        // Закрываем потоки только после получения полного ответа.
        foreach ($streams as $stream) {
            if (\is_resource($stream)) {
                \fclose($stream);
            }
        }

        if (!isset($data['embeddings']) || !\is_array($data['embeddings'])) {
            throw new \InvalidArgumentException('Embedding server response missing "embeddings" field');
        }

        $embeddings = [];
        foreach ($data['embeddings'] as $embedding) {
            if (!\is_array($embedding)) {
                throw new \InvalidArgumentException('Each embedding must be an array of floats.');
            }
            $embeddings[] = array_map('floatval', $embedding);
        }

        if (\count($embeddings) !== 3) {
            throw new \InvalidArgumentException('Expected exactly 3 embeddings from the server.');
        }

        return $embeddings;
    }

    /**
     * Send one image binary to the Python ONNX server as a raw octet-stream
     * body and return its embedding. Used by the IoT identify flow.
     *
     * @param string $imageBinary raw image bytes
     * @return list<float> one 512-dimensional embedding
     * @throws ExceptionInterface
     * @throws \InvalidArgumentException when the python server returns an error
     */
    public function getEmbedding(string $imageBinary): array
    {
        if ($imageBinary === '') {
            throw new \InvalidArgumentException('Image binary is empty.');
        }

        $response = $this->httpClient->request(
            'POST',
            rtrim($this->pythonServerUrl, '/') . '/embed',
            [
                'headers' => ['Content-Type' => 'application/octet-stream'],
                'body' => $imageBinary,
                'timeout' => 60,
            ]
        );

        $statusCode = $response->getStatusCode();
        if ($statusCode < 200 || $statusCode >= 300) {
            throw new \InvalidArgumentException(
                sprintf('Python embedding server returned HTTP %d', $statusCode)
            );
        }

        try {
            $data = $response->toArray(false);
        } catch (DecodingExceptionInterface $e) {
            throw new \InvalidArgumentException('Invalid JSON response from embedding server', 0, $e);
        }

        if (!isset($data['embedding']) || !\is_array($data['embedding'])) {
            throw new \InvalidArgumentException('Embedding server response missing "embedding" field');
        }

        return array_map('floatval', $data['embedding']);
    }
}
