import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createSupabaseMusicStorage, isMp3 } from '../src/music/music-storage.ts';

/** Músicas do telão no Supabase Storage (ADR 0015), com a rede simulada. */

const URL_BASE = 'https://proj.supabase.co';
const KEY = 'sb_secret_abc';

function storageWith(respond: () => Response | Promise<Response>) {
  const fetchFn = vi.fn<typeof fetch>(async () => respond());
  const storage = createSupabaseMusicStorage({ url: URL_BASE, secretKey: KEY, bucket: 'musicas' }, fetchFn);
  const call = () => {
    const [url, init] = fetchFn.mock.calls[0]!;
    return { url, method: init?.method, headers: new Headers(init?.headers), body: init?.body };
  };
  return { storage, fetchFn, call };
}

describe('configuração', () => {
  const base = { DATABASE_URL: 'postgresql://u:p@localhost:5433/db' };

  it('sem as variáveis, fica desligado; com as duas, liga (o bucket tem nome padrão)', () => {
    expect(loadConfig(base).musicStorage).toBeNull();
    const on = { ...base, SUPABASE_URL: `${URL_BASE}/`, SUPABASE_SECRET_KEY: KEY };
    expect(loadConfig(on).musicStorage).toEqual({ url: URL_BASE, secretKey: KEY, bucket: 'telao-musicas' });
    expect(loadConfig({ ...on, MUSIC_BUCKET: 'outro' }).musicStorage?.bucket).toBe('outro');
  });

  it('variável vazia vale como não preenchida (a API não deixa de subir por isso)', () => {
    expect(loadConfig({ ...base, SUPABASE_URL: '', SUPABASE_SECRET_KEY: ' ', MUSIC_BUCKET: '' }).musicStorage).toBeNull();
  });

  it('só uma das duas: erro dizendo qual falta', () => {
    expect(() => loadConfig({ ...base, SUPABASE_URL: URL_BASE })).toThrow(/SUPABASE_SECRET_KEY/);
    expect(() => loadConfig({ ...base, SUPABASE_SECRET_KEY: KEY })).toThrow(/SUPABASE_URL/);
  });
});

describe('Supabase Storage', () => {
  it('pede o endereço temporário de envio com a chave no cabeçalho', async () => {
    const { storage, call } = storageWith(() => Response.json({ url: '/object/upload/sign/musicas/a.mp3?token=t' }));
    expect(await storage.createUploadUrl('a.mp3')).toBe(`${URL_BASE}/storage/v1/object/upload/sign/musicas/a.mp3?token=t`);
    expect(call()).toMatchObject({ url: `${URL_BASE}/storage/v1/object/upload/sign/musicas/a.mp3`, method: 'POST' });
    expect(call().headers.get('apikey')).toBe(KEY);
    expect(call().headers.get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('confere tamanho e começo do arquivo lendo só um pedaço', async () => {
    const head = new Uint8Array([0x49, 0x44, 0x33, 4]);
    const partial = storageWith(() => new Response(head, { status: 206, headers: { 'content-range': 'bytes 0-15/4000000' } }));
    expect(await partial.storage.inspect('a.mp3')).toEqual({ sizeBytes: 4_000_000, head });
    expect(partial.call().url).toBe(`${URL_BASE}/storage/v1/object/musicas/a.mp3`);
    expect(partial.call().headers.get('range')).toBe('bytes=0-15');
  });

  it('servidor que ignora o pedaço: usa o tamanho total e larga o resto', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(64).fill(7)), cancel });
    const { storage } = storageWith(() => new Response(body, { status: 200, headers: { 'content-length': '5000' } }));
    expect(await storage.inspect('a.mp3')).toEqual({ sizeBytes: 5000, head: new Uint8Array(16).fill(7) });
    expect(cancel).toHaveBeenCalled();
  });

  it.each([404, 400])('arquivo que não existe (HTTP %i): null', async (status) => {
    const { storage } = storageWith(() => Response.json({ error: 'not_found' }, { status }));
    expect(await storage.inspect('a.mp3')).toBeNull();
  });

  it('apaga em lote; lista vazia não chama a rede', async () => {
    const { storage, fetchFn, call } = storageWith(() => Response.json([]));
    await storage.remove([]);
    expect(fetchFn).not.toHaveBeenCalled();
    await storage.remove(['a.mp3']);
    expect(call()).toMatchObject({ url: `${URL_BASE}/storage/v1/object/musicas`, method: 'DELETE', body: JSON.stringify({ prefixes: ['a.mp3'] }) });
  });

  it('erro do serviço ou da rede vira mensagem clara, sem a chave', async () => {
    const down = storageWith(() => new Response('x', { status: 500 }));
    const offline = storageWith(() => Promise.reject(new TypeError(`fetch failed ${KEY}`)));
    for (const { storage } of [down, offline]) {
      for (const attempt of [storage.createUploadUrl('a.mp3'), storage.inspect('a.mp3'), storage.remove(['a.mp3'])]) {
        await expect(attempt).rejects.toMatchObject({
          statusCode: 502,
          code: 'MUSIC_STORAGE_UNAVAILABLE',
          message: 'O armazenamento de músicas não respondeu. Tente de novo.',
        });
      }
    }
  });

  it('a falha vai para o log com a operação e o motivo, nunca com a chave', async () => {
    const failures: object[] = [];
    const make = (respond: () => Promise<Response>) =>
      createSupabaseMusicStorage({ url: URL_BASE, secretKey: KEY, bucket: 'musicas' }, respond, (f) => failures.push(f));
    await make(async () => new Response('x', { status: 403 })).createUploadUrl('a.mp3').catch(() => undefined);
    await make(() => Promise.reject(new TypeError(`fetch failed ${KEY}`))).remove(['a.mp3']).catch(() => undefined);
    expect(failures).toEqual([
      { operation: 'POST', reason: 'HTTP 403' },
      { operation: 'DELETE', reason: 'TypeError' },
    ]);
  });

  it('endereço público para a TV', () => {
    expect(storageWith(() => new Response()).storage.publicUrl('a.mp3')).toBe(`${URL_BASE}/storage/v1/object/public/musicas/a.mp3`);
  });
});

describe('isMp3', () => {
  it.each([
    ['ID3', [0x49, 0x44, 0x33, 4], true],
    ['quadro MPEG', [0xff, 0xfb, 0x90, 0], true],
    ['AAC', [0xff, 0xf1, 0x50, 0], false],
    ['WAV', [0x52, 0x49, 0x46, 0x46], false],
    ['PDF', [0x25, 0x50, 0x44, 0x46], false],
    ['vazio', [], false],
  ])('%s', (_name, bytes, expected) => {
    expect(isMp3(new Uint8Array(bytes))).toBe(expected);
  });
});
