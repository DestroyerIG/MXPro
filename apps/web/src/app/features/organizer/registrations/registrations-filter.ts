import type { StaffRegistrationDto } from '@mxpro/shared';
import { formatBrl } from '../../../shared/format/money';
import type { StatusTone } from '../../../shared/ui/status-badge/status-badge';

/**
 * Filtros e totais da lista de inscritos (PDF, página 5), em funções puras: o componente só liga
 * os signals; a regra de "quem é pago, pendente, sem vistoria" fica aqui, testada.
 */

/** Atalhos da lista: os três do PDF + "pago sem vaga" (aparece só quando existe). */
export type QuickFilter = 'all' | 'paid' | 'pending' | 'no-inspection' | 'paid-no-slot' | 'expired';

export const QUICK_FILTERS: { id: QuickFilter; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'paid', label: 'Pagos' },
  { id: 'pending', label: 'Pendentes' },
  { id: 'no-inspection', label: 'Sem vistoria' },
  { id: 'paid-no-slot', label: 'Pago sem vaga' },
  { id: 'expired', label: 'Vencidas' },
];

export const isPaidNoSlot = (r: StaffRegistrationDto) => r.status === 'EXPIRED' && r.paymentReceived;
/** Reserva vencida sem pagamento recebido (a API só lista as de Pix manual: o comprovante pode chegar atrasado). */
export const isExpiredUnpaid = (r: StaffRegistrationDto) => r.status === 'EXPIRED' && !r.paymentReceived;

function matchesQuick(r: StaffRegistrationDto, filter: QuickFilter): boolean {
  switch (filter) {
    case 'all': // vencidas sem pagamento só aparecem no atalho "Vencidas"; "pago sem vaga" continua à vista
      return !isExpiredUnpaid(r);
    case 'paid':
      return r.status === 'CONFIRMED';
    case 'pending':
      return r.status === 'PENDING_PAYMENT';
    case 'no-inspection': // pago e ainda não vistoriado (é quem a secretaria precisa chamar)
      return r.status === 'CONFIRMED' && r.inspectionStatus === 'PENDING';
    case 'paid-no-slot':
      return isPaidNoSlot(r);
    case 'expired':
      return isExpiredUnpaid(r);
  }
}

/** Sem acento e em minúsculas: "Gabriéla" acha "gabriela". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * Busca por nome ou número (PDF: "Buscar piloto ou número"). Número busca exato ("5" não acha o
 * "57"), porque na pista o número é o identificador; nome busca por trecho, sem acento.
 */
function matchesSearch(r: StaffRegistrationDto, search: string): boolean {
  const q = search.trim();
  if (!q) return true;
  if (/^\d{1,3}$/.test(q)) return r.raceNumber === q || r.raceNumber.replace(/^0+/, '') === q.replace(/^0+/, '');
  return fold(r.pilot.name).includes(fold(q));
}

export function filterRegistrations(
  rows: readonly StaffRegistrationDto[],
  f: { categoryId: string; quick: QuickFilter; search: string },
): StaffRegistrationDto[] {
  return rows.filter((r) => (!f.categoryId || r.category.id === f.categoryId) && matchesQuick(r, f.quick) && matchesSearch(r, f.search));
}

/** Rodapé do PDF: "128 inscritos • 112 pagos • 96 vistorias aprovadas" (inscritos = ativos). */
export function totals(rows: readonly StaffRegistrationDto[]) {
  const active = rows.filter((r) => r.status === 'CONFIRMED' || r.status === 'PENDING_PAYMENT');
  return {
    registered: active.length,
    paid: rows.filter((r) => r.status === 'CONFIRMED').length,
    inspected: rows.filter((r) => r.status === 'CONFIRMED' && r.inspectionStatus === 'APPROVED').length,
    paidNoSlot: rows.filter(isPaidNoSlot).length,
    expired: rows.filter(isExpiredUnpaid).length,
  };
}

/** Selo da coluna Pagamento. */
export function paymentBadge(r: StaffRegistrationDto): { label: string; tone: StatusTone } {
  if (isPaidNoSlot(r)) return { label: 'Pago sem vaga', tone: 'danger' };
  switch (r.status) {
    case 'CONFIRMED':
      // Inscrição feita pela equipe: não passou pelo Pix, mas conta como paga nos totais.
      return r.source === 'MANUAL' ? { label: 'Manual', tone: 'idle' } : { label: 'Pago', tone: 'ok' };
    case 'PENDING_PAYMENT':
      return { label: 'Pendente', tone: 'warn' };
    case 'CANCELED':
      return { label: 'Cancelada', tone: 'idle' };
    case 'EXPIRED':
      return { label: 'Vencida', tone: 'idle' };
  }
}

/** Diferença de valor depois da troca de categoria (só inscrição confirmada com saldo). */
export function balanceBadge(r: StaffRegistrationDto): { label: string; tone: StatusTone } | null {
  const balance = r.balanceCents ?? 0;
  if (balance > 0) return { label: `Falta ${formatBrl(balance)}`, tone: 'warn' };
  if (balance < 0) return { label: `Devolver ${formatBrl(-balance)}`, tone: 'warn' };
  return null;
}

/** Selo da coluna Vistoria (só inscrição paga passa por vistoria). */
export function inspectionBadge(r: StaffRegistrationDto): { label: string; tone: StatusTone } | null {
  if (r.status !== 'CONFIRMED') return r.status === 'PENDING_PAYMENT' ? { label: 'Pendente', tone: 'warn' } : null;
  switch (r.inspectionStatus) {
    case 'APPROVED':
      return { label: 'Aprovada', tone: 'ok' };
    case 'REJECTED':
      return { label: 'Reprovada', tone: 'danger' };
    case 'PENDING':
      return { label: 'Pendente', tone: 'warn' };
  }
}
