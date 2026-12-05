import { qrMatrix, qrPngBlob, qrSvgPath } from './qr-code';

describe('qr-code', () => {
  it('a matriz é quadrada e o mesmo texto gera a mesma matriz', () => {
    const a = qrMatrix('https://x.dev/inscricao/abc');
    expect(a.length).toBeGreaterThanOrEqual(21);
    expect(a.every((row) => row.length === a.length)).toBe(true);
    expect(qrMatrix('https://x.dev/inscricao/abc')).toEqual(a);
  });

  it('o SVG tem margem de 4 módulos e um quadrado por módulo escuro', () => {
    const matrix = qrMatrix('texto');
    const { viewBox, d } = qrSvgPath('texto');
    expect(viewBox).toBe(`0 0 ${matrix.length + 8} ${matrix.length + 8}`);
    expect(d.startsWith('M4 4h1v1h-1z')).toBe(true);
    expect(d.split('M').length - 1).toBe(matrix.flat().filter(Boolean).length);
  });

  it('desenha o PNG no canvas: fundo branco, um quadrado por módulo escuro, margem de 4 módulos', async () => {
    // O ambiente de teste não tem canvas real: trocamos por um falso que só anota o que foi desenhado.
    const rects: number[][] = [];
    const ctx = { fillStyle: '', fillRect: (...a: number[]) => rects.push(a) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/png' })));

    const blob = await qrPngBlob('texto', 5);
    const modules = qrMatrix('texto');
    const dark = modules.flat().filter(Boolean).length;
    expect(blob.type).toBe('image/png');
    expect(rects).toHaveLength(dark + 1); // 1 fundo + módulos escuros
    expect(rects[0]).toEqual([0, 0, (modules.length + 8) * 5, (modules.length + 8) * 5]);
    expect(rects[1].slice(0, 2)).toEqual([4 * 5, 4 * 5]);
    vi.restoreAllMocks();
  });
});
