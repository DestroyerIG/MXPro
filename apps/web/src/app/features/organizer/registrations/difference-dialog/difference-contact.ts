import { formatBrl } from '../../../../shared/format/money';

/**
 * Mensagem para o piloto pagar a diferença da troca de categoria, e os links que abrem o WhatsApp e o e-mail
 * já com ela escrita. O cadastro do piloto não tem telefone: o link do WhatsApp abre a conversa para o
 * organizador escolher o contato.
 */
export interface DifferenceContact {
  pilotName: string;
  pilotEmail: string | null;
  eventName: string;
  categoryName: string;
  /** Total do Pix (diferença + taxa). */
  amountCents: number;
  /** Taxa do Mercado Pago dentro do total (0 no Pix manual). */
  feeCents: number;
  pixCopyPaste: string;
}

export function differenceMessage(c: DifferenceContact): string {
  const firstName = c.pilotName.trim().split(/\s+/)[0] ?? c.pilotName;
  return [
    `Olá, ${firstName}! Sua inscrição no ${c.eventName} foi trocada para a categoria ${c.categoryName}.`,
    c.feeCents > 0
      ? `Falta pagar a diferença de ${formatBrl(c.amountCents - c.feeCents)} (${formatBrl(c.amountCents)} no Pix, com a taxa do Mercado Pago).`
      : `Falta pagar a diferença de ${formatBrl(c.amountCents)}.`,
    `Pix copia e cola: ${c.pixCopyPaste}`,
  ].join('\n\n');
}

/** wa.me sem número: o WhatsApp abre com o texto pronto e pede o contato. */
export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** mailto com assunto e corpo (encodeURIComponent: espaço vira %20, que o mailto entende; "+" não). */
export function mailtoUrl(email: string, subject: string, body: string): string {
  return `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
