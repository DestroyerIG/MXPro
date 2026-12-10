import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ChangePasswordRequest, PilotProfileDto, UpdatePilotProfileRequest } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';

/** Endereços da área do piloto. As telas leem com `httpResource`; o que altera dados fica no `PilotProfileApi`. */
export const PILOT_SUMMARY_URL = '/api/me/pilot/summary';
export const PILOT_HISTORY_URL = '/api/me/pilot/history';
export const pilotStandingsUrl = (championshipId: string, categoryId: string) =>
  `/api/me/championships/${championshipId}/standings?categoryId=${encodeURIComponent(categoryId)}`;

export const PROFILE_URL = '/api/me/profile';
export const PASSWORD_URL = '/api/auth/password';

/** Chamadas que ALTERAM dados do próprio piloto (perfil e senha). A leitura do perfil fica em `httpResource`. */
@Injectable({ providedIn: 'root' })
export class PilotProfileApi {
  private readonly http = inject(HttpClient);

  updateProfile(body: UpdatePilotProfileRequest): Promise<PilotProfileDto> {
    return firstValueFrom(this.http.patch<PilotProfileDto>(PROFILE_URL, body));
  }
  changePassword(body: ChangePasswordRequest): Promise<void> {
    return firstValueFrom(this.http.post<void>(PASSWORD_URL, body));
  }
}
