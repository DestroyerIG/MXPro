import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { CreateMusicTrackRequest, CreateMusicTrackResponse, MusicLibraryDto, MusicTrackDto } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';

export const MUSIC_URL = '/api/music';

/** Biblioteca de músicas do telão (ADR 0015). Só organizador; a API confere. */
@Injectable({ providedIn: 'root' })
export class MusicApi {
  private readonly http = inject(HttpClient);

  /** Reserva a vaga e devolve o endereço temporário de envio. */
  create(body: CreateMusicTrackRequest): Promise<CreateMusicTrackResponse> {
    return firstValueFrom(this.http.post<CreateMusicTrackResponse>(`${MUSIC_URL}/tracks`, body));
  }
  /** A API confere o arquivo enviado e põe na lista. */
  confirm(id: string): Promise<MusicTrackDto> {
    return firstValueFrom(this.http.post<MusicTrackDto>(`${MUSIC_URL}/tracks/${id}/confirm`, null));
  }
  rename(id: string, title: string): Promise<MusicTrackDto> {
    return firstValueFrom(this.http.patch<MusicTrackDto>(`${MUSIC_URL}/tracks/${id}`, { title }));
  }
  reorder(trackIds: string[]): Promise<MusicLibraryDto> {
    return firstValueFrom(this.http.put<MusicLibraryDto>(`${MUSIC_URL}/order`, { trackIds }));
  }
  remove(id: string): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`${MUSIC_URL}/tracks/${id}`));
  }
}
