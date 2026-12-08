import { ChangeDetectionStrategy, Component, type ElementRef, output, signal, viewChild, inject } from '@angular/core';
import { FormField as SignalFormField, form, submit, validate } from '@angular/forms/signals';
import { type CreateStaffUserResponse, ROLE_LABELS, STAFF_ROLES, type StaffRole } from '@mxpro/shared';
import { toApiProblem } from '../../../../core/http/api-problem';
import { Button } from '../../../../shared/ui/button/button';
import { Control, FormField } from '../../../../shared/ui/form-field/form-field';
import { TeamApi } from '../team-api';

interface NewMemberModel {
  name: string;
  email: string;
  role: StaffRole;
}

const EMPTY: NewMemberModel = { name: '', email: '', role: 'SECRETARY' };
const fail = (message: string) => ({ kind: 'member', message });

/**
 * Novo membro da equipe: nome, e-mail e perfil. Ao salvar, emite `created` com o usuário e o token do
 * link de acesso (o pai fecha este diálogo e abre o do link). A validação daqui só ajuda a digitar;
 * a API valida de novo e as mensagens dela (ex.: e-mail já usado) aparecem junto do campo.
 */
@Component({
  selector: 'app-new-member-dialog',
  imports: [SignalFormField, FormField, Control, Button],
  template: `
    <dialog
      #dialog
      aria-labelledby="new-member-title"
      class="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-black/50"
      (cancel)="onCancel($event)"
    >
      <form novalidate class="grid gap-4 p-5" (submit)="onSubmit($event)">
        <h2 id="new-member-title" class="text-lg font-bold">Novo membro</h2>
        <ui-form-field label="Nome" required [error]="fieldError('name')">
          <input uiControl type="text" autocomplete="off" [formField]="memberForm.name" />
        </ui-form-field>
        <ui-form-field label="E-mail" required [error]="fieldError('email')">
          <input uiControl type="email" autocomplete="off" inputmode="email" [formField]="memberForm.email" />
        </ui-form-field>
        <ui-form-field label="Perfil" required [error]="fieldError('role')">
          <select uiControl [formField]="memberForm.role">
            @for (role of roles; track role) {
              <option [value]="role">{{ labels[role] }}</option>
            }
          </select>
        </ui-form-field>
        @if (error(); as message) {
          <p role="alert" class="text-sm font-bold text-danger-text">{{ message }}</p>
        }
        <div class="flex flex-wrap justify-end gap-2">
          <button uiButton type="button" variant="secondary" [disabled]="memberForm().submitting()" (click)="close()">Voltar</button>
          <button uiButton type="submit" [disabled]="memberForm().submitting()">Criar membro</button>
        </div>
      </form>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewMemberDialog {
  private readonly api = inject(TeamApi);

  readonly created = output<CreateStaffUserResponse>();

  protected readonly roles = STAFF_ROLES;
  protected readonly labels = ROLE_LABELS;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly model = signal<NewMemberModel>({ ...EMPTY });
  protected readonly memberForm = form(this.model, (p) => {
    validate(p.name, ({ value }) => (value().trim().length >= 2 ? undefined : fail('Informe o nome.')));
    validate(p.name, ({ value }) => (value().trim().length <= 120 ? undefined : fail('Use no máximo 120 caracteres.')));
    validate(p.email, ({ value }) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value().trim()) ? undefined : fail('Informe um e-mail válido.')));
  });

  protected readonly error = signal<string | null>(null);
  /** Erros de campo vindos da API; valem enquanto o formulário não muda. */
  private readonly serverErrors = signal<{ fields: Record<string, string>; snapshot: string } | null>(null);

  protected fieldError(name: keyof NewMemberModel): string | null {
    const server = this.serverErrors();
    const fromServer = server && server.snapshot === JSON.stringify(this.model()) ? server.fields[name] : undefined;
    if (fromServer) return fromServer;
    const state = this.memberForm[name]();
    return state.touched() ? (state.errors()[0]?.message ?? null) : null;
  }

  open(): void {
    this.model.set({ ...EMPTY });
    this.memberForm().reset();
    this.error.set(null);
    this.serverErrors.set(null);
    this.dialog().nativeElement.showModal();
  }

  /** Esc (evento `cancel` do <dialog>) durante o envio é ignorado: senão o erro da API ficaria escondido. */
  protected onCancel(event: Event): void {
    if (this.memberForm().submitting()) event.preventDefault();
  }

  close(): void {
    this.dialog().nativeElement.close();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.error.set(null);
    void submit(this.memberForm, async () => {
      const snapshot = JSON.stringify(this.model());
      const { name, email, role } = this.model();
      try {
        const result = await this.api.create({ name: name.trim(), email: email.trim(), role });
        this.close();
        this.created.emit(result);
      } catch (err) {
        const problem = toApiProblem(err);
        if (Object.keys(problem.fields).length > 0) this.serverErrors.set({ fields: problem.fields, snapshot });
        else this.error.set(problem.message);
      }
      return undefined;
    });
  }
}
