import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { HeatPackDto, TimekeepingHeatDto, TimingEventDto, TimingEventsPage, TimingSyncResponse } from '@mxpro/shared';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { SKIP_SESSION_EXPIRE } from '../../../core/auth/auth.interceptor';
import { ClockSync } from '../storage/clock-sync.service';

const BASE = '/api/timekeeping/heats';
/**
 * Sem resposta nesse tempo, desiste (TimeoutError). Sem isso, uma conexão pendurada (Wi-Fi do
 * autódromo que "aceita" e não responde) deixaria o envio preso para sempre e a tela mostrando ONLINE.
 */
export const TIMING_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Chamadas da cronometragem à API (§5.3 do design).
 *
 * Todas levam `SKIP_SESSION_EXPIRE`: um 401 aqui NÃO desloga nem leva ao login (a tela de pista não
 * pode sumir no meio da bateria); quem chama trata o erro. E toda resposta com `serverNow` alimenta o
 * relógio da pista, medindo envio e recebimento com o relógio local SEM correção (`localNow`).
 */
@Injectable({ providedIn: 'root' })
export class TimingApi {
  private readonly http = inject(HttpClient);
  private readonly clock = inject(ClockSync);
  private readonly context = () => new HttpContext().set(SKIP_SESSION_EXPIRE, true);

  /** Lista das baterias (sem `serverNow`: não mede o relógio). */
  listHeats(): Promise<TimekeepingHeatDto[]> {
    return firstValueFrom(this.http.get<TimekeepingHeatDto[]>(BASE, { context: this.context() }).pipe(timeout(TIMING_REQUEST_TIMEOUT_MS)));
  }

  getPack(heatId: string): Promise<HeatPackDto> {
    return this.timed(this.http.get<HeatPackDto>(`${BASE}/${heatId}`, { context: this.context() }));
  }

  /** Envia um lote. Só o contrato da API sobe (sem `syncState`/`origin` do aparelho). */
  sendBatch(heatId: string, events: readonly TimingEventDto[]): Promise<TimingSyncResponse> {
    const body = { events: events.map(toDto) };
    return this.timed(this.http.post<TimingSyncResponse>(`${BASE}/${heatId}/events`, body, { context: this.context() }));
  }

  /** Eventos da bateria recebidos depois do cursor (`null` = desde o começo). */
  eventsSince(heatId: string, cursor: string | null): Promise<TimingEventsPage> {
    const params = cursor ? new HttpParams().set('since', cursor) : undefined;
    return this.timed(this.http.get<TimingEventsPage>(`${BASE}/${heatId}/events`, { params, context: this.context() }));
  }

  private async timed<T extends { serverNow: number }>(request: Observable<T>): Promise<T> {
    const sentAt = this.clock.localNow();
    const response = await firstValueFrom(request.pipe(timeout(TIMING_REQUEST_TIMEOUT_MS)));
    this.clock.record(sentAt, this.clock.localNow(), response.serverNow);
    return response;
  }
}

/** Copia só os campos do contrato (o servidor ignoraria o resto, mas não há por que enviar). */
export function toDto(e: TimingEventDto): TimingEventDto {
  return {
    id: e.id,
    heatId: e.heatId,
    registrationId: e.registrationId,
    type: e.type,
    deviceTimestamp: e.deviceTimestamp,
    source: e.source,
    deviceId: e.deviceId,
    createdById: e.createdById,
    payload: e.payload,
  };
}
