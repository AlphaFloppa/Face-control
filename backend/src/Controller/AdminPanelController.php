<?php

namespace App\Controller;

use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Bundle\SecurityBundle\Security;
use Symfony\Component\HttpFoundation\Response;

/**
 * HTML-страница админ-панели.
 *
 * Отдаётся через Symfony (а не как статика), чтобы firewall применял
 * access_control: неавторизованный пользователь получает редирект на /login.
 */
final class AdminPanelController extends AbstractController
{
    public function index(Security $security): Response
    {
        $user = $security->getUser();
        $roles = $user?->getRoles() ?? [];

        return $this->render('admin/panel.html.twig', [
            'admin_login' => $user?->getUserIdentifier() ?? '',
            'admin_role' => \in_array('ROLE_ADMIN', $roles, true) ? 'Администратор' : 'Пользователь',
        ]);
    }
}
