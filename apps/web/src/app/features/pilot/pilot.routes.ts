import { type Routes } from '@angular/router';

/**
 * Área do piloto (/piloto). A moldura com as abas é a rota-pai (`PilotShell`); cada aba é uma rota-filha
 * carregada sob demanda. Só PILOT (guard no app.routes; a API confere de novo).
 */
export default [
  {
    path: '',
    loadComponent: () => import('./pilot-shell/pilot-shell').then((m) => m.PilotShell),
    children: [
      {
        path: '',
        pathMatch: 'full',
        loadComponent: () => import('./pilot-summary/pilot-summary').then((m) => m.PilotSummary),
        title: 'Minha área | MXPro',
      },
      {
        path: 'campeonatos',
        loadComponent: () => import('./pilot-championships/pilot-championships').then((m) => m.PilotChampionships),
        title: 'Meus campeonatos | MXPro',
      },
      {
        path: 'historico',
        loadComponent: () => import('./pilot-history/pilot-history').then((m) => m.PilotHistory),
        title: 'Meu histórico | MXPro',
      },
      {
        path: 'inscricoes',
        loadComponent: () => import('../registration/my-registrations/my-registrations').then((m) => m.MyRegistrationsList),
        title: 'Minhas inscrições | MXPro',
      },
      {
        path: 'perfil',
        loadComponent: () => import('./pilot-profile/pilot-profile').then((m) => m.PilotProfile),
        title: 'Meu perfil | MXPro',
      },
    ],
  },
] satisfies Routes;
