import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ChangeCategoryRequest,
  ChangeRaceNumberRequest,
  ConfirmPaymentRequest,
  CreateManualRegistrationRequest,
  DifferenceReasonRequest,
  InspectionStatus,
  StaffRegistrationDto,
} from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { EVENTS_URL } from '../events/events-api';

/** Busca de pilotos já cadastrados (só equipe; o e-mail volta mascarado). */
export const PILOTS_URL = '/api/pilots';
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
  /** Inscrição feita pela equipe, sem Pix: nasce confirmada. */
  createManual(eventId: string, body: CreateManualRegistrationRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.post<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/manual`, body));
  }
  /** Baixa manual (pagou por fora ou comprovante de Pix manual): confirma a inscrição, com motivo auditado. */
  confirmPayment(eventId: string, id: string, body: ConfirmPaymentRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.post<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/confirm-payment`, body));
  }
  /** Troca de categoria (organizador): a inscrição passa a valer o preço da nova; a diferença vira saldo. */
  changeCategory(eventId: string, id: string, body: ChangeCategoryRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.patch<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/category`, body));
  }
  /** Pix da diferença (saldo a pagar), para mandar ao piloto. */
  createDifferencePix(eventId: string, id: string): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.post<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/difference-pix`, {}));
  }
  /** Diferença recebida por fora (dinheiro, comprovante conferido). */
  receiveDifference(eventId: string, id: string, body: DifferenceReasonRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.post<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/difference-received`, body));
  }
  /** Diferença devolvida ao piloto (categoria mais barata), registrada pelo organizador. */
  refundDifference(eventId: string, id: string, body: DifferenceReasonRequest): Promise<StaffRegistrationDto> {
    return firstValueFrom(this.http.post<StaffRegistrationDto>(`${eventRegistrationsUrl(eventId)}/${id}/difference-refunded`, body));
  }
}
