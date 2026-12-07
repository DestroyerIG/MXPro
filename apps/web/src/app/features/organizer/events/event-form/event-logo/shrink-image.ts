import { EVENT_LOGO_ERROR_MESSAGE, EVENT_LOGO_MAX_BYTES, EVENT_LOGO_TYPES, type EventLogoType } from '@mxpro/shared';

/** Maior lado, em pixels, da logo enviada (a de tela cheia não precisa de mais que isso). */
export const LOGO_MAX_SIDE = 512;
const JPEG_QUALITY = 0.85;

export interface ShrunkImage {
  contentType: EventLogoType;
  /** Base64 puro (sem o prefixo `data:`), como a API espera. */
  dataBase64: string;
}

/** Imagem já decodificada: o que o canvas precisa para desenhar. */
export interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
  /** Libera a memória da imagem (ImageBitmap tem `close()`). */
  release?: () => void;
}

/**
 * Pontos de contato com o navegador (decodificar e criar canvas). Ficam num objeto para os testes
 * trocarem por versões falsas: o jsdom dos testes não decodifica imagem nem desenha em canvas.
 */
export interface ShrinkEnv {
  decode(file: Blob): Promise<DecodedImage>;
  createCanvas(): HTMLCanvasElement;
}

/** Decodifica com `createImageBitmap` (rápido, fora da thread principal) ou, sem ele, com <img>. */
async function decodeInBrowser(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return { width: bitmap.width, height: bitmap.height, source: bitmap, release: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight, source: img };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const browserEnv: ShrinkEnv = { decode: decodeInBrowser, createCanvas: () => document.createElement('canvas') };

/** Tamanho em bytes de um base64 sem decodificar. */
export function base64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * Reduz a logo no navegador antes de enviar: maior lado até 512 px, PNG (mantém transparência);
 * se ainda passar de 1 MB, JPEG qualidade 0,85 (fundo branco). Qualquer falha vira o erro em pt-BR.
 * Nunca amplia imagens pequenas.
 */
export async function shrinkImage(file: Blob, env: ShrinkEnv = browserEnv): Promise<ShrunkImage> {
  if (!(EVENT_LOGO_TYPES as readonly string[]).includes(file.type)) throw new Error(EVENT_LOGO_ERROR_MESSAGE);

  let image: DecodedImage;
  try {
    image = await env.decode(file);
  } catch {
    throw new Error(EVENT_LOGO_ERROR_MESSAGE);
  }

  try {
    const scale = Math.min(1, LOGO_MAX_SIDE / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = env.createCanvas();
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(EVENT_LOGO_ERROR_MESSAGE);

    const render = (contentType: EventLogoType): ShrunkImage => {
      ctx.clearRect(0, 0, width, height);
      if (contentType === 'image/jpeg') {
        // JPEG não tem transparência: sem fundo, o transparente viraria preto.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(image.source, 0, 0, width, height);
      const dataUrl = canvas.toDataURL(contentType, contentType === 'image/jpeg' ? JPEG_QUALITY : undefined);
      return { contentType, dataBase64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
    };

    const png = render('image/png');
    if (base64Bytes(png.dataBase64) <= EVENT_LOGO_MAX_BYTES) return png;
    const jpeg = render('image/jpeg');
    if (base64Bytes(jpeg.dataBase64) <= EVENT_LOGO_MAX_BYTES) return jpeg;
    throw new Error(EVENT_LOGO_ERROR_MESSAGE);
  } catch {
    // Desenho/encode podem lançar DOMException em inglês (bitmap inválido, pouca memória): sempre a mensagem em pt-BR.
    throw new Error(EVENT_LOGO_ERROR_MESSAGE);
  } finally {
    image.release?.();
  }
}
