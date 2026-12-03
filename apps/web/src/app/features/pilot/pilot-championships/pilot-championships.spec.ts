import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { settle } from '../../organizer/events/events.testing';
import { PILOT_SUMMARY_URL, pilotStandingsUrl } from '../pilot-api';
import { categoryStandings, summaryDto } from '../pilot.testing';
import { PilotChampionships } from './pilot-championships';

describe('PilotChampionships (/piloto/campeonatos)', () => {
  async function setup(standings: object, status = 200) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    const http = TestBed.inject(HttpTestingController);
    await signInAs('PILOT');
    const fixture = TestBed.createComponent(PilotChampionships);
    fixture.detectChanges();
    await settle();
    http.expectOne(PILOT_SUMMARY_URL).flush(summaryDto());
    await settle();
    TestBed.tick();
    http.expectOne(pilotStandingsUrl('ch-2026', 'cat-mx1')).flush(standings, { status, statusText: status === 200 ? 'OK' : 'Erro' });
    await settle();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }
  const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('mostra a tabela e destaca a linha do próprio piloto', async () => {
    const el = await setup(categoryStandings());
    const rows = [...el.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0].classList.contains('is-me')).toBe(false);
    expect(rows[1].classList.contains('is-me')).toBe(true);
    expect(text(rows[1])).toContain('Rafael Menezes');
    expect(text(rows[0])).toContain('Ana L.');
    // etapa não realizada aparece com "–"; sem exportar nem regras
    expect(text(rows[0])).toContain('–');
    expect(el.querySelector('button')).toBeNull();
  });

  it('erro (ex.: NOT_IN_CHAMPIONSHIP): mostra a mensagem da API', async () => {
    const el = await setup({ code: 'NOT_IN_CHAMPIONSHIP', message: 'Você não disputa esta categoria neste campeonato.' }, 404);
    expect(text(el.querySelector('[role="alert"]'))).toContain('Você não disputa esta categoria neste campeonato.');
  });
});
