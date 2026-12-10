/**
 * Versão curta de um nome para usar em endereço: sem acento, minúsculas, só letras/números e hífen.
 * Ex.: "Master 35+" → "master-35"; "Força Livre" → "forca-livre". Usado no link curto do telão
 * (`/telao/mx2`), que é digitado à mão no navegador da TV.
 */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
