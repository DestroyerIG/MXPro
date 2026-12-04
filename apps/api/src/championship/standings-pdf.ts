import type { ChampionshipStandingsDto, CategoryStandingsDto, StandingsRowDto } from '@mxpro/shared';
import type { Content, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces.js';
import { dateTimeText } from '../results/official-format.ts';
import { slug } from '../results/official-files.ts';
import type { PdfBranding } from '../results/official-pdf.ts';

/**
 * PDF e nome dos arquivos do ranking do campeonato (fase 7, spec §7.2). `buildStandingsPdfDoc` é pura: só
 * formata o que o service já calculou (nenhuma conta aqui). Os nomes já vêm conforme a regra de nome público.
 */

const MUTED = '#555555';
const TIME_ZONE = 'America/Sao_Paulo';
export const NO_STAGES_TEXT = 'Nenhuma etapa oficializada ainda neste campeonato.';
/** Mais colunas de etapa do que isto não cabem em retrato. */
const LANDSCAPE_AFTER_STAGES = 6;

const th = (text: string, alignment: 'left' | 'right' = 'left'): TableCell => ({ text, style: 'th', alignment });
const num = (text: string): TableCell => ({ text, alignment: 'right' });

/** `campeonato-<nome>-<temporada>-etapa-<N>.<ext>`, ou `...-sem-etapas.<ext>` sem etapa realizada. */
export function standingsFileName(dto: ChampionshipStandingsDto, ext: 'pdf' | 'xlsx'): string {
  const { name, season } = dto.championship;
  const suffix = dto.updatedAfterStage === null ? 'sem-etapas' : `etapa-${dto.updatedAfterStage}`;
  return `campeonato-${slug(name)}-${season}-${suffix}.${ext}`;
}

/** "Atualizado após a Etapa N — gerado em DD/MM/AAAA HH:MM" (horário de Brasília). */
export function standingsHeaderText(dto: ChampionshipStandingsDto): string {
  const generated = `gerado em ${dateTimeText(dto.computedAt, TIME_ZONE)}`;
  return dto.updatedAfterStage === null ? `Nenhuma etapa oficializada — ${generated}` : `Atualizado após a Etapa ${dto.updatedAfterStage} — ${generated}`;
}

function logoOrName(branding: PdfBranding): TableCell {
  const { logo } = branding;
  const margin: [number, number, number, number] = [8, 8, 8, 8];
  if (logo?.kind === 'svg') return { svg: logo.data, fit: [140, 40], margin };
  if (logo) return { image: logo.data, fit: [140, 40], margin };
  return { text: branding.brandName, fontSize: 16, bold: true, color: '#FFFFFF', margin };
}

/** Célula de etapa: pontos; descartada entre parênteses; etapa que a categoria ainda não realizou, "–". */
function stageCell(row: StandingsRowDto, stageNumber: number, held: boolean): TableCell {
  if (!held) return num('–');
  const cell = row.stages.find((s) => s.stageNumber === stageNumber);
  if (!cell) return num('–');
  return num(cell.discarded ? `(${cell.points})` : String(cell.points));
}

function categorySection(category: CategoryStandingsDto, first: boolean): Content {
  return {
    stack: [
      { text: category.categoryName, style: 'h2' },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['auto', 'auto', '*', '*', ...category.stages.map(() => 'auto'), 'auto'],
          body: [
            [th('POS'), th('Nº'), th('PILOTO'), th('EQUIPE'), ...category.stages.map((s) => th(`ET${s.stageNumber}`, 'right')), th('TOTAL', 'right')],
            ...category.rows.map((r): TableCell[] => [
              { text: String(r.position), bold: true },
              { text: r.raceNumber, bold: true },
              r.name,
              r.team ?? '',
              ...category.stages.map((s) => stageCell(r, s.stageNumber, s.held)),
              { text: String(r.total), alignment: 'right', bold: true },
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
    ],
    ...(first ? {} : { pageBreak: 'before' as const }),
  };
}

export function buildStandingsPdfDoc(dto: ChampionshipStandingsDto, branding: PdfBranding): TDocumentDefinitions {
  const { championship } = dto;
  const header: Content = {
    table: {
      widths: ['auto', '*'],
      body: [
        [
          logoOrName(branding),
          {
            stack: [
              { text: `${championship.name} ${championship.season}`, fontSize: 14, bold: true, color: '#FFFFFF' },
              { text: 'CLASSIFICAÇÃO DO CAMPEONATO', fontSize: 11, bold: true, color: '#FFFFFF', characterSpacing: 1 },
            ],
            alignment: 'right',
            margin: [8, 8, 8, 8],
          },
        ],
      ],
    },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => branding.primaryColor },
  };
  const info: Content = { text: standingsHeaderText(dto), color: MUTED, margin: [0, 8, 0, 4] };

  const body: Content[] =
    dto.updatedAfterStage === null
      ? [{ text: NO_STAGES_TEXT, color: MUTED, margin: [0, 12, 0, 0] }]
      : [...dto.categories.map((c, i) => categorySection(c, i === 0)), { text: '( ) = etapa descartada', fontSize: 8, color: MUTED, margin: [0, 8, 0, 0] }];

  const maxStages = Math.max(0, ...dto.categories.map((c) => c.stages.length));
  return {
    info: { title: `Classificação – ${championship.name} ${championship.season}`, author: branding.brandName },
    pageSize: 'A4',
    pageOrientation: maxStages > LANDSCAPE_AFTER_STAGES ? 'landscape' : 'portrait',
    pageMargins: [32, 32, 32, 48],
    content: [header, info, ...body],
    footer: (currentPage: number, pageCount: number) => ({
      columns: [
        { text: `Página ${currentPage} de ${pageCount}`, color: MUTED },
        { text: `Gerado por ${branding.brandName}`, alignment: 'right', color: MUTED },
      ],
      fontSize: 8,
      margin: [32, 16, 32, 0],
    }),
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    styles: {
      h2: { fontSize: 12, bold: true, margin: [0, 14, 0, 4] },
      th: { bold: true, fontSize: 8, color: MUTED },
    },
  };
}
