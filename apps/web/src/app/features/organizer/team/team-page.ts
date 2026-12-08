import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { type CreateStaffUserResponse, ROLE_LABELS, STAFF_ROLES, type StaffRole, type StaffUserDto } from '@mxpro/shared';
import { SessionService } from '../../../core/auth/session.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { Button } from '../../../shared/ui/button/button';
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog/confirm-dialog';
import { StatusBadge, type StatusTone } from '../../../shared/ui/status-badge/status-badge';
import { Table } from '../../../shared/ui/table/table';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { AccessLinkDialog } from './access-link-dialog/access-link-dialog';
import { NewMemberDialog } from './new-member-dialog/new-member-dialog';
import { TEAM_URL, TeamApi } from './team-api';

export const SELF_HELP = 'Você não pode desativar nem mudar o perfil da sua própria conta. Peça a outro organizador.';

/** Situação mostrada na lista: desativado vence; sem senha ainda = "Aguardando senha". */
export function statusOf(user: StaffUserDto): { label: string; tone: StatusTone } {
  if (!user.active) return { label: 'Desativado', tone: 'idle' };
  if (!user.hasPassword) return { label: 'Aguardando senha', tone: 'warn' };
  return { label: 'Ativo', tone: 'ok' };
}

/**
 * Equipe (/painel/equipe, só organizador): cadastra pessoas, troca o perfil, desativa/reativa e gera o
 * link com que cada uma cria a própria senha. O organizador nunca vê nem define senha.
 * A lista vem de um `httpResource` (leitura reativa); as ações chamam o `TeamApi` e recarregam a lista.
 */
@Component({
  selector: 'app-team-page',
  imports: [Button, StatusBadge, Table, ConfirmDialog, NewMemberDialog, AccessLinkDialog],
  templateUrl: './team-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamPage {
  private readonly api = inject(TeamApi);
  private readonly toasts = inject(ToastService);
  private readonly session = inject(SessionService);

  protected readonly roles = STAFF_ROLES;
  protected readonly labels = ROLE_LABELS;
  protected readonly selfHelp = SELF_HELP;

  // `cache: 'no-cache'`: depois de uma ação, a lista tem que ser a de agora, não a do cache do navegador.
  protected readonly list = httpResource<{ users: StaffUserDto[] }>(() => ({ url: TEAM_URL, cache: 'no-cache' }));
  protected readonly users = computed(() => (this.list.hasValue() ? this.list.value().users : []));
  protected readonly meId = computed(() => this.session.user()?.id ?? null);
  protected readonly hasSelf = computed(() => this.users().some((u) => u.id === this.meId()));

  /** Ids das pessoas com uma ação em andamento (desabilita os botões de cada linha; várias podem rodar juntas). */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());
  protected readonly pendingDeactivate = signal<StaffUserDto | null>(null);

  private readonly newMemberDialog = viewChild.required(NewMemberDialog);
  private readonly linkDialog = viewChild.required(AccessLinkDialog);
  private readonly confirmDialog = viewChild.required(ConfirmDialog);

  protected readonly status = statusOf;
  protected isBusy(user: StaffUserDto): boolean {
    return this.busyIds().has(user.id);
  }
  private setBusy(id: string, busy: boolean): void {
    this.busyIds.update((ids) => {
      const next = new Set(ids);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  protected isSelf(user: StaffUserDto): boolean {
    return user.id === this.meId();
  }

  protected openNewMember(): void {
    this.newMemberDialog().open();
  }

  protected onCreated(result: CreateStaffUserResponse): void {
    this.list.reload();
    this.linkDialog().open(result.user.name, result.accessToken);
  }

  protected async changeRole(user: StaffUserDto, event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const role = select.value as StaffRole;
    if (role === user.role) return;
    const ok = await this.run(user, () => this.api.update(user.id, { role }), `Perfil de ${user.name} alterado para ${ROLE_LABELS[role]}.`);
    if (!ok) select.value = user.role; // a API recusou: o select volta ao perfil real
  }

  protected async createLink(user: StaffUserDto): Promise<void> {
    this.setBusy(user.id, true);
    try {
      const link = await this.api.createAccessLink(user.id);
      this.linkDialog().open(user.name, link.accessToken);
    } catch (err) {
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
    } finally {
      this.setBusy(user.id, false);
    }
  }

  protected askDeactivate(user: StaffUserDto): void {
    this.pendingDeactivate.set(user);
    this.confirmDialog().open();
  }

  protected async confirmDeactivate(): Promise<void> {
    const user = this.pendingDeactivate();
    if (!user) return;
    await this.run(user, () => this.api.deactivate(user.id), `${user.name} foi desativado.`);
  }

  protected reactivate(user: StaffUserDto): Promise<boolean> {
    return this.run(user, () => this.api.reactivate(user.id), `${user.name} foi reativado.`);
  }

  /** Executa uma ação da linha: sucesso = aviso + recarrega; erro = a mensagem da API num toast. */
  private async run(user: StaffUserDto, action: () => Promise<unknown>, okMessage: string): Promise<boolean> {
    this.setBusy(user.id, true);
    try {
      await action();
      this.toasts.show(okMessage, { tone: 'ok' });
      return true;
    } catch (err) {
      // Inclui TRY_AGAIN ("Outra alteração aconteceu ao mesmo tempo. Tente de novo."), SELF_CHANGE e LAST_ORGANIZER.
      this.toasts.show(toApiProblem(err).message, { tone: 'danger' });
      return false;
    } finally {
      this.setBusy(user.id, false);
      this.list.reload();
    }
  }
}
