import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  type ApplicationConfig,
  inject,
  isDevMode,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { routes } from './app.routes';
import { authInterceptor } from './core/auth/auth.interceptor';
import { BrandingService } from './core/branding/branding.service';
import { AppUpdate } from './core/pwa/app-update.service';
import { ThemeService } from './core/theme/theme.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // withComponentInputBinding: parâmetros, query params e `data` da rota chegam direto nos
    // input() do componente da página, sem precisar injetar ActivatedRoute.
    provideRouter(routes, withComponentInputBinding()),
    // HttpClient: chamadas à API. withFetch usa a API fetch do navegador (padrão moderno).
    // withInterceptors: funções que toda requisição atravessa (aqui: sessão expirada → tela de login).
    provideHttpClient(withFetch(), withInterceptors([authInterceptor])),
    // provideAppInitializer: roda antes da primeira tela. Liga o tema salvo e aplica a marca em cache;
    // a busca da marca atual na API NÃO é aguardada (`void`): a tela abre mesmo sem internet.
    provideAppInitializer(() => {
      inject(ThemeService);
      void inject(BrandingService).refresh();
      // Cria o AppUpdate já na partida: o aviso de versão nova (VERSION_READY) não se repete, então
      // quem só escutasse ao abrir a tela de pista perderia o aviso dado enquanto o usuário estava no login.
      inject(AppUpdate);
    }),
    // Service worker (PWA): guarda o app no aparelho para a tela de pista abrir SEM internet.
    // Só no build de produção (`ng serve` recompila a cada mudança e o cache atrapalharia).
    // registerWhenStable:30000 registra depois que a tela abriu (ou em 30 s), sem disputar a rede
    // com o primeiro carregamento. Os dados offline NÃO vêm do cache dele, e sim do IndexedDB (Dexie).
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    }),
  ],
};
