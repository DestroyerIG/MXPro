import qrcode from 'qrcode-generator';

/** Margem branca obrigatória ao redor do código (4 módulos, padrão do QR Code). */
const QUIET = 4;

/** Matriz de módulos do QR. Versão automática (0) e correção "M": o padrão usado pelos bancos para Pix. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** Desenho em SVG: um único <path> com um quadradinho por módulo escuro, já com a margem. */
export function qrSvgPath(text: string): { viewBox: string; d: string } {
  const matrix = qrMatrix(text);
  const size = matrix.length + QUIET * 2;
  let d = '';
  matrix.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (dark) d += `M${c + QUIET} ${r + QUIET}h1v1h-1z`;
    }),
  );
  return { viewBox: `0 0 ${size} ${size}`, d };
}

/** PNG (fundo branco, margem de 4 módulos) desenhado em <canvas>, para baixar e imprimir. */
export function qrPngBlob(text: string, moduleSize = 10): Promise<Blob> {
  const matrix = qrMatrix(text);
  const size = (matrix.length + QUIET * 2) * moduleSize;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('Canvas indisponível'));
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  matrix.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (dark) ctx.fillRect((c + QUIET) * moduleSize, (r + QUIET) * moduleSize, moduleSize, moduleSize);
    }),
  );
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Falha ao gerar o PNG'))), 'image/png'),
  );
}
