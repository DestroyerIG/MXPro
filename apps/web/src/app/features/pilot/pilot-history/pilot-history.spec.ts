import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { settle } from '../../organizer/events/events.testing';
import { PILOT_HISTORY_URL } from '../pilot-api';
import { historyItem } from '../pilot.testing';
import { PilotHistory } from './pilot-history';

describe('PilotHistory (/piloto/historico)', () => {
  async function setup(reply: object, status = 200) {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    const http = TestBed.inject(HttpTestingController);
    await signInAs('PILOT');
    const fixture = TestBed.createComponent(PilotHistory);
    fixture.detectChanges();
    await settle();
    http.expectOne(PILOT_HISTORY_URL).flush(reply, { status, statusText: status === 200 ? 'OK' : 'Erro' });
    await settle();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }
  const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('lista na ordem da API, com baterias e link do PDF oficial em nova aba', async () => {
    const el = await setup([
      historyItem({ eventId: 'ev-2', eventName: 'Etapa 2', officialPdfUrl: '/api/public/live/events/ev-2/official/cat-mx1/2027-02-20.pdf' }),
      historyItem(),
    ]);
    const items = [...el.querySelectorAll('li')];
    expect(items.map((li) => text(li.querySelector('p.font-bold')))).toEqual(['Etapa 2', 'Copa Verão - Etapa 1']);
    expect(text(items[1])).toContain('16/01/2027 · MX1');
    expect(text(items[1])).toContain('2º47 pts');
    expect(text(items[1])).toContain('B1 2º · 22 pts');
    expect(text(items[1])).toContain('B2 1º · 25 pts');
    const pdf = items[0].querySelector('a')!;
    expect(text(pdf)).toBe('PDF oficial');
    expect(pdf.getAttribute('href')).toBe('/api/public/live/events/ev-2/official/cat-mx1/2027-02-20.pdf');
    expect(pdf.getAttribute('target')).toBe('_blank');
  });

  it('vazio: explica quando os resultados aparecem', async () => {
    const el = await setup([]);
    expect(text(el)).toBe('Seus resultados aparecem aqui depois que a prova for oficializada.');
  });

  it('erro: mostra a mensagem da API', async () => {
    const el = await setup({ code: 'X', message: 'Falha ao ler o histórico.' }, 409);
    expect(text(el.querySelector('[role="alert"]'))).toContain('Falha ao ler o histórico.');
  });
});
