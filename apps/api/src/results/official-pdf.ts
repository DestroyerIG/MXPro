import { createRequire } from 'node:module';
import {
  type AnyOfficialSnapshot,
  type EnduroOfficialSnapshot,
  type OfficialCorrectionKind,
  type OfficialSnapshot,
  type PublicNameDisplay,
  isEnduroSnapshot,
  publicDisplayName,
} from '@mxpro/shared';
import pdfmake from 'pdfmake';
import type { Content, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces.js';
import {
  CORRECTION_LABEL,
  ENDURO_STATUS_LABEL,
  chPenaltyText,
  dateTimeText,
  dayCellValue,
  dayText,
  formatPenalty,
  gapText,
  minuteToHHmm,
  msToDisplay,
  positionText,
} from './official-format.ts';

/**
 * PDF do resultado oficial (spec §5.6). `buildOfficialPdfDoc` é pura: só monta a definição do documento a
 * partir do snapshot congelado (nada de recalcular posição, pontos ou diferença). LGPD: o PDF é público, então
 * leva só nº, nome conforme `publicNameDisplay`, equipe, dados de prova e motivos; nunca a moto nem contato.
 */

export interface PdfRevision {
  revision: number;
  officializedAt: number;
  reopened: boolean;
  /** Número da revisão seguinte, quando já existe. */
  supersededBy: number | null;
}

export type PdfLogo = { kind: 'png' | 'jpeg' | 'svg'; data: string };

export interface PdfBranding {
  brandName: string;
  primaryColor: string;
  /** PNG/JPEG como data URL; SVG como o texto do arquivo. Null: sai o `brandName` em texto. */
  logo: PdfLogo | null;
  nameMode: PublicNameDisplay;
}

/** Paisagem quando a geral do dia tiver mais de 5 baterias (colunas B1…Bn não cabem em retrato). */
const LANDSCAPE_AFTER_HEATS = 5;
const MUTED = '#555555';
const PUBLIC_CORRECTIONS = new Set<OfficialCorrectionKind>(['PENALTY', 'DSQ', 'DISCARD']);

const th = (text: string, alignment: 'left' | 'right' = 'left'): TableCell => ({ text, style: 'th', alignment });
const num = (text: string): TableCell => ({ text, alignment: 'right' });

function logoOrName(branding: PdfBranding): TableCell {
  const { logo } = branding;
  const margin: [number, number, number, number] = [8, 8, 8, 8];
  if (logo?.kind === 'svg') return { svg: logo.data, fit: [140, 40], margin };
  if (logo) return { image: logo.data, fit: [140, 40], margin };
  return { text: branding.brandName, fontSize: 16, bold: true, color: '#FFFFFF', margin };
}

function watermarkText(revision: PdfRevision): string | null {
  if (!revision.reopened) return null;
  return revision.supersededBy === null ? 'REABERTO' : `SUBSTITUÍDO PELA REVISÃO ${revision.supersededBy}`;
}

function pdfHeader(eventName: string, branding: PdfBranding): Content {
  return {
    table: {
      widths: ['auto', '*'],
      body: [
        [
          logoOrName(branding),
          {
            stack: [
              { text: eventName, fontSize: 14, bold: true, color: '#FFFFFF' },
              { text: 'RESULTADO OFICIAL', fontSize: 11, bold: true, color: '#FFFFFF', characterSpacing: 1 },
            ],
            alignment: 'right',
            margin: [8, 8, 8, 8],
          },
        ],
      ],
    },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => branding.primaryColor },
  };
}

function pdfInfo(day: string, categoryName: string, event: { timeZone: string }, revision: PdfRevision): Content {
  return {
    columns: [
      { text: [{ text: categoryName, bold: true }, `  ·  ${dayText(day)}  ·  Revisão ${revision.revision}`] },
      { text: `Oficializado em ${dateTimeText(revision.officializedAt, event.timeZone)}`, alignment: 'right', color: MUTED },
    ],
    margin: [0, 8, 0, 4],
  };
}

const pdfFooter = (branding: PdfBranding) => (currentPage: number, pageCount: number) => ({
  columns: [
    { text: `Página ${currentPage} de ${pageCount}`, color: MUTED },
    { text: `Gerado por ${branding.brandName}`, alignment: 'right' as const, color: MUTED },
  ],
  fontSize: 8,
  margin: [32, 16, 32, 0] as [number, number, number, number],
});

const PDF_STYLES = {
  h2: { fontSize: 12, bold: true, margin: [0, 14, 0, 4] as [number, number, number, number] },
  th: { bold: true, fontSize: 8, color: MUTED },
};

export function buildOfficialPdfDoc(snapshot: OfficialSnapshot, revision: PdfRevision, branding: PdfBranding): TDocumentDefinitions {
  const name = (fullName: string) => publicDisplayName(fullName, branding.nameMode);
  const { event, category, heats, dayStandings, corrections } = snapshot;

  const header = pdfHeader(event.name, branding);
  const info = pdfInfo(snapshot.day, category.name, event, revision);

  const heatSections: Content[] = heats.map((heat) => ({
    stack: [
      { text: heat.name, style: 'h2' },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['auto', 'auto', '*', '*', 'auto', 'auto', 'auto', 'auto', 'auto'],
          body: [
            [th('POS'), th('Nº'), th('PILOTO'), th('EQUIPE'), th('VOLTAS', 'right'), th('TOTAL', 'right'), th('MELHOR', 'right'), th('DIF.', 'right'), th('PTS', 'right')],
            ...heat.rows.map((r): TableCell[] => [
              { text: positionText(r.position, r.status), bold: true },
              { text: r.raceNumber, bold: true },
              name(r.fullName),
              r.team ?? '',
              num(String(r.laps)),
              num(r.totalTimeMs === null ? '-' : msToDisplay(r.totalTimeMs)),
              num(r.bestLapMs === null ? '-' : msToDisplay(r.bestLapMs)),
              num(gapText(r.gap)),
              num(String(r.points)),
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
    ],
  }));

  const daySection: Content = {
    stack: [
      { text: 'Geral do dia', style: 'h2' },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['auto', 'auto', '*', '*', ...heats.map(() => 'auto'), 'auto'],
          body: [
            [th('POS'), th('Nº'), th('PILOTO'), th('EQUIPE'), ...heats.map((_, i) => th(`B${i + 1}`, 'right')), th('TOTAL', 'right')],
            ...dayStandings.map((r): TableCell[] => [
              { text: r.position === null ? '-' : String(r.position), bold: true },
              { text: r.raceNumber, bold: true },
              name(r.fullName),
              r.team ?? '',
              // Igual à tela: pontos de quem foi classificado; DSQ/NC/DNS no lugar dos outros.
              ...r.heats.map((h) => num(String(dayCellValue(h) ?? '-'))),
              { text: String(r.totalPoints), alignment: 'right', bold: true },
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
      { text: heats.map((h, i) => `B${i + 1} = ${h.name}`).join('   '), fontSize: 8, color: MUTED, margin: [0, 4, 0, 0] },
    ],
  };

  // O PDF é público: só penalidades, desclassificações e descartes (spec §5.4/§5.6). Desfazer e vincular são
  // notas internas do organizador e ficam só na planilha.
  const published = corrections.filter((c) => PUBLIC_CORRECTIONS.has(c.kind));
  const correctionsSection: Content = {
    stack: [
      { text: 'Penalidades e desclassificações', style: 'h2' },
      published.length === 0
        ? { text: 'Nenhuma penalidade ou correção registrada.', color: MUTED }
        : {
            table: {
              headerRows: 1,
              dontBreakRows: true,
              widths: ['auto', 'auto', 'auto', 'auto', 'auto', '*'],
              body: [
                [th('BATERIA'), th('Nº'), th('PILOTO'), th('TIPO'), th('PENALIDADE', 'right'), th('MOTIVO')],
                ...published.map((c): TableCell[] => [
                  c.heatName,
                  { text: c.raceNumber, bold: true },
                  c.fullName === null ? 'Não identificado' : name(c.fullName),
                  CORRECTION_LABEL[c.kind],
                  num(c.penaltyMs === null ? '-' : formatPenalty(c.penaltyMs)),
                  c.reason,
                ]),
              ],
            },
            layout: 'lightHorizontalLines',
          },
    ],
  };

  const watermark = watermarkText(revision);
  return {
    info: { title: `Resultado oficial – ${event.name} – ${category.name} – ${dayText(snapshot.day)} – Revisão ${revision.revision}`, author: branding.brandName },
    pageSize: 'A4',
    pageOrientation: heats.length > LANDSCAPE_AFTER_HEATS ? 'landscape' : 'portrait',
    pageMargins: [32, 32, 32, 48],
    ...(watermark ? { watermark: { text: watermark, color: '#B91C1C', opacity: 0.15, bold: true } } : {}),
    content: [header, info, ...heatSections, daySection, correctionsSection],
    footer: pdfFooter(branding),
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    styles: PDF_STYLES,
  };
}

/** Tempo de especial em texto; "-" quando não há tempo. */
const timeCell = (ms: number | null) => num(ms === null ? '-' : msToDisplay(ms));

/** Dif. do Enduro: "-" para o líder e para quem não completou; senão "+m:ss.mmm". */
const enduroGap = (ms: number | null) => (ms === null ? '-' : `+${msToDisplay(ms)}`);

/** Paisagem quando o Enduro tem mais de 4 colunas de tempo (ES1…ESn e Penal. CH não cabem em retrato). */
const ENDURO_LANDSCAPE_AFTER_SPECIALS = 4;

/** Valor de uma correção: duração da especial, ou horário "HH:mm" da passagem no CH. */
const correctionCell = (kind: 'SPECIAL' | 'CONTROL' | undefined, ms: number | null) =>
  kind === 'CONTROL' && ms !== null ? num(minuteToHHmm(Math.floor(ms / 60_000))) : timeCell(ms);

/**
 * PDF do Enduro (spec §6.5): Pos, Nº, Piloto, Equipe, ES1…ESn, Penal. CH (só com CH na config), Total, Dif. e
 * Pts, e a seção "Correções de tempo". Puro, como o do motocross. "Não completou" ou "Fora do tempo máximo"
 * aparecem no lugar da posição. Snapshot antigo, sem CH, sai como antes.
 */
export function buildEnduroPdfDoc(snapshot: EnduroOfficialSnapshot, revision: PdfRevision, branding: PdfBranding): TDocumentDefinitions {
  const name = (fullName: string) => publicDisplayName(fullName, branding.nameMode);
  const { event, category, specials, enduroRows, corrections } = snapshot;
  const hasControls = (snapshot.controls ?? []).length > 0;
  const timeColumns = specials.length + (hasControls ? 1 : 0);

  const results: Content = {
    stack: [
      { text: 'Resultado do dia', style: 'h2' },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['auto', 'auto', '*', '*', ...Array.from({ length: timeColumns }, () => 'auto'), 'auto', 'auto', 'auto'],
          body: [
            [
              th('POS'),
              th('Nº'),
              th('PILOTO'),
              th('EQUIPE'),
              ...specials.map((s) => th(s.name, 'right')),
              ...(hasControls ? [th('PENAL. CH', 'right')] : []),
              th('TOTAL', 'right'),
              th('DIF.', 'right'),
              th('PTS', 'right'),
            ],
            ...enduroRows.map((r): TableCell[] => [
              { text: r.position === null ? ENDURO_STATUS_LABEL[r.status] : String(r.position), bold: true },
              { text: r.raceNumber, bold: true },
              name(r.fullName),
              r.team ?? '',
              ...r.specials.map(timeCell),
              ...(hasControls ? [num(chPenaltyText(r.chPenaltyMs ?? 0))] : []),
              timeCell(r.totalMs),
              num(enduroGap(r.gapMs)),
              num(String(r.points)),
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
    ],
  };

  const correctionsSection: Content = {
    stack: [
      { text: 'Correções de tempo', style: 'h2' },
      corrections.length === 0
        ? { text: 'Nenhuma correção de tempo registrada.', color: MUTED }
        : {
            table: {
              headerRows: 1,
              dontBreakRows: true,
              widths: ['auto', 'auto', 'auto', 'auto', 'auto', '*'],
              body: [
                [th('Nº'), th('PILOTO'), th(hasControls ? 'ESPECIAL / CH' : 'ESPECIAL'), th('ANTES', 'right'), th('DEPOIS', 'right'), th('MOTIVO')],
                ...corrections.map((c): TableCell[] => [
                  { text: c.raceNumber, bold: true },
                  name(c.fullName),
                  c.specialName,
                  correctionCell(c.kind, c.beforeMs),
                  c.afterMs === null ? num('apagado') : correctionCell(c.kind, c.afterMs),
                  c.reason,
                ]),
              ],
            },
            layout: 'lightHorizontalLines',
          },
    ],
  };

  const watermark = watermarkText(revision);
  return {
    info: { title: `Resultado oficial – ${event.name} – ${category.name} – ${dayText(snapshot.day)} – Revisão ${revision.revision}`, author: branding.brandName },
    pageSize: 'A4',
    pageOrientation: timeColumns > ENDURO_LANDSCAPE_AFTER_SPECIALS ? 'landscape' : 'portrait',
    pageMargins: [32, 32, 32, 48],
    ...(watermark ? { watermark: { text: watermark, color: '#B91C1C', opacity: 0.15, bold: true } } : {}),
    content: [pdfHeader(event.name, branding), pdfInfo(snapshot.day, category.name, event, revision), results, correctionsSection],
    footer: pdfFooter(branding),
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    styles: PDF_STYLES,
  };
}

/** Monta o documento certo para o snapshot: o antigo, sem `kind`, é motocross. */
export function buildAnyPdfDoc(snapshot: AnyOfficialSnapshot, revision: PdfRevision, branding: PdfBranding): TDocumentDefinitions {
  return isEnduroSnapshot(snapshot) ? buildEnduroPdfDoc(snapshot, revision, branding) : buildOfficialPdfDoc(snapshot, revision, branding);
}

// ─── Renderização (Node) ────────────────────────────────────────────────────────────────────────

let configured = false;

/**
 * Configura o `pdfmake` uma vez: a Roboto que vem no pacote (acentos do pt-BR) e políticas fechadas. O PDF
 * nunca busca nada na rede (o logo chega pronto, como data URL ou texto SVG) e só lê do disco as fontes.
 */
function configure(): void {
  if (configured) return;
  const require = createRequire(import.meta.url);
  // Caminhos absolutos dos .ttf da Roboto no pacote ({ Roboto: { normal, bold, italics, bolditalics } }).
  const fonts = require('pdfmake/fonts/Roboto') as Record<string, Record<'normal' | 'bold' | 'italics' | 'bolditalics', string>>;
  const fontFiles = new Set(Object.values(fonts).flatMap((f) => Object.values(f)));
  pdfmake.setFonts(fonts);
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path) => fontFiles.has(path));
  configured = true;
}

/** Gera o PDF em memória. */
export async function renderPdf(doc: TDocumentDefinitions): Promise<Buffer> {
  configure();
  return pdfmake.createPdf(doc).getBuffer();
}
