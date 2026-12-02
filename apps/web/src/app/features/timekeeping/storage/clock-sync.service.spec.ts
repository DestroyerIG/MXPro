import { TestBed } from '@angular/core/testing';
import Dexie from 'dexie';
import { ClockSync } from './clock-sync.service';
import { TimingStore } from './timing-store.service';
import { TIMING_DB_NAME } from './timing-db';

describe('ClockSync', () => {
  beforeEach(async () => {
    await Dexie.delete(TIMING_DB_NAME);
  });
  afterEach(async () => {
    TestBed.inject(TimingStore).close();
    await Dexie.delete(TIMING_DB_NAME);
  });

  it('sem amostra: não sincronizado e now() é o relógio local', () => {
    const c = TestBed.inject(ClockSync);
    expect(c.synced()).toBe(false);
    expect(c.offsetMs()).toBe(0);
    expect(Math.abs(c.now() - Date.now())).toBeLessThan(50);
    expect(Number.isInteger(c.now())).toBe(true);
  });

  it('offset = serverNow menos o ponto médio da ida e volta', () => {
    const c = TestBed.inject(ClockSync);
    c.record(1_000, 1_200, 5_100); // meio = 1100 → offset 4000
    expect(c.offsetMs()).toBe(4_000);
    expect(c.synced()).toBe(true);
    expect(Math.abs(c.now() - (Date.now() + 4_000))).toBeLessThan(50);
  });

  it('usa a amostra de menor ida e volta entre as 5 últimas', () => {
    const c = TestBed.inject(ClockSync);
    c.record(0, 100, 1_050); // rtt 100 → offset 1000
    c.record(0, 20, 1_020); // rtt 20 → offset 1010
    c.record(0, 400, 1_700); // rtt 400 → offset 1500
    expect(c.offsetMs()).toBe(1_010);
    c.record(0, 10, 2_005); // rtt 10 → offset 2000: vence
    expect(c.offsetMs()).toBe(2_000);
  });

  it('amostras antigas saem da janela de 5', () => {
    const c = TestBed.inject(ClockSync);
    c.record(0, 2, 501); // rtt 2, offset 500 (a melhor, mas vai sair da janela)
    for (let i = 0; i < 5; i++) c.record(0, 100, 150); // rtt 100, offset 100
    expect(c.offsetMs()).toBe(100);
  });

  it('depois de load() usa o offset salvo (recarregar offline)', async () => {
    const c1 = TestBed.inject(ClockSync);
    c1.record(0, 100, 7_050); // offset 7000
    await c1.saved(); // espera a gravação em meta('clock')
    TestBed.inject(TimingStore).close();
    TestBed.resetTestingModule();

    const c2 = TestBed.inject(ClockSync);
    expect(c2.synced()).toBe(false);
    await c2.load();
    expect(c2.offsetMs()).toBe(7_000);
    expect(c2.synced()).toBe(false); // offset restaurado não conta como sincronizado
    expect(Math.abs(c2.now() - (Date.now() + 7_000))).toBeLessThan(50);
    c2.record(0, 100, 7_050);
    expect(c2.synced()).toBe(true);
  });

  it('record com amostras de localNow() dá o offset esperado', () => {
    const c = TestBed.inject(ClockSync);
    const sent = c.localNow();
    const received = sent + 100;
    c.record(sent, received, sent + 50 + 3_000); // servidor 3 s à frente
    expect(c.offsetMs()).toBe(3_000);
    expect(Math.abs(c.now() - (c.localNow() + 3_000))).toBeLessThan(5);
  });

  describe('tablet dormiu (relógio monotônico parado)', () => {
    let mono = 0;
    let wall = 0;
    beforeEach(() => {
      mono = 10_000;
      wall = 1_800_000_000_000;
      vi.spyOn(performance, 'now').mockImplementation(() => mono);
      vi.spyOn(Date, 'now').mockImplementation(() => wall);
    });
    afterEach(() => vi.restoreAllMocks());

    it('o relógio monotônico parou 5 min: reancora no relógio do sistema e mantém o offset', () => {
      const c = TestBed.inject(ClockSync);
      const sent = c.localNow();
      c.record(sent, sent + 100, sent + 50 + 3_000); // servidor 3 s à frente
      expect(c.synced()).toBe(true);
      mono += 1_000;
      wall += 1_000;
      expect(c.now()).toBe(wall + 3_000);

      wall += 5 * 60_000; // dormiu: Date andou, performance.now() não
      expect(c.localNow()).toBe(wall);
      expect(c.now()).toBe(wall + 3_000);
      expect(c.synced()).toBe(false); // "Relógio não sincronizado" até a próxima resposta do servidor
      mono += 2_000;
      wall += 2_000;
      expect(c.localNow()).toBe(wall); // segue andando pelo monotônico a partir da nova âncora
    });

    it('depois de reancorar, amostras antigas saem e uma chamada que começou antes de dormir é ignorada', () => {
      const c = TestBed.inject(ClockSync);
      const t0 = c.localNow();
      c.record(t0, t0 + 2, t0 + 1 + 9_000); // offset 9 s, rtt 2 (a "melhor" de antes)
      const sentBeforeSleep = c.localNow();
      wall += 5 * 60_000;
      const received = c.localNow(); // reancorou aqui
      c.record(sentBeforeSleep, received, received + 4_000); // ida e volta atravessou o sono: inútil
      expect(c.synced()).toBe(false);
      const t1 = c.localNow();
      c.record(t1, t1 + 100, t1 + 50 + 1_000); // nova amostra, rtt 100 > 2, mas a de antes já saiu
      expect(c.offsetMs()).toBe(1_000);
      expect(c.synced()).toBe(true);
    });

    it('relógio do sistema atrasado 10 s (NTP/NITZ): não reancora, now() segue contínuo e só anda para a frente', () => {
      const c = TestBed.inject(ClockSync);
      const sent = c.localNow();
      c.record(sent, sent + 100, sent + 50 + 3_000); // servidor 3 s à frente
      mono += 1_000;
      wall += 1_000;
      const before = c.now();
      expect(before).toBe(wall + 3_000);

      wall -= 10_000; // o relógio do aparelho foi ajustado para trás; o monotônico não mexe
      const seen = [before];
      for (let i = 0; i < 5; i++) {
        mono += 200;
        wall += 200;
        seen.push(c.now());
      }
      expect(seen).toEqual([before, before + 200, before + 400, before + 600, before + 800, before + 1_000]);
      expect(c.synced()).toBe(true); // o offset continua valendo: nada mudou no relógio que usamos
      expect(c.offsetMs()).toBe(3_000);
    });

    it('diferença pequena (< 1 s) entre os relógios não reancora', () => {
      const c = TestBed.inject(ClockSync);
      const start = c.localNow();
      wall += 500;
      expect(c.localNow()).toBe(start);
    });
  });
});
