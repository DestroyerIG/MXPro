import { type Routes } from '@angular/router';
import { requireRoles } from '../../core/auth/auth.guards';
import { ComingSoon } from '../../shared/coming-soon/coming-soon';
import { EventDashboard } from './event-dashboard/event-dashboard';
import { ORGANIZER_NAV } from './organizer-nav';
import { OrganizerShell } from './organizer-shell/organizer-shell';
import { TimingHub } from './timing-hub/timing-hub';

/**
 * Área do organizador (/painel). O OrganizerShell é o layout; as páginas são rotas filhas.
 * Os itens do menu que ainda não têm tela usam o ComingSoon com textos vindos do `data`.
 * Este arquivo inteiro só é baixado quando alguém entra em /painel (lazy loading).
 */
export default [
  {
    path: '',
    component: OrganizerShell,
    children: [
      { path: '', component: EventDashboard, title: 'Painel do evento | RD Cronometragem' },
      { path: 'cronometragem', component: TimingHub, title: 'Cronometragem | RD Cronometragem' },
      // Telas de eventos: loadComponent baixa cada uma só quando é aberta (o formulário é o maior pedaço).
      {
        path: 'categorias',
        loadComponent: () => import('./categories/categories-page').then((m) => m.CategoriesPage),
        title: 'Categorias | RD Cronometragem',
      },
      {
        path: 'eventos',
        loadComponent: () => import('./events/events-list/events-list').then((m) => m.EventsList),
        title: 'Eventos | RD Cronometragem',
      },
      {
        path: 'eventos/novo',
        loadComponent: () => import('./events/event-form/event-form').then((m) => m.EventForm),
        title: 'Novo evento | RD Cronometragem',
      },
      {
        path: 'eventos/:id',
        loadComponent: () => import('./events/event-form/event-form').then((m) => m.EventForm),
        title: 'Evento | RD Cronometragem',
      },
      {
        path: 'eventos/:id/categorias/:eventCategoryId/regras',
        loadComponent: () => import('./events/category-rules/category-rules').then((m) => m.CategoryRules),
        title: 'Regras da prova | RD Cronometragem',
      },
      {
        path: 'eventos/:id/baterias/:heatId/grid',
        loadComponent: () => import('./events/heat-grid/heat-grid').then((m) => m.HeatGrid),
        title: 'Grid de largada | RD Cronometragem',
      },
      {
        // Enduro não tem bateria: o grid é por categoria e dia (ver ADR 0010).
        path: 'eventos/:id/enduro/:eventCategoryId/:day/grid',
        canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
        loadComponent: () => import('./events/enduro-grid/enduro-grid').then((m) => m.EnduroGrid),
        title: 'Grid de largada do enduro | RD Cronometragem',
      },
      {
        path: 'inscricoes',
        loadComponent: () => import('./registrations/registrations-page').then((m) => m.RegistrationsPage),
        title: 'Inscritos | RD Cronometragem',
      },
      {
        path: 'financeiro',
        loadComponent: () => import('./finance/finance-page').then((m) => m.FinancePage),
        title: 'Financeiro | RD Cronometragem',
      },
      {
        path: 'resultados',
        canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
        loadComponent: () => import('./results/results-list/results-list').then((m) => m.ResultsList),
        title: 'Resultados | RD Cronometragem',
      },
      {
        // Digitar tempos do enduro é da secretaria também; por isso não usa o canMatch só de organizador.
        path: 'resultados/:eventId/enduro/:eventCategoryId/:day',
        canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
        loadComponent: () => import('./results/enduro-times/enduro-times').then((m) => m.EnduroTimes),
        title: 'Tempos do enduro | RD Cronometragem',
      },
      {
        path: 'resultados/:eventId/:eventCategoryId/:day',
        canMatch: [requireRoles('ORGANIZER')],
        loadComponent: () => import('./results/result-review/result-review').then((m) => m.ResultReview),
        title: 'Revisão do resultado | RD Cronometragem',
      },
      {
        // Organizador e secretaria: quem estiver na pista troca o que cada TV mostra.
        path: 'teloes',
        canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
        loadComponent: () => import('./screens/screens-page').then((m) => m.ScreensPage),
        title: 'Telões | RD Cronometragem',
      },
      {
        path: 'campeonato',
        canMatch: [requireRoles('ORGANIZER', 'SECRETARY')],
        loadComponent: () => import('./championship/championship-page/championship-page').then((m) => m.ChampionshipPage),
        title: 'Campeonato | RD Cronometragem',
      },
      {
        path: 'configuracoes',
        canMatch: [requireRoles('ORGANIZER')],
        loadComponent: () => import('./settings/brand-settings').then((m) => m.BrandSettings),
        title: 'Configurações | RD Cronometragem',
      },
      {
        path: 'equipe',
        canMatch: [requireRoles('ORGANIZER')],
        loadComponent: () => import('./team/team-page').then((m) => m.TeamPage),
        title: 'Equipe | RD Cronometragem',
      },
      ...ORGANIZER_NAV.filter((item) => !['', 'cronometragem', 'eventos', 'categorias', 'financeiro', 'inscricoes', 'resultados', 'teloes', 'campeonato', 'equipe', 'configuracoes'].includes(item.path)).map((item) => ({
        path: item.path,
        component: ComingSoon,
        title: `${item.label} | RD Cronometragem`,
        data: { heading: item.label, description: item.description },
      })),
    ],
  },
] satisfies Routes;
