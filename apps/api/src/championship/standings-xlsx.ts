import type { ChampionshipStandingsDto } from '@mxpro/shared';
import ExcelJS from 'exceljs';
import { sheetName } from '../results/official-xlsx.ts';
import { NO_STAGES_TEXT, standingsHeaderText } from './standings-pdf.ts';

/**
 * Planilha do ranking do campeonato (fase 7, spec §7.2): uma aba por categoria. Pontos e total ficam como
 * números; a etapa não realizada fica vazia e a coluna "Descartes" lista as etapas descartadas. Os valores são
 * os mesmos de `GET /standings` (nome conforme a regra de nome público).
 */
export async function buildStandingsXlsx(dto: ChampionshipStandingsDto): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.title = `Classificação – ${dto.championship.name} ${dto.championship.season}`;
  wb.description = standingsHeaderText(dto);
  wb.created = new Date(dto.computedAt);
  const used = new Set<string>();

  for (const category of dto.categories) {
    // Linha 1: quando o ranking foi atualizado (visível a quem abre o arquivo); linha 2: cabeçalho das colunas.
    const ws = wb.addWorksheet(sheetName(category.categoryName, used), { views: [{ state: 'frozen', ySplit: 2 }] });
    const columns = [
      { header: 'POS', width: 6 },
      { header: 'Nº', width: 6 },
      { header: 'Piloto', width: 28 },
      { header: 'Equipe', width: 20 },
      ...category.stages.map((s) => ({ header: `ET${s.stageNumber}`, width: 8 })),
      { header: 'Total', width: 8 },
      { header: 'Descartes', width: 16 },
    ];
    columns.forEach((c, i) => (ws.getColumn(i + 1).width = c.width));
    ws.addRow([standingsHeaderText(dto)]).font = { bold: true };
    ws.addRow(columns.map((c) => c.header)).font = { bold: true };
    for (const r of category.rows) {
      const discarded = r.stages.filter((s) => s.discarded).map((s) => `ET${s.stageNumber}`);
      ws.addRow([
        r.position,
        r.raceNumber,
        r.name,
        r.team,
        ...category.stages.map((s) => r.stages.find((c) => c.stageNumber === s.stageNumber)?.points ?? null),
        r.total,
        discarded.join(', ') || null,
      ]);
    }
  }

  // Um arquivo xlsx sem nenhuma aba não abre no Excel: sem categoria, uma aba só com o aviso.
  if (dto.categories.length === 0) wb.addWorksheet('Classificação').addRow([NO_STAGES_TEXT]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
