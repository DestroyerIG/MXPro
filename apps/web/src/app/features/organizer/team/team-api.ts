import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AccessLinkDto,
  CreateStaffUserRequest,
  CreateStaffUserResponse,
  StaffUserDto,
  UpdateStaffUserRequest,
} from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';

export const TEAM_URL = '/api/users';

/** Alterações da equipe (a lista é lida por um `httpResource` na tela). Só o organizador chama; a API confere. */
@Injectable({ providedIn: 'root' })
export class TeamApi {
  private readonly http = inject(HttpClient);

  create(body: CreateStaffUserRequest): Promise<CreateStaffUserResponse> {
    return firstValueFrom(this.http.post<CreateStaffUserResponse>(TEAM_URL, body));
  }
  update(id: string, body: UpdateStaffUserRequest): Promise<StaffUserDto> {
    return firstValueFrom(this.http.patch<StaffUserDto>(`${TEAM_URL}/${id}`, body));
  }
  deactivate(id: string): Promise<StaffUserDto> {
    return firstValueFrom(this.http.post<StaffUserDto>(`${TEAM_URL}/${id}/deactivate`, null));
  }
  reactivate(id: string): Promise<StaffUserDto> {
    return firstValueFrom(this.http.post<StaffUserDto>(`${TEAM_URL}/${id}/reactivate`, null));
  }
  /** Gera um link novo (os anteriores deixam de valer). O token só vem nesta resposta. */
  createAccessLink(id: string): Promise<AccessLinkDto> {
    return firstValueFrom(this.http.post<AccessLinkDto>(`${TEAM_URL}/${id}/access-link`, null));
  }
}
