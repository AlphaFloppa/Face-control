<?php

namespace App\Tests\Controller;

use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;

final class LoginControllerTest extends WebTestCase
{
    public function testLoginFormContainsCsrfToken(): void
    {
        $client = self::createClient();

        $crawler = $client->request('GET', '/login');

        self::assertResponseIsSuccessful();
        self::assertSame(
            1,
            $crawler->filter('input[name="_csrf_token"]')->count(),
            'Login form must contain a CSRF token field.',
        );
    }

    public function testLoginWithoutCsrfTokenIsRejected(): void
    {
        $client = self::createClient();

        $client->request('POST', '/login', [
            'username' => 'admin',
            'password' => 'admin',
        ]);

        self::assertResponseRedirects();
        self::assertStringContainsString(
            '/login',
            (string) $client->getResponse()->headers->get('Location'),
        );

        // Пользователь не должен оказаться авторизованным.
        $client->request('GET', '/admin');
        self::assertResponseRedirects();
        self::assertStringContainsString(
            '/login',
            (string) $client->getResponse()->headers->get('Location'),
        );
    }

    public function testLoginWithValidCsrfTokenSucceeds(): void
    {
        $client = self::createClient();

        $crawler = $client->request('GET', '/login');
        $token = $crawler->filter('input[name="_csrf_token"]')->attr('value');

        $client->request('POST', '/login', [
            'username' => 'admin',
            'password' => 'admin',
            '_csrf_token' => $token,
        ]);

        $client->followRedirect();

        self::assertResponseIsSuccessful();
        self::assertRouteSame('app_admin');
    }
}
