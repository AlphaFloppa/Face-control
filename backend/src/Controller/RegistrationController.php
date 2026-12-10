<?php

namespace App\Controller;

use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\Response;

/**
 * HTML-страница регистрации сотрудника.
 *
 * Отдаётся через Symfony (а не как статика), чтобы страница жила
 * по маршруту /register. Загрузка снимков идёт POST-запросом на тот же
 * /register (UserApiController::register).
 */
final class RegistrationController extends AbstractController
{
    public function index(): Response
    {
        return $this->render('registration/register.html.twig');
    }
}
