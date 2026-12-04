import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Branding, UpdateBrandingRequest } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { BRANDING_URL } from '../../../core/branding/branding.service';

/** Leitura e gravação da marca (a gravação é só do organizador, checado na API). */
@Injectable({ providedIn: 'root' })
export class BrandingApi {
  private readonly http = inject(HttpClient);

  get(): Promise<Branding> {
    return firstValueFrom(this.http.get<Branding>(BRANDING_URL));
  }
  save(body: UpdateBrandingRequest): Promise<Branding> {
    return firstValueFrom(this.http.put<Branding>(BRANDING_URL, body));
  }
}
