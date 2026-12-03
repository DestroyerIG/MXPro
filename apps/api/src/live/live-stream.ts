import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../errors.ts';
import type { LiveHub, LiveStreamEvent } from './live-bus.ts';

/** Nomes que saem no stream: os do barramento e o `ping`, que é só do stream (mantém a conexão viva). */
export type SseEventName = LiveStreamEvent | 'ping' | 'error';

/** Uma mensagem SSE: nome + JSON numa linha só (JSON.stringify nunca quebra linha), terminada por linha vazia. */
export function sseMessage(event: SseEventName, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Cliente que não lê (rede ruim) não pode acumular memória sem fim no servidor. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * Stream do evento ao vivo (spec §5.3).
 * SSE (Server-Sent Events) é uma resposta HTTP que nunca termina: o servidor vai escrevendo mensagens de texto e o
 * navegador (`EventSource`) as entrega e reconecta sozinho. Usamos `reply.hijack()` porque o Fastify, por padrão,
 * fecha a resposta quando o handler devolve; com hijack assumimos o `reply.raw` (o `http.ServerResponse` do Node).
 */
export async function streamLiveEvent(hub: LiveHub, eventId: string, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!(await hub.getEvent(eventId))) throw new AppError(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
  // Conferido depois do await e antes de assinar (sem await no meio): o teto não estoura por corrida.
  if (hub.isFull()) throw new AppError(503, 'LIVE_BUSY', 'Muita gente acompanhando agora. Tente de novo em instantes.');

  reply.hijack();
  const raw = reply.raw;
  // Cliente que desistiu durante os awaits: o 'close' já passou e nunca descontaríamos a conexão.
  if (raw.destroyed || !raw.socket || raw.socket.destroyed) {
    raw.destroy();
    return;
  }
  // Depois do hijack o Fastify não manda os cabeçalhos que os hooks (CORS, helmet) puseram no reply: levamos à mão.
  const fromHooks = Object.entries(reply.getHeaders()).filter((entry): entry is [string, string | number | string[]] => entry[1] !== undefined);
  raw.writeHead(200, {
    ...Object.fromEntries(fromHooks),
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no', // proxy (nginx) não pode segurar as mensagens em buffer
  });

  let closed = false;
  const write = (chunk: string) => {
    if (closed || raw.writableEnded || raw.destroyed) return;
    raw.write(chunk);
    if (raw.writableLength > MAX_BUFFERED_BYTES) cleanup();
  };

  /** Um `on-air` ao vivo chegou antes da foto: ele é mais novo, então a foto não manda o dela. */
  let liveOnAirSent = false;
  const unsubscribe = hub.subscribe(
    eventId,
    (name, data) => {
      if (name === 'on-air') liveOnAirSent = true;
      write(sseMessage(name, data));
    },
    () => cleanup(),
  );
  // Ping como evento nomeado, e não como comentário SSE (`: ping`): o `EventSource` não entrega comentários,
  // e o front precisa ver o ping para saber que a conexão está viva entre baterias (senão mostra "Sem conexão").
  const ping = setInterval(() => write(sseMessage('ping', {})), hub.pingMs);

  // Uma só limpeza, venha de onde vier (cliente saiu, buffer cheio, API desligando): desconta o contador uma vez.
  function cleanup(): void {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    unsubscribe();
    if (!raw.writableEnded) raw.end();
  }
  request.raw.on('close', cleanup);
  raw.on('close', cleanup);

  write('retry: 3000\n\n');
  // Foto do estado DEPOIS de assinar: uma troca publicada no meio já chegou pela inscrição, então nunca se perde.
  // Manda o `on-air` sempre (também null), para quem reconecta recuperar uma troca que perdeu na queda.
  // `heat` repetido é inofensivo: o front descarta versão menor ou igual.
  try {
    const onAirHeatId = (await hub.getEvent(eventId))?.onAirHeatId ?? null;
    const onAir = onAirHeatId ? await hub.getHeat(onAirHeatId) : null;
    if (!liveOnAirSent) write(sseMessage('on-air', { heatId: onAirHeatId }));
    if (onAir) write(sseMessage('heat', onAir));
  } catch (err) {
    // Já respondemos 200 (hijack): não dá mais para mudar o status. Avisa com `event: error` (o front distingue
    // falha de servidor de queda de rede) e fecha; o EventSource reconecta (retry: 3000) e tenta de novo.
    request.log.error({ err, eventId }, 'ao vivo: falha ao montar o estado inicial do stream');
    write(sseMessage('error', { code: 'SNAPSHOT_FAILED' }));
    cleanup();
  }
}
