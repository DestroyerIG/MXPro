import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, type OnInit, inject, input, signal } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { Meta } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { type AccessLinkInfoDto, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@mxpro/shared';
import { firstValueFrom } from 'rxjs';
import { toApiProblem } from '../../../core/http/api-problem';
import { BrandLogo } from '../../../shared/brand-logo/brand-logo';
import { Button } from '../../../shared/ui/button/button';
import { Control, FormField } from '../../../shared/ui/form-field/form-field';

export const ACCESS_URL = '/api/access';
export const MISMATCH_MESSAGE = 'As senhas não conferem.';
const fail = (message: string) => ({ kind: 'password', message });

interface PasswordModel {
  password: string;
  confirm: string;
}

/**
 * Página pública /acesso/:token: a pessoa da equipe cria a própria senha com o link que o organizador enviou.
 *
 * O token vai na URL, então:
 *  - `<meta name="referrer" content="no-referrer">` enquanto a página existe, para o navegador não mandar
 *    o endereço (com o token) no cabeçalho Referer de nenhum pedido que saia daqui;
 *  - nenhum link externo na página (o de /entrar é interno) e o token nunca é escrito em log.
 *
 * `Meta` é o serviço do Angular para ler/criar as tags <meta> do <head>; `DOCUMENT` é a injeção do
 * `document` (em vez de usar a global, o que também funcionaria com renderização no servidor).
 */
@Component({
  selector: 'app-access-page',
  imports: [SignalFormField, FormField, Control, Button, BrandLogo, RouterLink],
  templateUrl: './access-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccessPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly meta = inject(Meta);
  private readonly document = inject(DOCUMENT);

  /** Parâmetro `:token` da rota (via withComponentInputBinding). */
  readonly token = input.required<string>();

  protected readonly minLength = PASSWORD_MIN_LENGTH;
  protected readonly state = signal<'loading' | 'ready' | 'invalid' | 'failed' | 'done'>('loading');
  protected readonly info = signal<AccessLinkInfoDto | null>(null);
  /** Mensagem da API quando o link não vale (ou quando a consulta falha). */
  protected readonly invalidMessage = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly showPassword = signal(false);

  protected readonly model = signal<PasswordModel>({ password: '', confirm: '' });
  protected readonly passwordForm = form(this.model, (p) => {
    validate(p.password, ({ value }) => (value().length >= PASSWORD_MIN_LENGTH ? undefined : fail(`Use pelo menos ${PASSWORD_MIN_LENGTH} caracteres na senha.`)));
    validate(p.password, ({ value }) => (value().length <= PASSWORD_MAX_LENGTH ? undefined : fail('Senha longa demais.')));
    validate(p.confirm, ({ value, valueOf }) => (value() === valueOf(p.password) ? undefined : fail(MISMATCH_MESSAGE)));
  });
  private readonly serverPassword = signal<{ message: string; snapshot: string } | null>(null);

  constructor() {
    // Um único <meta name="referrer">; removido ao sair da página para não afetar o resto do app.
    const tag = this.meta.addTag({ name: 'referrer', content: 'no-referrer' });
    inject(DestroyRef).onDestroy(() => {
      // Remover a tag não devolve a política do documento: o navegador guarda a última lida.
      // Por isso o conteúdo volta ao padrão dos navegadores antes de a tag sair.
      const element = tag ?? this.document.head.querySelector<HTMLMetaElement>('meta[name="referrer"][content="no-referrer"]');
      element?.setAttribute('content', 'strict-origin-when-cross-origin');
      element?.remove();
    });
  }

  /** Os inputs (o `token` da rota) só estão disponíveis a partir do ngOnInit, não no construtor. */
  ngOnInit(): void {
    void this.load();
  }

  /** "Tentar de novo" depois de uma falha de rede/servidor (não é link inválido). */
  protected retry(): void {
    this.state.set('loading');
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      // Sem cache: o link é de uso único e a resposta não pode ser reaproveitada.
      this.info.set(await firstValueFrom(this.http.get<AccessLinkInfoDto>(`${ACCESS_URL}/${encodeURIComponent(this.token())}`, { cache: 'no-store' })));
      this.state.set('ready');
    } catch (err) {
      // Só o 404 diz que o link não vale; rede fora ou 5xx pode ser passageiro.
      if (err instanceof HttpErrorResponse && err.status === 404) {
        this.invalidMessage.set(toApiProblem(err).message);
        this.state.set('invalid');
      } else {
        this.state.set('failed');
      }
    }
  }

  protected fieldError(name: keyof PasswordModel): string | null {
    const server = this.serverPassword();
    if (name === 'password' && server && server.snapshot === JSON.stringify(this.model())) return server.message;
    const state = this.passwordForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    void submit(this.passwordForm, async () => {
      const snapshot = JSON.stringify(this.model());
      try {
        await firstValueFrom(this.http.post<void>(`${ACCESS_URL}/${encodeURIComponent(this.token())}`, { password: this.model().password }));
        this.model.set({ password: '', confirm: '' });
        this.state.set('done');
      } catch (err) {
        if (err instanceof HttpErrorResponse && err.status === 404) {
          // Link usado ou vencido no meio do caminho: some o formulário e fica a mensagem da API.
          this.invalidMessage.set(toApiProblem(err).message);
          this.state.set('invalid');
          return undefined;
        }
        const problem = toApiProblem(err);
        const field = problem.fields['password'];
        if (field) this.serverPassword.set({ message: field, snapshot });
        else this.error.set(problem.message);
      }
      return undefined;
    });
  }
}
