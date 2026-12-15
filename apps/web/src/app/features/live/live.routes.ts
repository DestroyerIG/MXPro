import { type Routes } from '@angular/router';
import { NoLiveEvent, redirectToCurrentEvent } from './current-event';
import { EventPage } from './event-page/event-page';
import { LiveBoard } from './live-board/live-board';

/**
 * Resultados ao vivo (públicos, sem login). Bundle separado e leve.
 * /ao-vivo/:eventId: página do evento para celular; /ao-vivo/:eventId/telao: modo telão.
 * Sem evento na URL, o guard leva ao evento publicado mais próximo de hoje.
 * 'telao' vem antes de ':eventId' porque o router usa a primeira rota que casar.
 */
export default [
  { path: '', pathMatch: 'full', canActivate: [redirectToCurrentEvent()], component: NoLiveEvent, title: 'Ao vivo | RD Cronometragem' },
  {
    path: 'telao',
    canActivate: [redirectToCurrentEvent('telao')],
    component: NoLiveEvent,
    data: { suffix: ['telao'] },
    title: 'Telão ao vivo | RD Cronometragem',
  },
  { path: ':eventId', component: EventPage, title: 'Ao vivo | RD Cronometragem' },
  { path: ':eventId/telao', component: LiveBoard, title: 'Telão ao vivo | RD Cronometragem' },
] satisfies Routes;
