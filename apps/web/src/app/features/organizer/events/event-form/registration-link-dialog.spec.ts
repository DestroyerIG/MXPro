import { Component, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTestHttp } from '../../../../core/auth/session.testing';
import { DRAFT_STAGE_3, eventDto } from '../events.testing';
import { RegistrationLinkDialog } from './registration-link-dialog';

@Component({
  imports: [RegistrationLinkDialog],
  template: `
    <button id="opener" type="button" (click)="dlg().open($event.currentTarget)">Link de inscrição</button>
    <app-registration-link-dialog [event]="event" />
  `,
})
class Host {
  event = eventDto();
  readonly dlg = viewChild.required(RegistrationLinkDialog);
}

describe('RegistrationLinkDialog', () => {
  beforeAll(() => {
    // jsdom não implementa o <dialog> modal; basta abrir/fechar.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function setup(event = eventDto()) {
    TestBed.configureTestingModule({ providers: [provideTestHttp()] });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.event = event;
    document.body.appendChild(fixture.nativeElement); // foco só funciona com o elemento no documento
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const opener = el.querySelector<HTMLButtonElement>('#opener')!;
    const dialog = el.querySelector('dialog')!;
    const open = async () => {
      // Sem opener.focus(): como no Safari, o clique não foca o botão; o gatilho vem do $event.currentTarget.
      opener.click();
      await fixture.whenStable();
    };
    return { fixture, el, opener, dialog, open };
  }

  afterEach(() => document.body.replaceChildren());

  it('fechado não renderiza o cartão; aberto mostra o endereço do evento', async () => {
    const { el, dialog, open } = await setup();
    expect(dialog.open).toBe(false);
    expect(el.querySelector('app-registration-link-card')).toBeNull();
    await open();
    expect(dialog.open).toBe(true);
    expect(el.querySelector<HTMLInputElement>('#registration-link')!.value).toContain(`/inscricao/${eventDto().id}`);
    expect(dialog.querySelector('h2')?.textContent).toBe('Link de inscrição');
  });

  it('rascunho mostra o convite para publicar', async () => {
    const { el, open } = await setup(DRAFT_STAGE_3);
    await open();
    expect(el.textContent).toContain('Publique o evento para abrir as inscrições.');
  });

  it('"Fechar" fecha e devolve o foco ao botão que abriu', async () => {
    const { dialog, opener, open, fixture } = await setup();
    await open();
    Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Fechar')!.click();
    await fixture.whenStable();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('Esc (evento close do navegador) também devolve o foco', async () => {
    const { dialog, opener, open, fixture, el } = await setup();
    await open();
    (document.querySelector('dialog button') as HTMLButtonElement).focus();
    expect(document.activeElement).not.toBe(opener);
    // O navegador fecha o <dialog> com Esc e dispara `close`.
    dialog.dispatchEvent(new Event('close'));
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    expect(el.querySelector('app-registration-link-card')).toBeNull();
  });
});
