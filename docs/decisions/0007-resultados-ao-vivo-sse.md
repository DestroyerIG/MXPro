# ADR 0007 — Resultados ao vivo por SSE

- **Status:** aceita
- **Data:** 2026-12-02
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 2, 4 e 7), §4.4, §5.1 e §5.4; ADR 0003 (regras do motocross); ADR 0006
    (cronometragem offline).
  - Desenho da fase: `docs/superpowers/specs/2026-12-02-resultados-ao-vivo-design.md`.
  - A fase 5 grava e sincroniza os tempos da pista, mas o público não via nada: o telão usava dados fictícios. A
    fase 6a liga as pontas. Cada lote aceito recalcula a classificação no servidor, com o motor de regras, e ela
    chega ao celular do público e ao telão em até ~2 s, sem login.

## Decisão 1 — SSE no lugar de WebSocket

- O `docs/arquitetura.md` §3 previa WebSocket (Socket.IO ou `ws`). O ao vivo usa **SSE (Server-Sent Events)**: um
  `GET` com `text/event-stream` que nunca termina, lido no navegador pelo `EventSource`.
- **Por quê:**
  - o público só **recebe**, então a mão dupla do WebSocket sobra;
  - SSE não precisa de biblioteca no servidor nem no front, e o bundle de `live` continua enxuto;
  - o navegador reconecta sozinho;
  - é HTTP comum: passa por proxy, CORS e rate limit como as outras rotas.
- O limite de 6 conexões por domínio do HTTP/1.1 não pesa: é uma conexão por aba.
- **Polling de reserva:**
  - depois de **3** falhas seguidas do `EventSource` (ou sem `EventSource`), o front pergunta por `GET` a cada **3 s**
    e tenta o SSE de novo a cada **60 s**;
  - um `503 LIVE_BUSY` no stream fecha o `EventSource` (o navegador não reconecta). O front vai **direto** para o
    polling.
- **Mensagens do stream:**
  - `event: heat` com a classificação da bateria (`LiveHeatDto`);
  - `event: on-air` com `{ heatId }` quando a bateria no ar muda;
  - `event: ping` com `data: {}` a cada **20 s**;
  - `retry: 3000`;
  - ao conectar, o servidor já manda a bateria no ar, sem `GET` separado.
- **Por que o ping é um evento nomeado:** o `EventSource` não entrega comentários SSE (`: ping`) ao JavaScript. O
  front mostra "Sem conexão" depois de **45 s** sem mensagem nenhuma. Entre baterias não há mensagens de
  classificação, e só um ping visível prova que a conexão está viva.
- **Versão por bateria:** cada `LiveHeatDto` leva uma `version` crescente, e o front ignora versão menor ou igual à
  que já tem (mensagem atrasada ou fora de ordem). A versão é semeada pelo relógio do servidor:
  `max(anterior + 1, agora em ms)`. Assim ela continua crescendo depois de reiniciar a API, sem lógica no cliente.

## Decisão 2 — Um stream por evento

- `GET /api/public/live/events/:eventId/stream` leva **todas** as baterias do evento, e não uma por bateria.
- A página pública troca de aba (categoria ou dia) sem reconectar. O telão segue a bateria no ar (`on-air`) sem
  abrir outra conexão.
- Uma mensagem de outro evento não chega por construção: o canal é por evento.

## Decisão 3 — Barramento em memória (processo único)

- O aviso "a classificação mudou" é em memória, dentro do processo da API (`apps/api/src/live/live-bus.ts`). Depois
  do commit de um lote com evento novo aceito, a ingestão chama `notifyHeatChanged(heatId)`. O barramento recalcula e
  empurra para os streams do evento.
- **Exige uma única instância da API**, como hoje (single-tenant). Se um dia houver mais de uma, o aviso passa para o
  `LISTEN/NOTIFY` do Postgres, sem mudar o contrato do stream nem do front.
- **Cache:**
  - bateria, evento e geral do dia ficam em cache por **2 s**, igual ao `cache-control: max-age=2` das rotas
    públicas;
  - lote aceito invalida a bateria na hora;
  - o que muda fora da pista (grid, patrocinadores, nome completo ou iniciais, despublicar) aparece em até ~2 s.
- **Desligamento:** o `hub.close()` roda no `preClose` do Fastify. Ele encerra os streams abertos, para a API não
  ficar presa esperando conexões que nunca terminam.

## Decisão 4 — Coalescência de 250 ms

- Vários lotes da mesma bateria em **250 ms** viram **um** recálculo. Dois tablets sincronizando juntos, ou uma fila
  offline subindo em vários lotes, não recalculam a bateria a cada lote.
- O recálculo roda um por vez por bateria. Lote que chega durante o cálculo agenda mais uma rodada.
- Ninguém assistindo o evento: o barramento só invalida o cache, e o próximo `GET` recalcula sob demanda.

## Decisão 5 — Teto global de conexões, não limite por IP

- Na pista, muita gente sai pelo **mesmo IP**: Wi‑Fi do local e CGNAT da operadora. Um limite de streams por IP
  bloquearia o público inteiro de um mesmo roteador.
- Por isso há um teto **global** de **2000** streams abertos. Acima dele, o stream responde `503 LIVE_BUSY` ("Muita
  gente acompanhando agora…") e o front cai para o polling.
- Os `GET` públicos têm rate limit **folgado**: **300/min por IP**. Com o cache de 2 s, o custo por espectador é baixo.
- Cliente que não lê (rede ruim) e acumula mais de 1 MB em buffer é desconectado, para não segurar memória no
  servidor.

## Decisão 6 — `TRUST_PROXY`

- O rate limit por IP só funciona com o IP **real** do cliente. Atrás de um proxy reverso, esse IP vem do
  `X-Forwarded-For`, que só é confiável se o proxy for nosso.
- A variável de ambiente `TRUST_PROXY` (`true`/`false`) liga o `trustProxy` do Fastify. Sem ela, o padrão é ligado em
  produção (`NODE_ENV=production`) e desligado em desenvolvimento.
- Sem proxy na frente, deixe `TRUST_PROXY=false`. Senão, qualquer cliente forja o IP mandando o cabeçalho.

## Decisão 7 — O que o proxy de produção precisa

Ainda não há deploy definido, e esta fase não configura proxy. Quando houver um (nginx ou outro) na frente da API:

- **sem buffering** para `text/event-stream`. A API já manda `X-Accel-Buffering: no`, que o nginx respeita. Outros
  proxies precisam desligar o buffering da rota `/api/public/live/events/*/stream`;
- **timeout de leitura longo** (bem acima dos 20 s do ping; ex.: `proxy_read_timeout 1h`), para o proxy não derrubar
  um stream quieto;
- sem compressão nessa rota (gzip também segura as mensagens em buffer);
- HTTP/1.1 até a API (`proxy_http_version 1.1` e `Connection` vazio no nginx).

## Decisão 8 — A regra do "dia"

- O "dia" de uma bateria é a data, **no fuso do evento**, do instante da largada (`HEAT_START`). Bateria sem largada
  usa o `scheduledAt`.
- Bateria **sem nenhum dos dois** (sem horário e não largada) aparece em **qualquer** dia selecionado na página
  pública, como "Aguardando largada · sem horário previsto". O organizador cria baterias sem horário por padrão, e
  escondê-las faria corridas sumirem da página. Custo: num evento de vários dias, ela aparece em todos até largar.
- Evento de vários dias ganha um seletor de dia. O padrão é hoje, ou o último dia com baterias. O geral do dia
  recebe `?dia=AAAA-MM-DD`, com o mesmo padrão.
- Entram no geral do dia de uma categoria as baterias do dia com aquela categoria, **já largadas** e **não
  canceladas**, em ordem de largada. O geral é **provisório** enquanto alguma bateria não cancelada da categoria
  naquele dia não estiver `FINISHED`.

## Decisão 9 — Config por bateria no geral do dia

- Cada bateria pontua com **a sua** config: a versão citada no `HEAT_START` (ADR 0006, Decisão 1). Assim, mudar as
  regras no meio do dia não reescreve as baterias já largadas (§5.1: congelar a config na largada).
- O desempate usa a config da **última** bateria do dia.
- `computeDayStandings` (rules-engine) passou a receber a config de cada bateria, com testes. A fase 6b vai congelar
  exatamente o mesmo cálculo, então o ao vivo e o oficial não divergem.
- Largada sem versão citada (antiga ou ausente) usa a versão vigente da categoria e grava um aviso no log.

## Decisão 10 — Patrocinadores com URL, sem upload

- Tabela `event_sponsors` (nome, URL `https` do logo e ordem), editada pelo organizador na aba "Patrocinadores" do
  evento (`PUT /api/events/:id/sponsors`, no máximo 20). O público recebe os patrocinadores dentro do `LiveEventDto`.
- **Sem upload de arquivo:** ainda não há armazenamento de imagens. O organizador informa a URL de um logo já
  publicado. Quando houver armazenamento, o upload entra sem mudar o contrato público.
- O telão mostra os logos em rodízio no rodapé, que some quando não há patrocinador.
- **Atualização (2026-12-09):** o upload entrou, como previsto, sem mudar o contrato público. Ver ADR 0012
  ("Logos de patrocinador").

## Consequências

- Público e telão veem a mesma classificação que o motor calcula, em segundos. O roteiro manual está no README e foi
  executado no Chrome com o build de produção. A atualização chegou à página em menos de 2 s depois do lote, e a
  tabela mostrada ficou igual ao `GET /api/public/live/heats/:id`.
- **Telão:** cada categoria fica na tela por `max(15 s, páginas × 10 s)`, para toda página aparecer uma vez. Bateria
  fixada (`?bateria=`) ou carregada que falha no `GET` é pedida de novo depois de 5 s.
- A API continua em processo único. Escalar horizontalmente exige trocar o barramento por `LISTEN/NOTIFY` antes.
- Vincular passagens "fora da lista", fechar/oficializar, PDF e planilha ficam para a fase 6b.
