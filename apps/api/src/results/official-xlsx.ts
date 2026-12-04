import type { LiveRowStatus, OfficialSnapshot } from '@mxpro/shared';
import ExcelJS from 'exceljs';
import { CORRECTION_LABEL, dateTimeText, dayCellValue, dayText, formatPenalty, gapText, msToDisplay } from './official-format.ts';
import type { PdfRevision } from './official-pdf.ts';

/**
 * Planilha do resultado oficial (spec §5.6), só para o organizador: nome completo e moto, nunca contato nem
 * documento. Números ficam como números (tempos em ms numa coluna oculta ao lado da formatada, pontos inteiros),
 * para quem quiser refazer contas; o texto formatado é o mesmo do PDF e da tela.
 */

const STATUS_LABEL: Record<LiveRowStatus, string> = { CLASSIFIED: 'Classificado', NOT_CLASSIFIED: 'NC', DNS: 'DNS', DSQ: 'DSQ' };
const MAX_SHEET_NAME = 31;

/** Nome de aba aceito pelo Excel: sem `[]:*?/\`, até 31 caracteres e sem repetir outra aba. */
export function sheetName(raw: string, used: Set<string>): string {
  const base = raw.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SHEET_NAME).trim() || 'Bateria';
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    name = `${base.slice(0, MAX_SHEET_NAME - suffix.length).trim()}${suffix}`;
  }
  used.add(name.toLowerCase());
  return name;
}

function addSheet(wb: ExcelJS.Workbook, name: string, columns: { header: string; width: number; hidden?: boolean }[]): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: c.header, width: c.width, hidden: c.hidden ?? false }));
  ws.getRow(1).font = { bold: true };
  return ws;
}

export async function buildOfficialXlsx(snapshot: OfficialSnapshot, revision: PdfRevision): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.title = `Resultado oficial – ${snapshot.event.name} – ${snapshot.category.name} – ${dayText(snapshot.day)} – Revisão ${revision.revision}`;
  wb.created = new Date(revision.officializedAt);
  // As abas fixas reservam o nome antes: uma bateria chamada "Penalidades" não colide com a aba de penalidades.
  const used = new Set(['geral do dia', 'penalidades']);

  for (const heat of snapshot.heats) {
    const ws = addSheet(wb, sheetName(heat.name, used), [
      { header: 'POS', width: 6 },
      { header: 'Nº', width: 6 },
      { header: 'Piloto', width: 28 },
      { header: 'Equipe', width: 20 },
      { header: 'Moto', width: 20 },
      { header: 'Voltas', width: 8 },
      { header: 'Total (ms)', width: 12, hidden: true },
      { header: 'Total', width: 12 },
      { header: 'Melhor (ms)', width: 12, hidden: true },
      { header: 'Melhor', width: 10 },
      { header: 'Dif.', width: 10 },
      { header: 'Penalidade (ms)', width: 14, hidden: true },
      { header: 'Penalidade', width: 11 },
      { header: 'Situação', width: 13 },
      { header: 'Pts', width: 6 },
    ]);
    for (const r of heat.rows) {
      ws.addRow([
        r.position,
        r.raceNumber,
        r.fullName,
        r.team,
        r.bike,
        r.laps,
        r.totalTimeMs,
        r.totalTimeMs === null ? null : msToDisplay(r.totalTimeMs),
        r.bestLapMs,
        r.bestLapMs === null ? null : msToDisplay(r.bestLapMs),
        gapText(r.gap),
        r.penaltyMs,
        r.penaltyMs > 0 ? formatPenalty(r.penaltyMs) : null,
        STATUS_LABEL[r.status],
        r.points,
      ]);
    }
  }

  const day = addSheet(wb, 'Geral do dia', [
    { header: 'POS', width: 6 },
    { header: 'Nº', width: 6 },
    { header: 'Piloto', width: 28 },
    { header: 'Equipe', width: 20 },
    { header: 'Moto', width: 20 },
    ...snapshot.heats.map((h) => ({ header: h.name, width: 12 })),
    { header: 'Total', width: 8 },
  ]);
  for (const r of snapshot.dayStandings) {
    day.addRow([r.position, r.raceNumber, r.fullName, r.team, r.bike, ...r.heats.map(dayCellValue), r.totalPoints]);
  }

  const penalties = addSheet(wb, 'Penalidades', [
    { header: 'Bateria', width: 16 },
    { header: 'Nº', width: 6 },
    { header: 'Piloto', width: 28 },
    { header: 'Tipo', width: 20 },
    { header: 'Penalidade (ms)', width: 14, hidden: true },
    { header: 'Penalidade', width: 11 },
    { header: 'Motivo', width: 60 },
    { header: 'Registrado em', width: 17 },
  ]);
  for (const c of snapshot.corrections) {
    penalties.addRow([
      c.heatName,
      c.raceNumber,
      c.fullName ?? 'Não identificado',
      CORRECTION_LABEL[c.kind],
      c.penaltyMs,
      c.penaltyMs === null ? null : formatPenalty(c.penaltyMs),
      c.reason,
      dateTimeText(c.at, snapshot.event.timeZone),
    ]);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
