import { type HeatEntry, type TimingEvent, type TimingEventType } from './timing.model';
import { DEFAULT_DUPLICATE_WINDOW_MS, isFinished, lastUndoable, probableDuplicates, recentPasses, summarizePilots } from './timing-log';

const START = 1_000_000;
const entries: HeatEntry[] = [
  { key: 'r27', registrationId: 'r27', raceNumber: '27', pilotName: 'Rafael Menezes', eventCategoryId: 'c1', provisional: false },
  { key: 'r14', registrationId: 'r14', raceNumber: '14', pilotName: 'Bruno Tavares', eventCategoryId: 'c1', provisional: false },
];

let seq = 0;
function ev(
  type: TimingEventType,
  registrationId: string | null,
  at: number,
  payload: TimingEvent['payload'] = {},
  origin: TimingEvent['origin'] = 'LOCAL',
): TimingEvent {
  return {
    id: `e${++seq}`, heatId: 'h1', registrationId, type, deviceTimestamp: START + at,
    source: 'MANUAL', deviceId: 'd1', createdById: 'u1', payload, syncState: 'PENDING', origin,
  };
}
const undo = (target: TimingEvent, at: number) => ev('UNDO', target.registrationId, at, { undoneEventId: target.id });

describe('summarizePilots', () => {
  it('sem eventos: 0 voltas e sem tempo', () => {
    const [p] = summarizePilots(entries, [], START);
    expect(p).toMatchObject({ laps: 0, lastLapMs: null, bestLapMs: null, penaltyMs: 0, disqualified: false });
  });

  it('conta voltas e calcula tempo de volta pela diferença entre passagens (1ª volta desde a largada)', () => {
    const events = [ev('LAP_PASS', 'r27', 75_000), ev('LAP_PASS', 'r27', 147_431)];
    const [p] = summarizePilots(entries, events, START);
    expect(p).toMatchObject({ laps: 2, lastLapMs: 72_431, bestLapMs: 72_431 });
  });

  it('ordena por horário do toque, mesmo que os eventos cheguem fora de ordem (vários aparelhos)', () => {
    const events = [ev('LAP_PASS', 'r27', 147_431), ev('LAP_PASS', 'r27', 75_000)];
    expect(summarizePilots(entries, events, START)[0].lastLapMs).toBe(72_431);
  });

  it('volta desfeita não conta, e o evento original continua na lista (nada é apagado)', () => {
    const lap1 = ev('LAP_PASS', 'r27', 75_000);
    const lap2 = ev('LAP_PASS', 'r27', 80_000); // toque errado
    const events = [lap1, lap2, undo(lap2, 81_000)];
    expect(summarizePilots(entries, events, START)[0]).toMatchObject({ laps: 1, lastLapMs: 75_000 });
    expect(events).toHaveLength(3);
  });

  it('soma penalidades e marca desclassificação, só do piloto certo', () => {
    const events = [
      ev('PENALTY', 'r27', 10_000, { penaltyMs: 10_000 }),
      ev('PENALTY', 'r27', 20_000, { penaltyMs: 10_000 }),
      ev('DSQ', 'r14', 30_000),
    ];
    const [a, b] = summarizePilots(entries, events, START);
    expect(a).toMatchObject({ penaltyMs: 20_000, disqualified: false });
    expect(b).toMatchObject({ penaltyMs: 0, disqualified: true });
  });

  it('desclassificação desfeita volta ao normal', () => {
    const dsq = ev('DSQ', 'r14', 30_000);
    expect(summarizePilots(entries, [dsq, undo(dsq, 31_000)], START)[1].disqualified).toBe(false);
  });
});

describe('piloto fora da lista (cartão provisório)', () => {
  const offList: HeatEntry = { key: '#77', registrationId: null, raceNumber: '77', pilotName: 'Fora da lista', eventCategoryId: null, provisional: true };

  it('as passagens sem inscrição contam no cartão do número digitado', () => {
    const events = [ev('LAP_PASS', null, 75_000, { raceNumber: '77' }), ev('LAP_PASS', null, 150_000, { raceNumber: '77' })];
    const [p] = summarizePilots([offList], events, START);
    expect(p).toMatchObject({ laps: 2, lastLapMs: 75_000 });
  });
});

describe('recentPasses', () => {
  it('lista as passagens mais recentes primeiro, com nº da volta e tempo', () => {
    const events = [ev('LAP_PASS', 'r27', 75_000), ev('LAP_PASS', 'r14', 76_000), ev('LAP_PASS', 'r27', 147_431)];
    expect(recentPasses(entries, events, START, 10)).toEqual([
      expect.objectContaining({ raceNumber: '27', lap: 2, lapMs: 72_431 }),
      expect.objectContaining({ raceNumber: '14', lap: 1, lapMs: 76_000 }),
      expect.objectContaining({ raceNumber: '27', lap: 1, lapMs: 75_000 }),
    ]);
  });

  it('sem cartão para a chave, usa o nº gravado no próprio evento (nunca "?" se ele existe)', () => {
    const events = [ev('LAP_PASS', 'r99', 75_000, { raceNumber: '99' })];
    expect(recentPasses(entries, events, START, 10)[0]).toMatchObject({ raceNumber: '99', lap: 1 });
  });

  it('nº repetido na bateria (pilotos diferentes): vem o primeiro nome junto', () => {
    const twins: HeatEntry[] = [...entries, { key: 'r27b', registrationId: 'r27b', raceNumber: '27', pilotName: 'Ana Souza', eventCategoryId: 'c1', provisional: false }];
    const events = [ev('LAP_PASS', 'r27', 75_000), ev('LAP_PASS', 'r27b', 76_000), ev('LAP_PASS', 'r14', 77_000)];
    expect(recentPasses(twins, events, START, 10).map((p) => p.raceNumber)).toEqual(['14', '27 Ana', '27 Rafael']);
  });

  it('respeita o limite', () => {
    const events = [1, 2, 3].map((i) => ev('LAP_PASS', 'r27', i * 70_000));
    expect(recentPasses(entries, events, START, 2)).toHaveLength(2);
  });
});

describe('lastUndoable', () => {
  it('é a última ação registrada neste log que ainda vale', () => {
    const a = ev('LAP_PASS', 'r27', 75_000);
    const b = ev('PENALTY', 'r14', 76_000, { penaltyMs: 10_000 });
    expect(lastUndoable([a, b])?.id).toBe(b.id);
    expect(lastUndoable([a, b, undo(b, 77_000)])?.id).toBe(a.id);
  });

  it('ignora eventos de outro aparelho (REMOTE)', () => {
    const mine = ev('LAP_PASS', 'r27', 75_000);
    const theirs = ev('LAP_PASS', 'r14', 76_000, {}, 'REMOTE');
    expect(lastUndoable([mine, theirs])?.id).toBe(mine.id);
  });

  it('a largada só é desfazível sem passagem válida', () => {
    const start = ev('HEAT_START', null, 0, { configVersionIds: [] });
    const lap = ev('LAP_PASS', 'r27', 75_000);
    expect(lastUndoable([start])?.id).toBe(start.id);
    expect(lastUndoable([start, lap, undo(lap, 76_000)])?.id).toBe(start.id);
    expect(lastUndoable([start, ev('LAP_PASS', 'r14', 75_000, {}, 'REMOTE')])).toBeUndefined();
  });

  it('não há o que desfazer em log vazio ou só com desfeitos', () => {
    const a = ev('LAP_PASS', 'r27', 75_000);
    expect(lastUndoable([])).toBeUndefined();
    expect(lastUndoable([a, undo(a, 76_000)])).toBeUndefined();
  });
});

describe('isFinished', () => {
  it('fica verdadeiro com a bandeirada e volta a falso se ela for desfeita', () => {
    const flag = ev('FINISH_FLAG', null, 600_000);
    expect(isFinished([flag])).toBe(true);
    expect(isFinished([flag, undo(flag, 601_000)])).toBe(false);
  });
});

describe('probableDuplicates (dois aparelhos na mesma bateria)', () => {
  const MIN_LAP = 45_000;
  const minLapMsOf = () => MIN_LAP;
  const onDevice = (e: TimingEvent, deviceId: string, origin: TimingEvent['origin'] = 'LOCAL') => ({ ...e, deviceId, origin });

  it('sinaliza a 2ª passagem do mesmo piloto vinda de OUTRO aparelho a 2 s da 1ª', () => {
    const first = onDevice(ev('LAP_PASS', 'r27', 60_000), 'tablet-a');
    const second = onDevice(ev('LAP_PASS', 'r27', 62_000), 'tablet-b', 'REMOTE');
    expect(probableDuplicates(entries, [first, second], minLapMsOf)).toEqual(new Set([second.id]));
  });

  it('não sinaliza duas passagens do MESMO aparelho (o aviso de volta mínima da tela já cobre)', () => {
    const first = onDevice(ev('LAP_PASS', 'r27', 60_000), 'tablet-a');
    const second = onDevice(ev('LAP_PASS', 'r27', 62_000), 'tablet-a');
    expect(probableDuplicates(entries, [first, second], minLapMsOf).size).toBe(0);
  });

  it('não sinaliza aparelhos diferentes com intervalo de volta normal, nem pilotos diferentes', () => {
    const a = onDevice(ev('LAP_PASS', 'r27', 60_000), 'tablet-a');
    const b = onDevice(ev('LAP_PASS', 'r27', 60_000 + MIN_LAP), 'tablet-b');
    const c = onDevice(ev('LAP_PASS', 'r14', 61_000), 'tablet-b');
    expect(probableDuplicates(entries, [a, b, c], minLapMsOf).size).toBe(0);
  });

  it('categoria sem volta mínima (0 ou ausente): janela padrão de 10 s', () => {
    expect(DEFAULT_DUPLICATE_WINDOW_MS).toBe(10_000);
    const first = onDevice(ev('LAP_PASS', 'r27', 60_000), 'tablet-a');
    const near = onDevice(ev('LAP_PASS', 'r27', 65_000), 'tablet-b', 'REMOTE');
    expect(probableDuplicates(entries, [first, near], () => 0)).toEqual(new Set([near.id]));
    expect(probableDuplicates(entries, [first, near], () => undefined)).toEqual(new Set([near.id]));

    const far = onDevice(ev('LAP_PASS', 'r27', 72_000), 'tablet-b', 'REMOTE');
    expect(probableDuplicates(entries, [first, far], () => 0).size).toBe(0);
  });

  it('passagem desfeita não conta', () => {
    const first = onDevice(ev('LAP_PASS', 'r27', 60_000), 'tablet-a');
    const second = onDevice(ev('LAP_PASS', 'r27', 62_000), 'tablet-b', 'REMOTE');
    const undone = onDevice(undo(second, 63_000), 'tablet-b', 'REMOTE');
    expect(probableDuplicates(entries, [first, second, undone], minLapMsOf).size).toBe(0);
  });
});

describe('eventos do painel (LINK e correções)', () => {
  it('um LINK no log não conta como volta nem quebra o cartão', () => {
    const lap1 = ev('LAP_PASS', 'r27', 75_000);
    const link = ev('LINK', 'r27', 90_000, { linkedEventIds: ['outro'], reason: 'Era o 27' }, 'REMOTE');
    const [p] = summarizePilots(entries, [lap1, link], START);
    expect(p).toMatchObject({ laps: 1, lastLapMs: 75_000 });
    expect(recentPasses(entries, [lap1, link], START, 10)).toHaveLength(1);
  });

  it('PENALTY lançada pelo painel soma no piloto', () => {
    const pen = { ...ev('PENALTY', 'r14', 80_000, { penaltyMs: 5_000 }, 'REMOTE'), deviceId: 'painel' };
    const [, b] = summarizePilots(entries, [pen], START);
    expect(b.penaltyMs).toBe(5_000);
  });
});
