import { type Branding, type PublicNameDisplay, type UpdateBrandingRequest } from '@mxpro/shared';

/** Logos que acompanham o próprio site (pasta public/brand). */
export const LOGO_PATHS = {
  WHITE: '/brand/logo-horizontal-branca.png',
  COLOR: '/brand/logo-horizontal-colorida.png',
} as const;

/** Opção escolhida nos rádios do logo. */
export type LogoChoice = 'NONE' | 'WHITE' | 'COLOR' | 'OTHER';

/** Estado do formulário. Tudo texto: é o que os campos de verdade guardam. */
export interface BrandFormModel {
  brandName: string;
  brandNameAccent: string;
  primaryColor: string;
  logoChoice: LogoChoice;
  /** Só vale quando `logoChoice === 'OTHER'`. */
  logoCustomUrl: string;
  publicNameDisplay: PublicNameDisplay;
}

/**
 * Marca vinda da API -> estado do formulário. Se o logo termina num dos caminhos do próprio site
 * (qualquer origem), marca o rádio correspondente; qualquer outro endereço vira "Outro endereço".
 */
export function toFormModel(branding: Branding): BrandFormModel {
  let logoChoice: LogoChoice = 'NONE';
  let logoCustomUrl = '';
  const url = branding.logoUrl;
  if (url) {
    if (url.endsWith(LOGO_PATHS.WHITE)) logoChoice = 'WHITE';
    else if (url.endsWith(LOGO_PATHS.COLOR)) logoChoice = 'COLOR';
    else {
      logoChoice = 'OTHER';
      logoCustomUrl = url;
    }
  }
  return {
    brandName: branding.brandName,
    brandNameAccent: branding.brandNameAccent ?? '',
    primaryColor: branding.primaryColor,
    logoChoice,
    logoCustomUrl,
    publicNameDisplay: branding.publicNameDisplay,
  };
}

/**
 * Estado do formulário -> corpo do PUT. Os logos do site vão como URL absoluta porque o schema exige
 * https (o `origin` é passado de fora para a função continuar pura e fácil de testar).
 */
export function toRequest(model: BrandFormModel, origin: string): UpdateBrandingRequest {
  let logoUrl: string | null;
  switch (model.logoChoice) {
    case 'NONE':
      logoUrl = null;
      break;
    case 'OTHER':
      logoUrl = model.logoCustomUrl;
      break;
    default:
      logoUrl = origin + LOGO_PATHS[model.logoChoice];
  }
  return {
    brandName: model.brandName,
    brandNameAccent: model.brandNameAccent,
    primaryColor: model.primaryColor,
    logoUrl,
    publicNameDisplay: model.publicNameDisplay,
  };
}
