import { type Routes } from '@angular/router';
import { guestOnly, redirectToHome, requireRoles } from './core/auth/auth.guards';

/**
 * Rotas raiz. Cada área é carregada sob demanda (lazy loading) com `loadChildren`:
 * o código de /cronometragem não é baixado por quem só abre /ao-vivo, e vice-versa.
 * URLs em pt-BR (o usuário vê); nomes de pastas/classes em inglês (convenção do código).
 *
 * `canMatch` decide quem pode abrir cada área (UX). A permissão de verdade é checada na API.
 */
export const routes: Routes = [
  // Raiz: cada perfil cai na sua área; quem não está logado, no login.
  { path: '', pathMatch: 'full', redirectTo: redirectToHome },
  {
    path: 'entrar',
    canMatch: [guestOnly],
    loadComponent: () => import('./features/auth/login-page/login-page').then((m) => m.LoginPage),
    title: 'Entrar | MXPro',
  },
  // Link de uso único para a equipe criar a própria senha (pública: quem recebe o link ainda não tem login).
  {
    path: 'acesso/:token',
    loadComponent: () => import('./features/access/access-page/access-page').then((m) => m.AccessPage),
    title: 'Criar senha | MXPro',
  },
  {
    path: 'painel',
    canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
    loadChildren: () => import('./features/organizer/organizer.routes'),
  },
  {
    path: 'cronometragem',
    canMatch: [requireRoles('TIMEKEEPER', 'ORGANIZER')],
    loadChildren: () => import('./features/timekeeping/timekeeping.routes'),
  },
  // Inscrição pelo link do evento (pública: quem não tem conta cria na própria inscrição).
  {
    path: 'inscricao/:eventId',
    loadComponent: () => import('./features/registration/registration-page/registration-page').then((m) => m.RegistrationPage),
    title: 'Inscrição | MXPro',
  },
  {
    path: 'piloto',
    canMatch: [requireRoles('PILOT')],
    loadChildren: () => import('./features/pilot/pilot.routes'),
  },
  // Continua existindo: é para onde levam os links de pagamento (/minhas-inscricoes/:id).
  {
    path: 'minhas-inscricoes',
    canMatch: [requireRoles('PILOT')],
    loadChildren: () => import('./features/registration/pilot.routes'),
  },
  // Públicas (sem login): resultados ao vivo/telão e o catálogo de componentes.
  { path: 'ao-vivo', loadChildren: () => import('./features/live/live.routes') },
  // Telão por código de pareamento (endereço curto para digitar na TV): mostra um código e, depois de
  // conectado no painel (Telões), o telão escolhido lá. Público: a TV não tem login.
  {
    path: 'telao',
    loadComponent: () => import('./features/live/screen-page/screen-page').then((m) => m.ScreenPage),
    title: 'Telão | MXPro',
  },
  { path: 'componentes', loadChildren: () => import('./features/design-system/design-system.routes') },
  {
    path: '**',
    loadComponent: () => import('./shared/not-found/not-found').then((m) => m.NotFound),
    title: 'Página não encontrada | MXPro',
  },
];
