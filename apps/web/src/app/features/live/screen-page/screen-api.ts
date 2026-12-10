import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
// `import type`: só os tipos (o pacote compartilhado traz o Zod, que não entra no bundle leve do telão).
import type { CreateScreenResponse, ScreenStateDto } from '@mxpro/shared';
import { firstValueFrom, timeout } from 'rxjs';

export const SCREENS_PUBLIC_URL = '/api/public/screens';
/** Igual a `SCREEN_TOKEN_HEADER` do pacote compartilhado (repetido aqui para não importar valor de lá). */
const TOKEN_HEADER = 'x-screen-token';
/** Pedido que trava na rede da pista é cancelado; a TV tenta de novo no próximo ciclo. */
const SCREEN_HTTP_TIMEOUT_MS = 10_000;

/** Rotas públicas da TV (sem login): pedir um código e perguntar o que mostrar (ADR 0013). */
@Injectable({ providedIn: 'root' })
export class ScreenApi {
  private readonly http = inject(HttpClient);

  create(): Promise<CreateScreenResponse> {
    return firstValueFrom(this.http.post<CreateScreenResponse>(SCREENS_PUBLIC_URL, null).pipe(timeout(SCREEN_HTTP_TIMEOUT_MS)));
  }

  /** O token vai num cabeçalho, fora da URL (não aparece em log nem no histórico do navegador). */
  state(token: string): Promise<ScreenStateDto> {
    const headers = new HttpHeaders({ [TOKEN_HEADER]: token });
    return firstValueFrom(
      this.http.get<ScreenStateDto>(`${SCREENS_PUBLIC_URL}/me`, { headers, cache: 'no-store' }).pipe(timeout(SCREEN_HTTP_TIMEOUT_MS)),
    );
  }
}
