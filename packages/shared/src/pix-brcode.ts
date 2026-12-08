/**
 * BR Code estático do Pix (padrão EMV do Banco Central). Função pura, sem dependências.
 * Cada campo é ID (2 dígitos) + tamanho (2 dígitos) + valor.
 */

export interface PixBrCodeInput {
  /** Chave Pix do recebedor. */
  key: string;
  /** Nome do recebedor (normalizado e cortado em 25). */
  name: string;
  /** Cidade do recebedor (normalizada e cortada em 15). */
  city: string;
  /** Valor em centavos inteiros. 0 omite o campo de valor. */
  amountCents: number;
  /** Identificador da cobrança (só [A-Za-z0-9], até 25). Vazio vira "***". */
  txid: string;
}

/** CRC16-CCITT-FALSE (polinômio 0x1021, inicial 0xFFFF), 4 hex maiúsculos. */
export function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= (payload.charCodeAt(i) & 0xff) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Maiúsculas, sem acento, só ASCII imprimível; corta em `max` caracteres. */
export function normalizePixText(text: string, max: number): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, max)
    .trim();
}

/** Só [A-Za-z0-9], até 25 caracteres. */
export function normalizePixTxid(txid: string): string {
  return txid.replace(/[^A-Za-z0-9]/g, '').slice(0, 25);
}

function field(id: string, value: string): string {
  return `${id}${value.length.toString().padStart(2, '0')}${value}`;
}

/**
 * Gera o BR Code. Lança Error se a entrada produziria um código inválido (melhor falhar aqui do que
 * entregar ao piloto um QR que o banco recusa): chave não ASCII/com espaço ou acima de 77,
 * nome/cidade vazios após a normalização ou acima de 25/15, valor não inteiro ou negativo.
 */
export function buildPixBrCode(input: PixBrCodeInput): string {
  const key = input.key.trim();
  if (key.length === 0 || key.length > 77 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new Error('Chave Pix inválida para o BR Code: use até 77 caracteres ASCII, sem espaços.');
  }
  const name = normalizePixText(input.name, Number.MAX_SAFE_INTEGER);
  if (name.length === 0 || name.length > 25) {
    throw new Error('Nome do recebedor inválido para o BR Code: use de 1 a 25 caracteres ASCII.');
  }
  const city = normalizePixText(input.city, Number.MAX_SAFE_INTEGER);
  if (city.length === 0 || city.length > 15) {
    throw new Error('Cidade inválida para o BR Code: use de 1 a 15 caracteres ASCII.');
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents < 0) {
    throw new Error('Valor inválido para o BR Code: informe centavos inteiros, não negativos.');
  }
  const txid = normalizePixTxid(input.txid) || '***';
  const merchant = field('00', 'br.gov.bcb.pix') + field('01', key);
  const amount = input.amountCents > 0 ? field('54', (input.amountCents / 100).toFixed(2)) : '';
  const payload =
    field('00', '01') +
    field('26', merchant) +
    field('52', '0000') +
    field('53', '986') +
    amount +
    field('58', 'BR') +
    field('59', name) +
    field('60', city) +
    field('62', field('05', txid)) +
    '6304';
  return payload + crc16Ccitt(payload);
}

/** Campos lidos de um BR Code gerado por `buildPixBrCode`. */
export interface PixBrCodeFields {
  key: string;
  name: string;
  city: string;
  txid: string;
}

/** Lê os campos ID+tamanho+valor de um trecho do BR Code (null se o trecho estiver malformado). */
function readFields(payload: string): Map<string, string> | null {
  const fields = new Map<string, string>();
  let i = 0;
  while (i < payload.length) {
    const id = payload.slice(i, i + 2);
    const size = Number(payload.slice(i + 2, i + 4));
    if (id.length < 2 || !/^\d{2}$/.test(payload.slice(i + 2, i + 4)) || i + 4 + size > payload.length) return null;
    fields.set(id, payload.slice(i + 4, i + 4 + size));
    i += 4 + size;
  }
  return fields;
}

/**
 * Lê chave, nome, cidade e txid de um BR Code estático (o que o banco do pagador vai mostrar).
 * Devolve null se o código estiver malformado ou com CRC errado.
 */
export function readPixBrCode(code: string): PixBrCodeFields | null {
  if (code.length < 8 || crc16Ccitt(code.slice(0, -4)) !== code.slice(-4)) return null;
  const top = readFields(code);
  const merchant = top?.get('26');
  const extra = top?.get('62');
  if (!top || merchant === undefined || extra === undefined) return null;
  const account = readFields(merchant);
  const txid = readFields(extra)?.get('05');
  const key = account?.get('01');
  const name = top.get('59');
  const city = top.get('60');
  if (account?.get('00') !== 'br.gov.bcb.pix' || key === undefined || name === undefined || city === undefined || txid === undefined) {
    return null;
  }
  return { key, name, city, txid };
}
