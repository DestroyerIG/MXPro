import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, signal, untracked } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { type PilotProfileDto, PASSWORD_MIN_LENGTH, WHATSAPP_MESSAGE, formatWhatsapp, normalizeWhatsapp } from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { Button } from '../../../shared/ui/button/button';
import { Card } from '../../../shared/ui/card/card';
import { Control, FormField } from '../../../shared/ui/form-field/form-field';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { PROFILE_URL, PilotProfileApi } from '../pilot-api';

interface ProfileModel {
  name: string;
  whatsapp: string;
}
interface PasswordModel {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

const EMPTY_PASSWORD: PasswordModel = { currentPassword: '', newPassword: '', confirmPassword: '' };
const fail = (message: string) => ({ kind: 'profile', message });

/**
 * Meu perfil (/piloto/perfil): o piloto muda o próprio nome e o WhatsApp (por onde a organização avisa de
 * diferença de valor) e troca a senha. O e-mail é o login e não muda por aqui.
 * Dois formulários independentes: salvar o perfil não mexe na senha e vice-versa.
 */
@Component({
  selector: 'app-pilot-profile',
  imports: [SignalFormField, FormField, Control, Button, Card],
  template: `
    @if (profile.hasValue()) {
      <ui-card heading="Meus dados">
        <form novalidate class="grid gap-4" (submit)="saveProfile($event)">
          <p class="text-sm text-ink-2">E-mail de acesso: <span class="font-bold text-ink">{{ profile.value().email }}</span></p>
          <ui-form-field label="Nome completo" required [error]="profileError('name')">
            <input uiControl type="text" autocomplete="name" [formField]="profileForm.name" />
          </ui-form-field>
          <ui-form-field
            label="WhatsApp"
            required
            hint="Com DDD, ex.: (83) 99999-0000. A organização usa para avisar de mudanças nas suas inscrições."
            [error]="profileError('whatsapp')"
          >
            <input uiControl type="tel" inputmode="tel" autocomplete="tel" [formField]="profileForm.whatsapp" />
          </ui-form-field>
          <div class="flex justify-end">
            <button uiButton type="submit" [disabled]="savingProfile()">Salvar dados</button>
          </div>
        </form>
      </ui-card>

      <ui-card heading="Trocar senha" class="mt-4">
        <form novalidate class="grid gap-4" (submit)="savePassword($event)">
          <ui-form-field label="Senha atual" required [error]="passwordError('currentPassword')">
            <input uiControl type="password" autocomplete="current-password" [formField]="passwordForm.currentPassword" />
          </ui-form-field>
          <ui-form-field label="Senha nova" required [hint]="'Pelo menos ' + minLength + ' caracteres.'" [error]="passwordError('newPassword')">
            <input uiControl type="password" autocomplete="new-password" [formField]="passwordForm.newPassword" />
          </ui-form-field>
          <ui-form-field label="Repita a senha nova" required [error]="passwordError('confirmPassword')">
            <input uiControl type="password" autocomplete="new-password" [formField]="passwordForm.confirmPassword" />
          </ui-form-field>
          <p class="text-sm text-ink-2">Ao trocar, os outros aparelhos em que você entrou saem da conta.</p>
          <div class="flex justify-end">
            <button uiButton type="submit" [disabled]="savingPassword()">Trocar senha</button>
          </div>
        </form>
      </ui-card>
    } @else if (profile.error()) {
      <div role="alert" class="rounded-lg border-2 border-danger bg-surface p-6">
        <p class="font-bold">Não foi possível carregar seus dados.</p>
        <button uiButton class="mt-4" (click)="profile.reload()">Tentar de novo</button>
      </div>
    } @else {
      <div aria-busy="true" class="h-64 animate-pulse rounded-md bg-line"><span class="sr-only">Carregando seus dados…</span></div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PilotProfile {
  private readonly api = inject(PilotProfileApi);
  private readonly session = inject(SessionService);
  private readonly toasts = inject(ToastService);

  protected readonly profile = httpResource<PilotProfileDto>(() => PROFILE_URL);
  protected readonly minLength = PASSWORD_MIN_LENGTH;

  // ─── Dados (nome e WhatsApp) ───
  protected readonly profileModel = signal<ProfileModel>({ name: '', whatsapp: '' });
  protected readonly profileForm = form(this.profileModel, (p) => {
    validate(p.name, ({ value }) =>
      value().trim().split(/\s+/).filter(Boolean).length < 2 ? fail('Informe o nome completo (nome e sobrenome).') : undefined,
    );
    validate(p.name, ({ value }) => (value().trim().length > 120 ? fail('Use no máximo 120 caracteres.') : undefined));
    validate(p.whatsapp, ({ value }) => (normalizeWhatsapp(value()) === null ? fail(WHATSAPP_MESSAGE) : undefined));
  });
  private readonly profileServer = signal<{ fields: Record<string, string>; snapshot: ProfileModel } | null>(null);
  protected readonly savingProfile = signal(false);

  // ─── Senha ───
  protected readonly passwordModel = signal<PasswordModel>({ ...EMPTY_PASSWORD });
  protected readonly passwordForm = form(this.passwordModel, (p) => {
    validate(p.currentPassword, ({ value }) => (value() ? undefined : fail('Informe a senha atual.')));
    validate(p.newPassword, ({ value }) =>
      value().length < PASSWORD_MIN_LENGTH ? fail(`Use pelo menos ${PASSWORD_MIN_LENGTH} caracteres na senha.`) : undefined,
    );
    validate(p.confirmPassword, ({ value, valueOf }) => (value() === valueOf(p.newPassword) ? undefined : fail('As senhas não conferem.')));
  });
  private readonly passwordServer = signal<{ fields: Record<string, string>; snapshot: PasswordModel } | null>(null);
  protected readonly savingPassword = signal(false);

  constructor() {
    // Quando o perfil chega (ou é recarregado), o formulário passa a mostrar os dados salvos. O WhatsApp aparece
    // como a pessoa lê, (83) 99999-0000; a API normaliza de novo ao salvar.
    effect(() => {
      if (!this.profile.hasValue()) return;
      const p = this.profile.value();
      untracked(() => this.profileModel.set({ name: p.name, whatsapp: p.whatsapp ? formatWhatsapp(p.whatsapp) : '' }));
    });
  }

  protected profileError(name: keyof ProfileModel): string | null {
    const server = this.profileServer();
    const fromServer = server && server.snapshot[name] === this.profileModel()[name] ? server.fields[name] : undefined;
    const state = this.profileForm[name]();
    if (!state.touched()) return fromServer ?? null;
    return state.errors()[0]?.message ?? fromServer ?? null;
  }

  protected passwordError(name: keyof PasswordModel): string | null {
    const server = this.passwordServer();
    const fromServer = server && server.snapshot[name] === this.passwordModel()[name] ? server.fields[name] : undefined;
    const state = this.passwordForm[name]();
    if (!state.touched()) return fromServer ?? null;
    return state.errors()[0]?.message ?? fromServer ?? null;
  }

  protected saveProfile(event: Event): void {
    event.preventDefault();
    void submit(this.profileForm, async () => {
      const m = this.profileModel();
      this.savingProfile.set(true);
      try {
        const saved = await this.api.updateProfile({ name: m.name.trim(), whatsapp: m.whatsapp.trim() });
        this.profile.set(saved);
        this.profileServer.set(null);
        // O nome aparece no topo (sessão): pergunta de novo quem está logado.
        await this.session.refresh();
        this.toasts.show('Dados salvos.', { tone: 'ok' });
      } catch (err) {
        const problem = toApiProblem(err);
        this.profileServer.set({ fields: problem.fields, snapshot: m });
        if (!Object.keys(problem.fields).length) this.toasts.show(problem.message, { tone: 'danger' });
      } finally {
        this.savingProfile.set(false);
      }
      return undefined;
    });
  }

  protected savePassword(event: Event): void {
    event.preventDefault();
    void submit(this.passwordForm, async () => {
      const m = this.passwordModel();
      this.savingPassword.set(true);
      try {
        await this.api.changePassword({ currentPassword: m.currentPassword, newPassword: m.newPassword });
        this.passwordModel.set({ ...EMPTY_PASSWORD });
        this.passwordForm().reset();
        this.passwordServer.set(null);
        this.toasts.show('Senha trocada.', { tone: 'ok' });
      } catch (err) {
        const problem = toApiProblem(err);
        this.passwordServer.set({ fields: problem.fields, snapshot: m });
        if (!Object.keys(problem.fields).length) this.toasts.show(problem.message, { tone: 'danger' });
      } finally {
        this.savingPassword.set(false);
      }
      return undefined;
    });
  }
}
