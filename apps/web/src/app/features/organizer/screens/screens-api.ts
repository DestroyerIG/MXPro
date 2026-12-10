import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { PairScreenRequest, ScreenDto, UpdateScreenRequest } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';

export const SCREENS_URL = '/api/screens';

/** Ações dos telões (a lista é lida por um `httpResource` na tela). Organizador e secretaria; a API confere. */
@Injectable({ providedIn: 'root' })
export class ScreensApi {
  private readonly http = inject(HttpClient);

  pair(body: PairScreenRequest): Promise<ScreenDto> {
    return firstValueFrom(this.http.post<ScreenDto>(`${SCREENS_URL}/pair`, body));
  }
  update(id: string, body: UpdateScreenRequest): Promise<ScreenDto> {
    return firstValueFrom(this.http.patch<ScreenDto>(`${SCREENS_URL}/${id}`, body));
  }
  remove(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${SCREENS_URL}/${id}`));
  }
}
