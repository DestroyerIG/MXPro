/** Endereço público de inscrição do evento. A origem vem do site em uso (nada de domínio fixo). */
export function registrationUrl(eventId: string, origin: string = location.origin): string {
  return `${origin}/inscricao/${eventId}`;
}

/** Nome em formato seguro para arquivo: sem acentos, minúsculo, hifens no lugar de espaços e barras. */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
