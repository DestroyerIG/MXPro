import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { GridPositionDto, HeatGridDto } from '@mxpro/shared';
import { provideTestHttp, signInAs } from '../../../../core/auth/session.testing';
import { heatGridUrl } from '../events-api';
import { settle } from '../events.testing';
import { HeatGrid } from './heat-grid';

const EVENT = 'ev-1';
const HEAT = 'heat-1';
const URL = heatGridUrl(EVENT, HEAT);

const pilot = (position: number, raceNumber: string, patch: Partial<GridPositionDto> = {}): GridPositionDto => ({
  position,
  registrationId: `r${raceNumber}`,
  raceNumber,
  pilotName: `Piloto ${raceNumber}`,
  categoryName: 'MX2',
  inspectionStatus: 'APPROVED',
  active: true,
  ...patch,
});

function grid(patch: Partial<HeatGridDto> = {}): HeatGridDto {
  return {
    heat: { id: HEAT, name: 'Bateria 1', scheduledAt: '2027-03-13T12:40:00.000Z', status: 'SCHEDULED', categoryNames: ['MX2'] },
    eventName: 'Copa Verão de Motocross - Etapa 2',
    timeZone: 'America/Sao_Paulo',
    method: 'GRID_DRAW',
    methodProblem: null,
    generated: null,
    positions: [],
    missing: [
      { registrationId: 'r27', raceNumber: '27', pilotName: 'Rafael Menezes', categoryName: 'MX2', inspectionStatus: 'APPROVED' },
      { registrationId: 'r19', raceNumber: '19', pilotName: 'Henrique Leal', categoryName: 'MX2', inspectionStatus: 'PENDING' },
    ],
    stale: false,
    paidCount: 2,
    canGenerate: true,
    ...patch,
  };
}

const GENERATED: HeatGridDto = grid({
  generated: { method: 'GRID_DRAW', generatedAt: '2027-03-13T11:00:00.000Z', generatedBy: { id: 'u', name: 'Paulo Ribeiro' }, seed: 123456 },
  positions: [pilot(1, '19', { pilotName: 'Henrique Leal', inspectionStatus: 'PENDING' }), pilot(2, '27', { pilotName: 'Rafael Menezes' })],
  missing: [],
});

describe('HeatGrid (grid de largada da bateria)', () => {
  let http: HttpTestingController;
  let el: HTMLElement;

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function setup(response: HeatGridDto) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('SECRETARY');
    const fixture = TestBed.createComponent(HeatGrid);
    fixture.componentRef.setInput('id', EVENT);
    fixture.componentRef.setInput('heatId', HEAT);
    fixture.detectChanges();
    await settle();
    http.expectOne(URL).flush(response);
    await settle();
    await fixture.whenStable();
    el = fixture.nativeElement as HTMLElement;
    return fixture;
  }
  const button = (text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  /** Pedaços de texto da linha separados por espaço (na tela são blocos separados). */
  const words = (n: Node): string[] => (n.nodeType === Node.TEXT_NODE ? [n.textContent!.trim()].filter(Boolean) : [...n.childNodes].flatMap(words));
  const order = () => [...el.querySelectorAll('ol li')].map((li) => words(li).join(' '));

  it('sem grid: mostra a regra e quantos pagos entram; "Gerar grid" gera e mostra a ordem', async () => {
    const fixture = await setup(grid());
    expect(el.querySelector('h1')?.textContent).toContain('Grid de largada - MX2 - Bateria 1');
    expect(el.textContent).toContain('Regra de largada: Grid por sorteio');
    expect(el.textContent).toContain('2 pilotos pagos entram no grid');
    expect(el.textContent).toContain('Sem grid (opcional)');
    button('Gerar grid')!.click();
    await settle();
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('POST');
    req.flush(GENERATED);
    await settle();
    await fixture.whenStable();
    expect(order()[0]).toContain('1º 19 Henrique Leal MX2 Sem vistoria');
    expect(order()[1]).toBe('2º 27 Rafael Menezes MX2');
    expect(el.textContent).toContain('Sorteio nº 123456');
    expect(el.textContent).toContain('Pronta');
    expect(el.textContent).toContain('1 piloto ainda sem vistoria aprovada');
  });

  it('com grid: sortear de novo pede confirmação antes', async () => {
    const fixture = await setup(GENERATED);
    button('Sortear de novo')!.click();
    await fixture.whenStable();
    expect(el.querySelector('dialog')!.open).toBe(true);
    http.expectNone(URL);
    [...el.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent?.trim() === 'Gerar de novo')!.click();
    await settle();
    expect(http.expectOne(URL).request.method).toBe('POST');
  });

  it('desatualizado: lista quem pagou depois e marca quem saiu', async () => {
    await setup({
      ...GENERATED,
      stale: true,
      positions: [pilot(1, '19'), pilot(2, '27', { active: false })],
      missing: [{ registrationId: 'r88', raceNumber: '88', pilotName: 'Lucas Andrade', categoryName: 'MX2', inspectionStatus: 'PENDING' }],
    });
    expect(el.textContent).toContain('Grid desatualizado');
    expect(el.textContent).toContain('1 piloto pagou depois que o grid foi gerado');
    expect(el.textContent).toContain('nº 88 Lucas Andrade.');
    expect(order()[1]).toContain('Saiu da bateria');
  });

  it('regras diferentes entre categorias: explica e não oferece gerar', async () => {
    await setup(grid({ method: null, methodProblem: 'As categorias desta bateria têm regras de largada diferentes.' }));
    expect(el.textContent).toContain('regras de largada diferentes');
    expect(button('Gerar grid')).toBeUndefined();
  });

  it('bateria já largou: só consulta', async () => {
    await setup({ ...GENERATED, canGenerate: false, heat: { ...GENERATED.heat, status: 'IN_PROGRESS' } });
    expect(button('Sortear de novo')).toBeUndefined();
    expect(el.textContent).toContain('Bateria em prova: o grid não muda mais.');
  });

  it('erro da API ao gerar aparece na tela', async () => {
    const fixture = await setup(grid());
    button('Gerar grid')!.click();
    await settle();
    http.expectOne(URL).flush({ code: 'NO_PAID_ENTRIES', message: 'Nenhum inscrito pago nas categorias desta bateria ainda.' }, { status: 409, statusText: 'Conflict' });
    await settle();
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Nenhum inscrito pago');
  });
});
