import { ENDURO_GRID_METHOD_LABELS, type EnduroStartGridDto } from '@mxpro/shared';
import type { Content, TDocumentDefinitions, TableCell } from 'pdfmake/interfaces.js';
import { dateTimeText, dayText } from '../results/official-format.ts';
import { slug } from '../results/official-files.ts';
import type { PdfBranding } from '../results/official-pdf.ts';

/**
 * PDF do grid de largada do Enduro, para imprimir. `buildEnduroGridPdfDoc` é pura: só formata o que o service
 * já montou. É documento da equipe (impresso na secretaria), por isso traz o nome completo do piloto.
 */

const MUTED = '#555555';

const th = (text: string): TableCell => ({ text, style: 'th' });

/** `grid-largada-<evento>-<categoria>-<dia>.pdf`, sem acento (seguro no `Content-Disposition`). */
export const enduroGridFileName = (dto: Pick<EnduroStartGridDto, 'eventName' | 'categoryName' | 'day'>): string =>
  `grid-largada-${slug(dto.eventName)}-${slug(dto.categoryName)}-${dto.day}.pdf`;

/** Horário (HH:mm:ss) no fuso do evento. */
function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

function logoOrName(branding: PdfBranding): TableCell {
  const { logo } = branding;
  const margin: [number, number, number, number] = [8, 8, 8, 8];
  if (logo?.kind === 'svg') return { svg: logo.data, fit: [140, 40], margin };
  if (logo) return { image: logo.data, fit: [140, 40], margin };
  return { text: branding.brandName, fontSize: 16, bold: true, color: '#FFFFFF', margin };
}

export function buildEnduroGridPdfDoc(dto: EnduroStartGridDto, branding: PdfBranding): TDocumentDefinitions {
  const generated = dto.generated!;
  const title = `Grid de largada — ${dto.categoryName} — ${dayText(dto.day)}`;
  const header: Content = {
    table: {
      widths: ['auto', '*'],
      body: [
        [
          logoOrName(branding),
          {
            stack: [
              { text: dto.eventName, fontSize: 14, bold: true, color: '#FFFFFF' },
              { text: 'GRID DE LARGADA', fontSize: 11, bold: true, color: '#FFFFFF', characterSpacing: 1 },
            ],
            alignment: 'right',
            margin: [8, 8, 8, 8],
          },
        ],
      ],
    },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => branding.primaryColor },
  };
  const slot = generated.ridersPerSlot === 1 ? '1 piloto' : `${generated.ridersPerSlot} pilotos`;
  const footerInfo =
    `Ordem: ${ENDURO_GRID_METHOD_LABELS[generated.method]}${generated.seed !== null ? ` (semente ${generated.seed})` : ''} • ` +
    `primeira largada ${generated.firstStart} • intervalo ${generated.intervalSeconds} s • ${slot} por horário • ` +
    `gerado em ${dateTimeText(Date.parse(generated.generatedAt), dto.timeZone)}${generated.generatedBy ? ` por ${generated.generatedBy.name}` : ''}`;

  return {
    info: { title, author: branding.brandName },
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [32, 32, 32, 48],
    content: [
      header,
      { text: title, style: 'h1' },
      {
        table: {
          headerRows: 1,
          dontBreakRows: true,
          widths: ['auto', 'auto', '*', '*'],
          body: [
            [th('HORÁRIO'), th('Nº'), th('PILOTO'), th('EQUIPE')],
            ...dto.positions.map((p): TableCell[] => [
              { text: clock(p.startAt, dto.timeZone), bold: true },
              { text: p.raceNumber, bold: true },
              p.active ? p.pilotName : { text: `${p.pilotName} (inscrição inativa)`, decoration: 'lineThrough', color: MUTED },
              p.team ?? '',
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
      },
      { text: footerInfo, fontSize: 8, color: MUTED, margin: [0, 10, 0, 0] },
    ],
    footer: (currentPage: number, pageCount: number) => ({
      columns: [
        { text: `Página ${currentPage} de ${pageCount}`, color: MUTED },
        { text: `Gerado por ${branding.brandName}`, alignment: 'right', color: MUTED },
      ],
      fontSize: 8,
      margin: [32, 16, 32, 0],
    }),
    defaultStyle: { font: 'Roboto', fontSize: 10 },
    styles: {
      h1: { fontSize: 13, bold: true, margin: [0, 12, 0, 8] },
      th: { bold: true, fontSize: 8, color: MUTED },
    },
  };
}
