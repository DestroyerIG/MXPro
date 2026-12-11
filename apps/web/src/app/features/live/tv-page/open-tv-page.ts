import { DOCUMENT, inject } from '@angular/core';
import type { CanActivateFn } from '@angular/router';

/**
 * Sai do app e abre a página própria da TV (public/telao.html, ADR 0014). É um carregamento de página de verdade
 * (`location`), e não navegação do router, porque aquela página não faz parte do Angular.
 */
export const openTvPage: CanActivateFn = () => {
  const { location } = inject(DOCUMENT);
  location.replace(`/telao.html${location.search}`);
  return false;
};
