import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormField as SignalFormField, form, submit } from '@angular/forms/signals';
import { DEFAULT_BRANDING, updateBrandingSchema } from '@mxpro/shared';
import { deriveBrandPalette, isHexColor } from '../../../core/branding/color';
import { BrandingService } from '../../../core/branding/branding.service';
import { toApiProblem } from '../../../core/http/api-problem';
import { Button } from '../../../shared/ui/button/button';
import { Card } from '../../../shared/ui/card/card';
import { Control, FormField } from '../../../shared/ui/form-field/form-field';
import { BrandingApi } from './branding-api';
import { type BrandFormModel, toFormModel, toRequest } from './brand-form';

const FIELDS = ['brandName', 'brandNameAccent', 'primaryColor', 'logoUrl', 'publicNameDisplay'] as const;
type FieldName = (typeof FIELDS)[number];

const EMPTY_MODEL: BrandFormModel = toFormModel(DEFAULT_BRANDING);

/**
 * Configurações › Marca (/painel/configuracoes): nome, cor, logo e exibição do nome no público.
 *
 * Formulário com Signal Forms (como o login). Diferença aqui: as regras NÃO são reescritas no front;
 * o `updateBrandingSchema` do `@mxpro/shared` (o mesmo da API) valida o corpo e a tela só mostra as
 * mensagens dele embaixo de cada campo. Este arquivo é lazy (rota com loadComponent), então o Zod
 * só é baixado quando alguém abre esta tela.
 */
@Component({
  selector: 'app-brand-settings',
  imports: [SignalFormField, FormField, Control, Button, Card],
  templateUrl: './brand-settings.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrandSettings {
  private readonly api = inject(BrandingApi);
  private readonly branding = inject(BrandingService);

  protected readonly model = signal<BrandFormModel>(EMPTY_MODEL);
  protected readonly brandForm = form(this.model);

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly saved = signal(false);
  /** Mensagem geral (erro da API sem campo, ou falha de rede). */
  protected readonly generalError = signal<string | null>(null);
  private readonly serverErrors = signal<Partial<Record<FieldName, string>>>({});
  /** Depois da primeira tentativa de salvar, todos os erros ficam visíveis. */
  private readonly attempted = signal(false);

  /** Valida o estado atual com o schema compartilhado. Recalcula sozinho a cada digitação (computed). */
  private readonly validation = computed(() => updateBrandingSchema.safeParse(toRequest(this.model(), location.origin)));
  private readonly schemaErrors = computed(() => {
    const out: Partial<Record<FieldName, string>> = {};
    const result = this.validation();
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = issue.path[0] as FieldName;
        if (!(field in out)) out[field] = issue.message;
      }
    }
    return out;
  });

  /**
   * Cor da prévia: a última cor válida digitada. `linkedSignal` é um signal que se recalcula a partir de
   * outro (aqui, o campo da cor) mas também guarda o valor anterior: se o texto estiver inválido, repete o último bom.
   */
  protected readonly previewColor = linkedSignal<string, string>({
    source: () => this.model().primaryColor,
    computation: (color, previous) => (isHexColor(color) ? color : (previous?.value ?? DEFAULT_BRANDING.primaryColor)),
  });
  protected readonly palette = computed(() => deriveBrandPalette(this.previewColor()));
  protected readonly previewAccent = computed(() => {
    const { brandName, brandNameAccent } = this.model();
    const name = brandName.trim();
    const accent = brandNameAccent.trim();
    return accent && name.startsWith(accent) ? accent : '';
  });
  protected readonly previewRest = computed(() => this.model().brandName.trim().slice(this.previewAccent().length));
  /** Logo da prévia: só aparece se o endereço for válido; senão mostra o nome. */
  protected readonly previewLogo = computed(() => {
    const result = this.validation();
    return result.success ? result.data.logoUrl : null;
  });

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.model.set(toFormModel(await this.api.get()));
    } catch (err) {
      this.loadError.set(toApiProblem(err).message);
    } finally {
      this.loading.set(false);
    }
  }

  /** Mensagem a mostrar embaixo de um campo: a da API, ou a do schema depois de tocar no campo / tentar salvar. */
  protected error(field: FieldName, touched: boolean): string | null {
    const server = this.serverErrors()[field];
    if (server) return server;
    return this.attempted() || touched ? (this.schemaErrors()[field] ?? null) : null;
  }

  /** O campo tem onde mostrar o erro agora? (logoUrl só com "Outro endereço"; publicNameDisplay nunca.) */
  private hasSlot(field: FieldName): boolean {
    if (field === 'logoUrl') return this.model().logoChoice === 'OTHER';
    return field !== 'publicNameDisplay' && (FIELDS as readonly string[]).includes(field);
  }

  protected pickColor(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.brandForm.primaryColor().value.set(value.toUpperCase());
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.attempted.set(true);
    this.saved.set(false);
    this.generalError.set(null);
    this.serverErrors.set({});
    const result = this.validation();
    if (!result.success) {
      // Erro de um campo sem lugar na tela (ex.: logoUrl com logo do site escolhido) vira mensagem geral:
      // salvar nunca pode parecer que não fez nada.
      const hidden = Object.entries(this.schemaErrors()).filter(([f]) => !this.hasSlot(f as FieldName));
      if (hidden.length > 0) this.generalError.set(hidden.map(([, m]) => m).join(' '));
      return;
    }
    // submit(): enquanto a ação roda, `submitting()` fica true (o botão usa isso para desabilitar).
    void submit(this.brandForm, async () => {
      try {
        const saved = await this.api.save(toRequest(this.model(), location.origin));
        this.branding.update(saved); // o painel muda de cor na hora
        this.model.set(toFormModel(saved));
        this.saved.set(true);
      } catch (err) {
        const problem = toApiProblem(err);
        const known = Object.entries(problem.fields).filter(([f]) => this.hasSlot(f as FieldName));
        if (known.length > 0) this.serverErrors.set(Object.fromEntries(known));
        else this.generalError.set(problem.message);
      }
      return undefined;
    });
  }
}
