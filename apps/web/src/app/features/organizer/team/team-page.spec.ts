import { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { CreateStaffUserResponse, StaffUserDto } from '@mxpro/shared';
import { TEST_USERS, provideTestHttp, signInAs } from '../../../core/auth/session.testing';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { settle } from '../events/events.testing';
import { TEAM_URL } from './team-api';
import { SELF_HELP, TeamPage } from './team-page';

const staff = (patch: Partial<StaffUserDto>): StaffUserDto => ({
  id: 'x',
  name: 'Fulano',
  email: 'fulano@mxpro.test',
  role: 'SECRETARY',
  active: true,
  createdAt: '2026-12-01T12:00:00.000Z',
  hasPassword: true,
  ...patch,
});

const ME = staff({ id: TEST_USERS.ORGANIZER.id, name: 'Marina Duarte', email: 'organizador@mxpro.test', role: 'ORGANIZER' });
const PAULO = staff({ id: 'u-paulo', name: 'Paulo Ribeiro', email: 'secretaria@mxpro.test', hasPassword: false });
const ANA = staff({ id: 'u-ana', name: 'Ana Souza', email: 'cronometrista@mxpro.test', role: 'TIMEKEEPER', active: false });
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

describe('TeamPage (/painel/equipe)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<TeamPage>;
  let el: HTMLElement;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  beforeAll(() => {
    // O jsdom não implementa <dialog>: só preenche o que falta, para o estado "aberto" existir nos testes.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as Record<string, unknown>)['clipboard'];
    vi.restoreAllMocks();
  });

  async function load(users: StaffUserDto[] = [ME, PAULO, ANA]) {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    http = TestBed.inject(HttpTestingController);
    await signInAs('ORGANIZER');
    fixture = TestBed.createComponent(TeamPage);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await settle();
    TestBed.tick();
    http.expectOne((r) => r.url === TEAM_URL).flush({ users });
    await settle();
    await fixture.whenStable();
  }
  const rows = () => Array.from(el.querySelectorAll('tbody tr'));
  const rowOf = (name: string) => rows().find((r) => r.textContent?.includes(name))!;
  const button = (scope: ParentNode, label: string) =>
    Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.replace(/\s+/g, ' ').trim() === label)!;
  const toasts = () => TestBed.inject(ToastService).toasts().map((t) => t.message);
  async function flushReload(users: StaffUserDto[]) {
    await settle();
    TestBed.tick();
    http.expectOne((r) => r.url === TEAM_URL).flush({ users });
    await settle();
    await fixture.whenStable();
  }

  it('lista nome, e-mail, perfil e situação (Ativo, Aguardando senha, Desativado)', async () => {
    await load();
    expect(rows()).toHaveLength(3);
    const status = (name: string) => rowOf(name).querySelector('ui-status-badge')?.textContent?.trim();
    expect(status('Marina Duarte')).toBe('Ativo');
    expect(status('Paulo Ribeiro')).toBe('Aguardando senha');
    expect(status('Ana Souza')).toBe('Desativado');
    expect(rowOf('Paulo Ribeiro').textContent).toContain('secretaria@mxpro.test');
    expect(rowOf('Paulo Ribeiro').querySelector('select')!.value).toBe('SECRETARY');
    expect(Array.from(rowOf('Ana Souza').querySelectorAll('option')).map((o) => o.textContent?.trim())).toEqual([
      'Organizador',
      'Secretaria',
      'Cronometrista',
    ]);
  });

  it('Novo membro cria a pessoa e abre o diálogo do link com a URL do site', async () => {
    await load();
    button(el, 'Novo membro').click();
    await fixture.whenStable();
    const dialog = el.querySelector('app-new-member-dialog dialog')! as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    const type = (label: string, value: string) => {
      const field = Array.from(dialog.querySelectorAll('ui-form-field')).find((f) => f.querySelector('label')?.textContent?.includes(label))!;
      const input = field.querySelector('input')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('Nome', 'Carla Lima');
    type('E-mail', 'carla@mxpro.test');
    await fixture.whenStable();
    button(dialog, 'Criar membro').click();
    await settle();
    const post = http.expectOne((r) => r.method === 'POST' && r.url === TEAM_URL);
    expect(post.request.body).toEqual({ name: 'Carla Lima', email: 'carla@mxpro.test', role: 'SECRETARY' });
    const created: CreateStaffUserResponse = {
      user: staff({ id: 'u-carla', name: 'Carla Lima', email: 'carla@mxpro.test', hasPassword: false }),
      accessToken: TOKEN,
      expiresAt: '2026-12-10T12:00:00.000Z',
    };
    post.flush(created, { status: 201, statusText: 'Created' });
    await settle();
    await flushReload([ME, PAULO, ANA, created.user]);
    const link = el.querySelector('app-access-link-dialog dialog')! as HTMLDialogElement;
    expect(link.open).toBe(true);
    expect(link.querySelector<HTMLInputElement>('input[readonly]')!.value).toBe(`${location.origin}/acesso/${TOKEN}`);
    expect(link.textContent).toContain('Vale por 48 horas e só pode ser usado uma vez. Envie só para essa pessoa.');
    expect(dialog.open).toBe(false);
  });

  it('e-mail já usado aparece junto do campo, com a mensagem da API', async () => {
    await load();
    button(el, 'Novo membro').click();
    await fixture.whenStable();
    const dialog = el.querySelector('app-new-member-dialog dialog')!;
    const type = (label: string, value: string) => {
      const field = Array.from(dialog.querySelectorAll('ui-form-field')).find((f) => f.querySelector('label')?.textContent?.includes(label))!;
      const input = field.querySelector('input')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('Nome', 'Carla Lima');
    type('E-mail', 'paulo@mxpro.test');
    await fixture.whenStable();
    button(dialog, 'Criar membro').click();
    await settle();
    http.expectOne((r) => r.method === 'POST').flush(
      { code: 'EMAIL_TAKEN', message: 'Este e-mail já está em uso.', details: [{ field: 'email', message: 'Este e-mail já está em uso.' }] },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    await fixture.whenStable();
    expect(dialog.querySelector('ui-form-field p.text-danger-text')?.textContent?.trim()).toBe('Este e-mail já está em uso.');
  });

  it('Copiar grava o link no clipboard e mostra o aviso', async () => {
    await load();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').click();
    await settle();
    http.expectOne((r) => r.method === 'POST' && r.url === `${TEAM_URL}/u-paulo/access-link`).flush(
      { accessToken: TOKEN, expiresAt: '2026-12-10T12:00:00.000Z' },
      { status: 201, statusText: 'Created' },
    );
    await settle();
    await fixture.whenStable();
    const dialog = el.querySelector('app-access-link-dialog dialog')!;
    button(dialog, 'Copiar').click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/acesso/${TOKEN}`);
    expect(toasts()).toContain('Link copiado.');
  });

  it('se o clipboard falhar, avisa e deixa o texto selecionado', async () => {
    await load();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('negado')) }, configurable: true });
    button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').click();
    await settle();
    http.expectOne((r) => r.url.endsWith('/access-link')).flush({ accessToken: TOKEN, expiresAt: '2026-12-10T12:00:00.000Z' }, { status: 201, statusText: 'Created' });
    await settle();
    await fixture.whenStable();
    const dialog = el.querySelector('app-access-link-dialog dialog')!;
    const select = vi.spyOn(dialog.querySelector<HTMLInputElement>('input[readonly]')!, 'select');
    button(dialog, 'Copiar').click();
    await settle();
    expect(select).toHaveBeenCalled();
    expect(toasts().some((m) => m.includes('Não foi possível copiar'))).toBe(true);
  });

  it('trocar o perfil chama o PATCH e recarrega a lista', async () => {
    await load();
    const select = rowOf('Paulo Ribeiro').querySelector('select')!;
    select.value = 'TIMEKEEPER';
    select.dispatchEvent(new Event('change'));
    await settle();
    const patch = http.expectOne((r) => r.method === 'PATCH' && r.url === `${TEAM_URL}/u-paulo`);
    expect(patch.request.body).toEqual({ role: 'TIMEKEEPER' });
    patch.flush({ ...PAULO, role: 'TIMEKEEPER' });
    await flushReload([ME, { ...PAULO, role: 'TIMEKEEPER' }, ANA]);
    expect(rowOf('Paulo Ribeiro').querySelector('select')!.value).toBe('TIMEKEEPER');
  });

  it('erro 409 ao trocar o perfil mostra a mensagem da API e devolve o select ao perfil real', async () => {
    await load();
    const select = rowOf('Paulo Ribeiro').querySelector('select')!;
    select.value = 'ORGANIZER';
    select.dispatchEvent(new Event('change'));
    await settle();
    http.expectOne((r) => r.method === 'PATCH').flush(
      { code: 'LAST_ORGANIZER', message: 'O sistema precisa de pelo menos um organizador ativo.' },
      { status: 409, statusText: 'Conflict' },
    );
    await flushReload([ME, PAULO, ANA]);
    expect(toasts()).toContain('O sistema precisa de pelo menos um organizador ativo.');
    expect(select.value).toBe('SECRETARY');
  });

  it('TRY_AGAIN aparece como aviso com a mensagem da API', async () => {
    await load();
    button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').click();
    await settle();
    http.expectOne((r) => r.url.endsWith('/access-link')).flush(
      { code: 'TRY_AGAIN', message: 'Outra alteração aconteceu ao mesmo tempo. Tente de novo.' },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    expect(toasts()).toContain('Outra alteração aconteceu ao mesmo tempo. Tente de novo.');
  });

  it('Desativar pede confirmação e só então chama a API', async () => {
    await load();
    button(rowOf('Paulo Ribeiro'), 'Desativar').click();
    await fixture.whenStable();
    const confirm = el.querySelector('ui-confirm-dialog dialog')! as HTMLDialogElement;
    expect(confirm.open).toBe(true);
    expect(confirm.textContent).toContain('A pessoa sai de todas as sessões e não consegue mais entrar.');
    http.expectNone((r) => r.method === 'POST');
    button(confirm, 'Desativar').click();
    await settle();
    http.expectOne((r) => r.method === 'POST' && r.url === `${TEAM_URL}/u-paulo/deactivate`).flush({ ...PAULO, active: false });
    await flushReload([ME, { ...PAULO, active: false }, ANA]);
    expect(rowOf('Paulo Ribeiro').querySelector('ui-status-badge')?.textContent?.trim()).toBe('Desativado');
  });

  it('Voltar na confirmação não desativa ninguém', async () => {
    await load();
    button(rowOf('Paulo Ribeiro'), 'Desativar').click();
    await fixture.whenStable();
    button(el.querySelector('ui-confirm-dialog dialog')!, 'Voltar').click();
    await settle();
    http.expectNone((r) => r.method === 'POST');
  });

  it('pessoa desativada mostra Reativar e não deixa gerar link', async () => {
    await load();
    const row = rowOf('Ana Souza');
    expect(button(row, 'Gerar link de acesso').disabled).toBe(true);
    button(row, 'Reativar').click();
    await settle();
    http.expectOne((r) => r.url === `${TEAM_URL}/u-ana/reactivate`).flush({ ...ANA, active: true });
    await flushReload([ME, PAULO, { ...ANA, active: true }]);
    expect(toasts()).toContain('Ana Souza foi reativado.');
  });

  it('uma ação em andamento numa linha não trava as outras', async () => {
    await load();
    button(rowOf('Paulo Ribeiro'), 'Desativar').click();
    await fixture.whenStable();
    button(el.querySelector('ui-confirm-dialog dialog')!, 'Desativar').click();
    await settle();
    fixture.detectChanges();
    const pending = http.expectOne((r) => r.url === `${TEAM_URL}/u-paulo/deactivate`);
    expect(button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').disabled).toBe(true);
    button(rowOf('Ana Souza'), 'Reativar').click();
    await settle();
    fixture.detectChanges();
    expect(button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').disabled).toBe(true);
    http.expectOne((r) => r.url === `${TEAM_URL}/u-ana/reactivate`).flush({ ...ANA, active: true });
    await settle();
    fixture.detectChanges();
    expect(button(rowOf('Paulo Ribeiro'), 'Gerar link de acesso').disabled).toBe(true);
    pending.flush({ ...PAULO, active: false });
    await settle();
    http.match((r) => r.url === TEAM_URL).forEach((r) => r.flush({ users: [ME, PAULO, ANA] }));
  });

  it('Esc durante o envio do novo membro não fecha o diálogo', async () => {
    await load();
    button(el, 'Novo membro').click();
    await fixture.whenStable();
    const dialog = el.querySelector('app-new-member-dialog dialog')! as HTMLDialogElement;
    const type = (label: string, value: string) => {
      const input = Array.from(dialog.querySelectorAll('ui-form-field')).find((f) => f.querySelector('label')?.textContent?.includes(label))!.querySelector('input')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('Nome', 'Carla Lima');
    type('E-mail', 'carla@mxpro.test');
    await fixture.whenStable();
    button(dialog, 'Criar membro').click();
    await settle();
    const post = http.expectOne((r) => r.method === 'POST' && r.url === TEAM_URL);
    const esc = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    post.flush({ code: 'TRY_AGAIN', message: 'Outra alteração aconteceu ao mesmo tempo. Tente de novo.' }, { status: 409, statusText: 'Conflict' });
    await settle();
    await fixture.whenStable();
    const after = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    expect(dialog.textContent).toContain('Outra alteração aconteceu ao mesmo tempo.');
  });

  it('ações sobre si mesmo ficam desabilitadas, com a explicação', async () => {
    await load();
    const row = rowOf('Marina Duarte');
    expect(row.querySelector('select')!.disabled).toBe(true);
    expect(row.querySelector('select')!.title).toBe(SELF_HELP);
    expect(button(row, 'Desativar').disabled).toBe(true);
    expect(button(row, 'Desativar').title).toBe(SELF_HELP);
    expect(el.textContent).toContain(SELF_HELP);
    expect(button(row, 'Gerar link de acesso').disabled).toBe(true);
    expect(button(row, 'Gerar link de acesso').title).toBe(SELF_HELP);
    expect(rowOf('Paulo Ribeiro').querySelector('select')!.disabled).toBe(false);
  });
});
