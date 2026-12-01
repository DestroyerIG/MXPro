import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ChangeRaceNumberRequest, InspectionStatus, StaffRegistrationDto } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { EVENTS_URL } from '../events/events-api';

export const eventRegistrationsUrl = (eventId: string) => `${EVENTS_URL}/${eventId}/registrations`;

/** Alterações da lista de inscritos (a leitura fica num `httpResource` na tela). */
@Injectable({ providedIn: 'root' })
export class StaffRegistrationsApi {
  private readonly http = inject(HttpClient);

  setInspection(eventId: string, id: string, status: InspectionStatus): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.patch<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/inspection`, { status }));
  }
  changeRaceNumber(eventId: string, id: string, body: ChangeRaceNumberRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.patch<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/race-number`, body));
  }
}
