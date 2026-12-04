import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { settle } from '../../organizer/events/events.testing';
import { PILOT_SUMMARY_URL } from '../pilot-api';
import { summaryDto } from '../pilot.testing';
import { PilotSummary } from './pilot-summary';

describe('PilotSummary (/piloto)', () => {
  async function setup(reply: object, status = 200) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    const http = TestBed.inject(HttpTestingController);
    await signInAs('PILOT');
    const fixture = TestBed.createComponent(PilotSummary);
    fixture.detectChanges();
    await settle();
    http.expectOne(PILOT_SUMMARY_URL).flush(reply, { status, statusText: status === 200 ? 'OK' : 'Erro' });
    await settle();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }
  const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const link = (el: HTMLElement, label: string) => [...el.querySelectorAll('a')].find((a) => text(a) === label);

  it('mostra os números, o campeonato com posição e o botão Inscrever-se apontando para a inscrição', async () => {
    const el = await setup(summaryDto());
    const tiles = [...el.querySelectorAll('ui-stat-tile')].map(text);
    expect(tiles).toEqual(['Etapas3', 'Vitórias2', 'Pódios4', 'Melhor dia1º']);
    expect(text(el)).toContain('Copa Verão 2026 — MX12º · 87 pts');
    expect(link(el, 'Ver ranking')?.getAttribute('href')).toBe('/piloto/campeonatos?campeonato=ch-2026&categoria=cat-mx1');
    expect(link(el, 'Inscrever-se')?.getAttribute('href')).toBe('/inscricao/ev-3');
  });

  it('campeonato sem pontos ainda (position null): mostra "Sem pontos ainda" e mantém o link do ranking', async () => {
    const base = summaryDto();
    const el = await setup(summaryDto({ championships: [{ ...base.championships[0], position: null, total: 0 }] }));
    expect(text(el)).toContain('Sem pontos ainda');
    expect(link(el, 'Ver ranking')).toBeDefined();
  });

  it('já inscrito: mostra "Inscrito" com link para a inscrição e some o botão', async () => {
    const base = summaryDto();
    const el = await setup(summaryDto({ nextStage: { ...base.nextStage!, registrationId: 'reg-9' } }));
    expect(text(el)).toContain('Inscrito');
    expect(link(el, 'Inscrever-se')).toBeUndefined();
    expect(link(el, 'Ver inscrição')?.getAttribute('href')).toBe('/minhas-inscricoes/reg-9');
  });

  it('sem próxima etapa: "Nenhuma etapa agendada."; sem melhor dia, traço', async () => {
    const el = await setup(summaryDto({ nextStage: null, bestDayPosition: null }));
    expect(text(el)).toContain('Nenhuma etapa agendada.');
    expect([...el.querySelectorAll('ui-stat-tile')].map(text)[3]).toBe('Melhor dia—');
  });

  it('erro: mostra a mensagem da API', async () => {
    const el = await setup({ code: 'X', message: 'Não foi possível carregar o resumo.' }, 409);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível carregar o resumo.');
  });
});
