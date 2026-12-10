import type { StaffRegistrationDto } from '@mxpro/shared';
import { balanceBadge, filterRegistrations, inspectionBadge, paymentBadge, totals } from './registrations-filter';

const row = (patch: Partial<StaffRegistrationDto>): StaffRegistrationDto => ({
  id: patch.raceNumber ?? 'x',
  raceNumber: '1',
  pilot: { id: 'p', name: 'Piloto', email: 'p@mxpro.test' },
  source: 'PUBLIC',
  category: { id: 'mx2', name: 'MX2' },
  bike: 'Honda',
  team: null,
  whatsapp: null,
  status: 'CONFIRMED',
  paymentReceived: true,
  holdExpiresAt: null,
  inspectionStatus: 'PENDING',
  inspectedAt: null,
  inspectedBy: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  entryFeeCents: 15000,
  balanceCents: 0,
  differencePix: null,
  ...patch,
});

const ROWS = [
  row({ raceNumber: '27', pilot: { id: '1', name: 'Rafael Menezes', email: 'a' }, inspectionStatus: 'APPROVED' }),
  row({ raceNumber: '05', pilot: { id: '2', name: 'Gabriéla Nunes', email: 'b' }, category: { id: 'fem', name: 'Feminino' } }),
  row({ raceNumber: '88', pilot: { id: '3', name: 'Lucas Andrade', email: 'c' }, status: 'PENDING_PAYMENT', paymentReceived: false }),
  row({ raceNumber: '72', pilot: { id: '4', name: 'Marcos Veloso', email: 'd' }, status: 'EXPIRED', paymentReceived: true }),
  row({ raceNumber: '57', pilot: { id: '5', name: 'Diego Fontes', email: 'e' }, status: 'CANCELED', paymentReceived: false }),
  row({ raceNumber: '90', pilot: { id: '6', name: 'Caio Lopes', email: 'f' }, status: 'EXPIRED', paymentReceived: false }),
];
const numbers = (rows: StaffRegistrationDto[]) => rows.map((r) => r.raceNumber);
const f = (patch: Partial<Parameters<typeof filterRegistrations>[1]>) => numbers(filterRegistrations(ROWS, { categoryId: '', quick: 'all', search: '', ...patch }));

describe('filtros da lista de inscritos', () => {
  it('atalhos do PDF: Pagos, Pendentes, Sem vistoria; e "pago sem vaga"', () => {
    expect(f({ quick: 'paid' })).toEqual(['27', '05']);
    expect(f({ quick: 'pending' })).toEqual(['88']);
    expect(f({ quick: 'no-inspection' })).toEqual(['05']);
    expect(f({ quick: 'paid-no-slot' })).toEqual(['72']);
  });

  it('vencidas sem pagamento só aparecem no atalho "Vencidas"; "Todos" mantém o pago sem vaga', () => {
    expect(f({ quick: 'expired' })).toEqual(['90']);
    expect(f({ quick: 'all' })).toEqual(['27', '05', '88', '72', '57']);
  });

  it('categoria e atalho combinam', () => {
    expect(f({ categoryId: 'fem' })).toEqual(['05']);
    expect(f({ categoryId: 'mx2', quick: 'paid' })).toEqual(['27']);
  });

  it('busca: nome por trecho sem acento; número exato (e "5" acha a placa "05")', () => {
    expect(f({ search: 'gabriela' })).toEqual(['05']);
    expect(f({ search: 'MENEZ' })).toEqual(['27']);
    expect(f({ search: '5' })).toEqual(['05']); // não acha o 57
    expect(f({ search: '57' })).toEqual(['57']);
    expect(f({ search: '  ' })).toHaveLength(5); // sem a vencida sem pagamento
  });
});

describe('totais e selos', () => {
  it('rodapé: inscritos ativos, pagos, vistorias aprovadas e pagos sem vaga', () => {
    expect(totals(ROWS)).toEqual({ registered: 3, paid: 2, inspected: 1, paidNoSlot: 1, expired: 1 });
  });

  it('selos de pagamento e de vistoria', () => {
    expect(ROWS.map((r) => paymentBadge(r).label)).toEqual(['Pago', 'Pago', 'Pendente', 'Pago sem vaga', 'Cancelada', 'Vencida']);
    expect(ROWS.map((r) => inspectionBadge(r)?.label ?? null)).toEqual(['Aprovada', 'Pendente', 'Pendente', null, null, null]);
  });
});

describe('selo da diferença de categoria', () => {
  it('falta pagar, devolver ou nada', () => {
    expect(balanceBadge(row({ balanceCents: 5000 }))).toEqual({ label: 'Falta R$ 50,00', tone: 'warn' });
    expect(balanceBadge(row({ balanceCents: -2500 }))).toEqual({ label: 'Devolver R$ 25,00', tone: 'warn' });
    expect(balanceBadge(row({ balanceCents: 0 }))).toBeNull();
    expect(balanceBadge(row({ status: 'PENDING_PAYMENT', balanceCents: null }))).toBeNull();
  });
});
