import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DEFAULT_TIME_ZONE, type TimekeepingHeatDto } from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { formatEventDayTime } from '../../../shared/format/date-time';
import { Button } from '../../../shared/ui/button/button';
import { StatusBadge, type StatusTone } from '../../../shared/ui/status-badge/status-badge';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { TimingStore } from '../storage/timing-store.service';
import type { StoredHeatPack } from '../storage/timing-db';
import { TimingApi } from '../sync/timing-api.service';

type RowState = 'LOADING' | 'READY' | 'GRID_PENDING' | 'RULES_PENDING' | 'NO_DATA';

interface HeatRow {
  heat: TimekeepingHeatDto;
  state: RowState;
  /** Quando o pacote salvo no aparelho foi baixado (null = nunca). */
  downloadedAt: number | null;
  /** Tem pacote salvo, mas a atualização desta vez falhou (a tela segue usando o salvo). */
  refreshFailed: boolean;
  /** Lançamentos desta bateria ainda não enviados (0 = nenhum). */
  pending: number;
}

const STATE_VIEW: Record<RowState, { label: string; tone: StatusTone }> = {
  LOADING: { label: 'Baixando...', tone: 'idle' },
  READY: { label: 'Pronta para offline', tone: 'ok' },
  GRID_PENDING: { label: 'Grid pendente', tone: 'warn' },
  RULES_PENDING: { label: 'Regras pendentes', tone: 'warn' },
  NO_DATA: { label: 'Sem dados offline', tone: 'danger' },
};

/**
 * Escolha da bateria (docs/superpowers/specs/2026-12-01-cronometragem-offline-design.md §5.5).
 *
 * Online: lista as baterias da API e baixa o pacote offline de cada uma que já tem grid, guardando no
 * IndexedDB. Offline (ou API fora do ar): lista só o que já está salvo no aparelho.
 * Uma bateria que não pode ser baixada (grid/regras pendentes, erro) mostra o motivo e NÃO atrapalha as outras.
 */
@Component({
  selector: 'app-heat-picker',
  imports: [Button, StatusBadge, RouterLink, NgTemplateOutlet],
  templateUrl: './heat-picker.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeatPicker {
  private readonly api = inject(TimingApi);
  private readonly store = inject(TimingStore);
  private readonly connectivity = inject(ConnectivityService);
  protected readonly auth = inject(SessionService);
  private readonly toasts = inject(ToastService);

  protected readonly rows = signal<readonly HeatRow[]>([]);
  protected readonly loading = signal(true);
  /** Aviso de topo: sem conexão, ou sessão expirada. `null` = tudo normal. */
  protected readonly notice = signal<'OFFLINE' | 'SESSION_EXPIRED' | null>(null);

  constructor() {
    // Conceito: o construtor só dispara o carregamento; o que muda na tela são signals, e o
    // OnPush atualiza sozinho quando eles mudam. (Alternativa: `resource()`, que também expõe
    // loading/erro, mas aqui são várias chamadas com falha independente por bateria.)
    void this.load();
  }

  /** Texto e cor do selo (o `let-row` do template é `any`, então a tipagem fica aqui). */
  protected viewOf(state: RowState) {
    return STATE_VIEW[state];
  }

  /**
   * "13/03 12:00" no fuso do evento. Não usa o DatePipe: ele ignora nomes de fuso ("America/Sao_Paulo") e cairia
   * no fuso do aparelho. A lista da API não traz o fuso do evento; o pacote salvo traz, e é usado quando existe.
   */
  protected dayTime(instant: number | string, heat: TimekeepingHeatDto & { timeZone?: string }): string {
    return formatEventDayTime(instant, heat.timeZone ?? DEFAULT_TIME_ZONE);
  }

  protected reload(): Promise<void> {
    return this.load();
  }

  /**
   * Sair: com lançamentos DESTE usuário ainda não enviados, não sai (só sobem com ele entrado; mesma regra da
   * tela de pista). Pendentes de outra pessoa não bloqueiam. IndexedDB ilegível: não há como saber, então sai.
   */
  protected async requestLogout(): Promise<void> {
    const userId = this.auth.user()?.id;
    let pending = 0;
    try {
      pending = (await this.store.allPending()).filter((e) => e.createdById === userId).length;
    } catch {
      /* sem leitura local */
    }
    if (pending > 0) {
      this.toasts.show(
        `Há ${pending} ${pending === 1 ? 'lançamento ainda não enviado' : 'lançamentos ainda não enviados'}. Abra a bateria e espere a sincronização antes de sair.`,
        { tone: 'warn' },
      );
      return;
    }
    await this.auth.logout();
  }

  /** Sessão expirada: esquece o usuário guardado e vai ao login (senão o login mandaria de volta para cá). */
  protected reauthenticate(): void {
    void this.auth.reauthenticate('/cronometragem');
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.notice.set(null);
    void this.requestPersistence();
    const saved = new Map((await this.savedPacks()).map((p) => [p.heatId, p]));

    let heats: TimekeepingHeatDto[];
    if (!this.connectivity.networkAvailable()) {
      return this.showOffline(saved, (await this.pendingByHeat()) ?? new Map());
    }
    try {
      heats = await this.api.listHeats();
    } catch (err) {
      // 401 não é "sem internet": a fila e os pacotes seguem intactos, mas é preciso entrar de novo.
      if (err instanceof HttpErrorResponse && err.status === 401) this.notice.set('SESSION_EXPIRED');
      return this.showOffline(saved, (await this.pendingByHeat()) ?? new Map(), this.notice() ?? 'OFFLINE');
    }

    const pendingRead = await this.pendingByHeat();
    const pending = pendingRead ?? new Map<string, number>();
    const listed = new Set(heats.map((h) => h.id));
    // A API só lista eventos que não acabaram. Um pacote salvo que sumiu da lista (tablet ficou
    // offline e voltou no dia seguinte) segue na tela SE ainda tem pendentes: é por ele que se abre a pista e
    // se envia a fila. Sem pendentes, não serve para mais nada: o pacote sai do aparelho (senão acumula).
    // Só o pacote: os eventos de tempo do aparelho nunca são apagados.
    // Se a leitura dos pendentes falhou, não dá para saber quem tem fila: nada é apagado e todos seguem na tela.
    const unlisted = [...saved.values()].filter((p) => !listed.has(p.heatId));
    const keep = (p: StoredHeatPack) => pendingRead === null || (pending.get(p.heatId) ?? 0) > 0;
    const orphans = unlisted.filter(keep).map((p) => this.savedRow(p, pending));
    void this.prunePacks(unlisted.filter((p) => !keep(p)).map((p) => p.heatId));
    this.rows.set([...heats.map((heat) => this.initialRow(heat, saved.get(heat.id), pending)), ...this.sorted(orphans)]);
    // Em paralelo: uma bateria lenta ou com erro não segura as outras.
    await Promise.all(heats.map((heat) => this.download(heat, saved.get(heat.id))));
    this.loading.set(false);
  }

  /** Apaga pacotes que não servem mais. Falha ao apagar não atrapalha a lista (tenta de novo na próxima vez). */
  private async prunePacks(heatIds: string[]): Promise<void> {
    for (const heatId of heatIds) await this.store.deletePack(heatId).catch(() => undefined);
  }

  private initialRow(heat: TimekeepingHeatDto, saved: StoredHeatPack | undefined, pending: Map<string, number>): HeatRow {
    const base = { heat, downloadedAt: saved?.downloadedAt ?? null, refreshFailed: false, pending: pending.get(heat.id) ?? 0 };
    if (!heat.gridReady) return { ...base, state: saved ? 'READY' : 'GRID_PENDING' };
    return { ...base, state: saved ? 'READY' : 'LOADING' };
  }

  private savedRow(p: StoredHeatPack, pending: Map<string, number>): HeatRow {
    return { heat: p.heat, state: 'READY', downloadedAt: p.downloadedAt, refreshFailed: false, pending: pending.get(p.heatId) ?? 0 };
  }

  private sorted(rows: HeatRow[]): HeatRow[] {
    return rows.sort((a, b) => (a.heat.scheduledAt ?? '').localeCompare(b.heat.scheduledAt ?? '') || a.heat.name.localeCompare(b.heat.name));
  }

  /**
   * Quantos lançamentos pendentes há por bateria. `null` = a leitura local falhou: a tela só não mostra a
   * contagem, mas a limpeza de pacotes NÃO pode tratar isso como "zero pendentes".
   */
  private async pendingByHeat(): Promise<Map<string, number> | null> {
    const counts = new Map<string, number>();
    try {
      for (const e of await this.store.allPending()) counts.set(e.heatId, (counts.get(e.heatId) ?? 0) + 1);
    } catch {
      return null;
    }
    return counts;
  }

  private async download(heat: TimekeepingHeatDto, saved: StoredHeatPack | undefined): Promise<void> {
    // Sem grid a API recusaria o pacote (409): nem pergunta.
    if (!heat.gridReady) return;
    try {
      const pack = await this.api.getPack(heat.id);
      await this.store.savePack(pack);
      const stored = await this.store.getPack(heat.id);
      this.patch(heat.id, { state: 'READY', downloadedAt: stored?.downloadedAt ?? Date.now(), refreshFailed: false });
    } catch (err) {
      const code = err instanceof HttpErrorResponse ? (err.error as { code?: string } | null)?.code : undefined;
      if (saved) {
        // O pacote salvo continua valendo: só avisa que não atualizou.
        this.patch(heat.id, { state: 'READY', refreshFailed: true });
      } else if (code === 'GRID_PENDING' || code === 'RULES_PENDING') {
        this.patch(heat.id, { state: code });
      } else {
        this.patch(heat.id, { state: 'NO_DATA' });
      }
    }
  }

  private patch(heatId: string, change: Partial<HeatRow>): void {
    this.rows.update((rows) => rows.map((r) => (r.heat.id === heatId ? { ...r, ...change } : r)));
  }

  private showOffline(saved: Map<string, StoredHeatPack>, pending: Map<string, number>, notice: 'OFFLINE' | 'SESSION_EXPIRED' = 'OFFLINE'): void {
    this.notice.set(notice);
    this.rows.set(this.sorted([...saved.values()].map((p) => this.savedRow(p, pending))));
    this.loading.set(false);
  }

  private async savedPacks(): Promise<StoredHeatPack[]> {
    try {
      return await this.store.listPacks();
    } catch {
      return []; // IndexedDB indisponível: segue só com a rede
    }
  }

  /**
   * Pede ao navegador para não apagar os dados do aparelho (fila de lançamentos e pacotes) quando
   * faltar espaço. Nem todo navegador oferece; sem suporte, só segue.
   */
  private async requestPersistence(): Promise<void> {
    try {
      await navigator.storage?.persist?.();
    } catch {
      /* sem suporte ou recusado: nada a fazer */
    }
  }
}
