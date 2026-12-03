import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
// `import type`: só os tipos. O pacote compartilhado traz o Zod, que não pode entrar no bundle leve do ao vivo.
import type { LiveDayDto, LiveEventDto, LiveHeatDto } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';

export const LIVE_API_URL = '/api/public/live';

const segment = encodeURIComponent;

/**
 * PDF do resultado oficial vigente da categoria (`categoryId` do catálogo) no dia (AAAA-MM-DD); 404 se não
 * estiver oficial. Rota pública: a página usa num `<a href download>` comum, sem passar pelo HttpClient.
 */
export function officialPdfUrl(eventId: string, categoryId: string, day: string): string {
  return `${LIVE_API_URL}/events/${segment(eventId)}/official/${segment(categoryId)}/${segment(day)}.pdf`;
}

/** Rotas públicas (sem login, só leitura) do resultado ao vivo (spec §5.3). */
@Injectable({ providedIn: 'root' })
export class LiveApi {
  private readonly http = inject(HttpClient);

  /** Evento publicado mais próximo de hoje (`null` quando não há nenhum). */
  async current(): Promise<string | null> {
    const res = await firstValueFrom(this.http.get<{ eventId: string | null }>(`${LIVE_API_URL}/current`));
    return res.eventId;
  }
  event(eventId: string): Promise<LiveEventDto> {
    return firstValueFrom(this.http.get<LiveEventDto>(`${LIVE_API_URL}/events/${segment(eventId)}`));
  }
  heat(heatId: string): Promise<LiveHeatDto> {
    return firstValueFrom(this.http.get<LiveHeatDto>(`${LIVE_API_URL}/heats/${segment(heatId)}`));
  }
  /** Geral do dia da categoria. Sem `day`, o servidor escolhe hoje (ou o último dia com baterias). */
  day(eventId: string, categoryId: string, day?: string): Promise<LiveDayDto> {
    const params = day ? new HttpParams().set('dia', day) : undefined;
    return firstValueFrom(
      this.http.get<LiveDayDto>(`${LIVE_API_URL}/events/${segment(eventId)}/categories/${segment(categoryId)}/day`, {
        params,
        // `no-cache`: o navegador sempre pergunta ao servidor (o cache de 2 s do servidor continua absorvendo o
        // cálculo). Sem isso, a resposta `max-age=2` serviria a geral antiga a um segundo GET logo depois de uma
        // passagem, e a tela ficaria errada até a próxima mudança.
        cache: 'no-cache',
      }),
    );
  }
  /** Endereço do stream SSE. Não passa pelo HttpClient: quem abre é o `EventSource` do navegador. */
  streamUrl(eventId: string): string {
    return `${LIVE_API_URL}/events/${segment(eventId)}/stream`;
  }
}
