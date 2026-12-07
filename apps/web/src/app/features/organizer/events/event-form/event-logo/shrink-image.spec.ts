import { EVENT_LOGO_ERROR_MESSAGE, EVENT_LOGO_MAX_BYTES } from '@mxpro/shared';
import { type DecodedImage, LOGO_MAX_SIDE, type ShrinkEnv, base64Bytes, shrinkImage } from './shrink-image';

/** Canvas falso: guarda o que foi pedido e devolve um "data URL" do tamanho combinado para cada formato. */
function fakeEnv(decoded: { width: number; height: number }, sizes: { png: number; jpeg: number }) {
  const calls = { drawn: [] as number[][], toDataURL: [] as (string | number | undefined)[][], fills: 0, released: 0 };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      clearRect: () => undefined,
      fillRect: () => {
        calls.fills += 1;
      },
      fillStyle: '',
      drawImage: (_s: unknown, x: number, y: number, w: number, h: number) => calls.drawn.push([x, y, w, h]),
    }),
    toDataURL: (type: string, quality?: number) => {
      calls.toDataURL.push([type, quality]);
      const bytes = type === 'image/png' ? sizes.png : sizes.jpeg;
      return `data:${type};base64,${'A'.repeat(Math.ceil((bytes * 4) / 3))}`;
    },
  };
  const env: ShrinkEnv = {
    decode: async (): Promise<DecodedImage> => ({
      ...decoded,
      source: {} as CanvasImageSource,
      release: () => {
        calls.released += 1;
      },
    }),
    createCanvas: () => canvas as unknown as HTMLCanvasElement,
  };
  return { env, canvas, calls };
}

const file = (type: string) => new File(['x'], 'logo', { type });

describe('shrinkImage', () => {
  it('base64Bytes conta os bytes decodificados, com e sem preenchimento', () => {
    expect(base64Bytes('AAAA')).toBe(3);
    expect(base64Bytes('AAA=')).toBe(2);
    expect(base64Bytes('AA==')).toBe(1);
  });

  it('recusa o que não é PNG, JPG ou WebP com a mensagem em português', async () => {
    const { env } = fakeEnv({ width: 10, height: 10 }, { png: 10, jpeg: 10 });
    await expect(shrinkImage(file('image/svg+xml'), env)).rejects.toThrow(EVENT_LOGO_ERROR_MESSAGE);
    await expect(shrinkImage(file('text/plain'), env)).rejects.toThrow('Envie uma imagem PNG, JPG ou WebP de até 1 MB.');
  });

  it('imagem que não decodifica vira o mesmo erro', async () => {
    const env: ShrinkEnv = { decode: () => Promise.reject(new Error('corrompida')), createCanvas: () => document.createElement('canvas') };
    await expect(shrinkImage(file('image/png'), env)).rejects.toThrow(EVENT_LOGO_ERROR_MESSAGE);
  });

  it('reduz o maior lado para 512 px mantendo a proporção e entrega PNG', async () => {
    const { env, canvas, calls } = fakeEnv({ width: 2048, height: 1024 }, { png: 5000, jpeg: 1000 });
    const result = await shrinkImage(file('image/jpeg'), env);
    expect(result.contentType).toBe('image/png');
    expect(canvas.width).toBe(LOGO_MAX_SIDE);
    expect(canvas.height).toBe(256);
    expect(calls.drawn).toEqual([[0, 0, 512, 256]]);
    expect(result.dataBase64).not.toContain('data:');
    expect(calls.released).toBe(1);
  });

  it('não amplia imagem pequena', async () => {
    const { env, canvas } = fakeEnv({ width: 100, height: 40 }, { png: 500, jpeg: 100 });
    await shrinkImage(file('image/webp'), env);
    expect([canvas.width, canvas.height]).toEqual([100, 40]);
  });

  it('PNG acima de 1 MB: refaz em JPEG qualidade 0,85 com fundo branco', async () => {
    const { env, calls } = fakeEnv({ width: 512, height: 512 }, { png: EVENT_LOGO_MAX_BYTES + 3000, jpeg: 200_000 });
    const result = await shrinkImage(file('image/png'), env);
    expect(result.contentType).toBe('image/jpeg');
    expect(calls.toDataURL).toEqual([
      ['image/png', undefined],
      ['image/jpeg', 0.85],
    ]);
    expect(calls.fills).toBe(1);
  });

  it('falha ao desenhar (DOMException do navegador) vira a mensagem em português', async () => {
    const { env, canvas } = fakeEnv({ width: 100, height: 100 }, { png: 10, jpeg: 10 });
    canvas.toDataURL = () => {
      throw new DOMException('The canvas has been tainted', 'SecurityError');
    };
    await expect(shrinkImage(file('image/png'), env)).rejects.toThrow(EVENT_LOGO_ERROR_MESSAGE);
  });

  it('se nem o JPEG cabe em 1 MB, recusa', async () => {
    const { env } = fakeEnv({ width: 512, height: 512 }, { png: EVENT_LOGO_MAX_BYTES + 3000, jpeg: EVENT_LOGO_MAX_BYTES + 3000 });
    await expect(shrinkImage(file('image/png'), env)).rejects.toThrow(EVENT_LOGO_ERROR_MESSAGE);
  });
});
