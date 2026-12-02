# Resultados ao vivo (Fase 6a) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A classificação calculada pelo motor de regras no servidor chega em segundos ao celular do público e ao telão, sem login. Ela atualiza a cada lote aceito da pista, por SSE, e cai para polling quando o SSE não funciona.

**Architecture:**
- **Cálculo:** um módulo `apps/api/src/live/` calcula e guarda em cache a classificação de cada bateria e o geral do dia, usando `computeHeatResult` e `computeDayStandings`. Cada bateria usa a config citada no seu `HEAT_START`.
- **Atualização:** a rota de ingestão emite `heat-changed` num barramento em memória (processo único). Um assinante coalescente recalcula a bateria e empurra o resultado pelo stream SSE do evento.
- **Front:** o bundle `live` troca o mock por `EventSource` (sem biblioteca) e ganha a página pública por evento. O telão passa a usar dados reais e os patrocinadores do evento.

**Tech Stack:** Angular 22 (zoneless, Signals, OnPush), `EventSource` nativo, Fastify + Zod (SSE com `reply.raw`), Prisma 7 + PostgreSQL, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-resultados-ao-vivo-design.md`. Leia a spec junto com este plano; as referências "§" abaixo são dela.

## Global Constraints

- **Idioma e commits:** textos de UI, mensagens de erro e commits em pt-BR; identificadores em inglês. Commits no padrão Conventional Commits, **sem** linha `Co-Authored-By` e sem citar o assistente. Nunca versionar `CLAUDE.md`, `.claude/` nem o PDF.
- **Cálculo só no servidor:** a classificação vem do motor de regras. O front não recalcula posição, gap nem pontos.
- **Append-only:** o ao vivo só lê `timing_events`; nunca grava nem altera.
- **Privacidade das rotas públicas:** só nº, nome de exibição e equipe. O nome sai completo ou em iniciais conforme `Settings.publicNameDisplay`. Nunca CPF, telefone, e-mail, nascimento nem moto. Testes de API conferem a ausência desses campos.
- **Eventos visíveis no público:** só `PUBLISHED` ou `FINISHED`. `DRAFT`/`CANCELED`/inexistente → 404 `EVENT_NOT_FOUND` ("Evento não encontrado.").
- **Tempo:** ms inteiros. Formatar só no front, com `shared/format/race-time.ts` e `shared/format/date-time.ts`. Nunca usar `DatePipe` com nome de fuso.
- **Bundle `live`:** nenhuma dependência nova. Importar de `@mxpro/shared` **só com `import type`**, porque o pacote traz zod e o bundle ficaria pesado. Depois da Task 7, o chunk de `live-routes` não pode conter "zod".
- **Front:** componentes standalone, OnPush, Signals, `inject()`, `@if`/`@for`, rotas lazy.
- **Modo aprendizado (CLAUDE.md §11):** todo conceito novo (`EventSource`, SSE, `DestroyRef` com timers, `input()` de rota) ganha um comentário curto de 2–3 linhas dizendo por quê.
- **Erros da API:** formato `{ code, message, details? }` via `AppError`.
- **Valores fixos:**
  - ping SSE a cada **20 s**;
  - `retry: 3000`;
  - coalescência de **250 ms**;
  - teto global de **2000** conexões SSE (acima disso, 503 `LIVE_BUSY`);
  - rate limit dos GETs públicos: **300/min por IP**;
  - fallback do front: polling a cada **3 s** depois de **3** falhas seguidas do SSE, nova tentativa de SSE a cada **60 s**;
  - `stale` depois de **45 s** sem mensagem ou ping;
  - rodízio de categorias no telão a cada **15 s**.
- **Ambiente:** o `pnpm lint` da raiz morre por falta de memória. Rode `pnpm exec eslint <pastas tocadas>`.
  - API: rode um arquivo de teste por vez (`pnpm --filter api exec vitest run test/<arquivo>.test.ts`), com o Postgres na 5433.
  - Web: rode `pnpm exec ng test --watch=false --include='<glob terminando em .spec.ts>'` por pasta.
  - Nunca rode duas suítes ao mesmo tempo.
- **Definição de pronto em cada task:** `pnpm typecheck`, eslint nas pastas tocadas e os testes do que foi tocado. No web, também `pnpm exec ng build` sem warnings novos.

## Review Focus

1. **Nomes difíceis para iniciais.** Uma palavra só, partículas ("da", "de", "dos") e acentos. "Maria da Silva" deve virar "M. S.", "Pelé" vira "P." e espaços extras são ignorados. → testes na Task 2.
2. **Largada perto da meia-noite no fuso do evento.** Uma largada às 23:50 de São Paulo, que já é dia seguinte em UTC, pertence ao dia local. → testes nas Tasks 2 e 5.
3. **Rajada de lotes.** Dois tablets enviando 20 lotes em 1 s geram **um** recálculo e **uma** mensagem por bateria em cada janela de 250 ms, nunca 20. → teste na Task 6.
4. **Mensagem atrasada ou fora de ordem.** O front recebe `version` 7 e depois a 6 (reconexão ou polling concorrente). Ele ignora a 6. → teste na Task 7.
5. **Bateria mista com uma categoria sem inscritos no grid.** A aba dessa categoria mostra "Aguardando grid" e a outra categoria aparece normal. Nada quebra. → testes nas Tasks 4 e 8.

---

### Task 1: Motor de regras — geral do dia com config por bateria

**Files:**
- Modify: `packages/rules-engine/src/day-standings.ts`
- Test: `packages/rules-engine/src/day-standings.test.ts`

**Interfaces:**
- Produces: `DayStandingsInput` passa a ser `{ categoryId: string; heats: readonly { heatId: string; result: HeatResult; config: RaceConfig }[] }`. O campo `config` de nível superior sai. Os pontos de cada bateria usam a `config` daquela bateria, e o critério de desempate usa a `config` da **última** bateria. `heatPoints(row, config)` não muda.

- [ ] **Step 1:** Ajustar os testes existentes à nova forma, repetindo a mesma config em todas as baterias; eles precisam continuar passando. Novo teste `cada bateria pontua com a sua tabela`:
  - bateria 1 com `points [25,22,20]`, bateria 2 com `points [30,25,20]`;
  - o piloto A ganha as duas, então `totalPoints` = 55;
  - o piloto B fica em 2º nas duas, então 47.
- [ ] **Step 2:** Rode `pnpm --filter @mxpro/rules-engine exec vitest run src/day-standings.test.ts`. Esperado: FALHA de tipo/asserção.
- [ ] **Step 3:** Implementar. Sem `heats`, devolve `rows: []` e `provisional: false`.
- [ ] **Step 4:** Rode o mesmo comando e também `pnpm typecheck`. Esperado: PASSA. Se `apps/` usar `computeDayStandings`, ajuste também; hoje não usa.
- [ ] **Step 5:** Commit `feat(regras): geral do dia pontua cada bateria com a sua configuração`.

### Task 2: `packages/shared` — contratos do ao vivo, iniciais e dia do evento

**Files:**
- Create: `packages/shared/src/live.ts`, `packages/shared/src/live.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Produces, em `live.ts`. Os tipos são TS puros; os helpers são funções puras, sem zod.
  - `type LiveGap = { type: 'LEADER' } | { type: 'TIME'; ms: number } | { type: 'LAPS'; laps: number }`
  - `interface LiveRowDto { position: number | null; raceNumber: string; displayName: string; team: string | null; laps: number; bestLapMs: number | null; lastLapMs: number | null; gap: LiveGap | null; status: 'CLASSIFIED' | 'NOT_CLASSIFIED' | 'DNS' | 'DSQ'; penaltyMs: number }`
  - `interface LiveCategoryDto { categoryId: string; categoryName: string; leaderLaps: number; totalLaps: number | null; rows: LiveRowDto[]; unavailable: boolean }`. `unavailable` fica true quando a config é inválida.
  - `interface LiveHeatDto { heat: { id: string; eventId: string; name: string; status: 'SCHEDULED' | 'IN_PROGRESS' | 'FINISHED'; scheduledAt: number | null; startedAt: number | null; finished: boolean; flagAt: number | null; day: string | null }; categories: LiveCategoryDto[]; updatedAt: number; version: number }`
  - `interface LiveHeatSummaryDto { id: string; name: string; status: 'SCHEDULED' | 'IN_PROGRESS' | 'FINISHED'; scheduledAt: number | null; startedAt: number | null; day: string | null; categoryIds: string[] }`
  - `interface LiveSponsorDto { name: string; logoUrl: string }`
  - `interface LiveEventDto { id: string; name: string; venue: string; city: string; state: string; timeZone: string; startDate: string; endDate: string; categories: { id: string; name: string }[]; heats: LiveHeatSummaryDto[]; days: string[]; onAirHeatId: string | null; sponsors: LiveSponsorDto[] }`. Em `categories`, `id` é o `categoryId` do catálogo. `days` são datas `AAAA-MM-DD` em ordem crescente.
  - `interface LiveDayRowDto { position: number | null; raceNumber: string; displayName: string; team: string | null; totalPoints: number; heats: ({ heatId: string; status: LiveRowDto['status']; position: number | null; points: number } | null)[] }`
  - `interface LiveDayDto { categoryId: string; day: string; heatIds: string[]; provisional: boolean; rows: LiveDayRowDto[] }`
  - `function publicDisplayName(fullName: string, mode: PublicNameDisplay): string`
  - `function eventDayKey(instantMs: number, timeZone: string): string`, que devolve `"AAAA-MM-DD"` no fuso do evento usando `Intl.DateTimeFormat`.

- [ ] **Step 1: Testes em `live.test.ts`**

```ts
expect(publicDisplayName('Rafael Menezes', 'FULL_NAME')).toBe('Rafael Menezes');
expect(publicDisplayName('Rafael Menezes', 'INITIALS')).toBe('R. M.');
expect(publicDisplayName('Maria da Silva', 'INITIALS')).toBe('M. S.');            // partículas da/de/do/das/dos/e saem
expect(publicDisplayName('  Ítalo   dos  Anjos ', 'INITIALS')).toBe('Í. A.');
expect(publicDisplayName('Pelé', 'INITIALS')).toBe('P.');
expect(publicDisplayName('  Ana  Paula ', 'FULL_NAME')).toBe('Ana Paula');         // espaços normalizados
expect(eventDayKey(Date.UTC(2027, 2, 14, 2, 50), 'America/Sao_Paulo')).toBe('2027-03-13'); // 23:50 local
expect(eventDayKey(Date.UTC(2027, 2, 14, 3, 0), 'America/Sao_Paulo')).toBe('2027-03-14');
```

- [ ] **Step 2:** Rode `pnpm --filter @mxpro/shared exec vitest run src/live.test.ts`. Esperado: FALHA.
- [ ] **Step 3:** Implementar e exportar no `index.ts`.
- [ ] **Step 4:** Mesmo comando. Esperado: PASSA.
- [ ] **Step 5:** Commit `feat(shared): contratos do resultado ao vivo`.

### Task 3: Patrocinadores do evento (banco + API do organizador)

**Files:**
- Modify: `packages/db/prisma/schema.prisma`. Create: a migration `…_event_sponsors`.
- Create: `apps/api/src/events/sponsors.service.ts`, `apps/api/test/sponsors.test.ts`
- Modify: `apps/api/src/routes/events.ts`, `packages/shared/src/events.ts`. O schema Zod do patrocinador entra aqui, onde zod já é usado.

**Interfaces:**
- Produces:
  - O model `EventSponsor { id uuid(7), eventId → Event (onDelete Cascade), name String, logoUrl String, position Int, createdAt, updatedAt }`, mapeado na tabela `event_sponsors`, com `@@index([eventId, position])`.
  - `sponsorInputSchema`: `name` com trim, entre 1 e 80 caracteres; `logoUrl` com URL `https://`, no máximo 500 caracteres.
  - `EventSponsorDto { id, name, logoUrl, position }`.
  - Rotas:
    - `GET /api/events/:id/sponsors`, para os perfis staff;
    - `PUT /api/events/:id/sponsors`, só `ORGANIZER`. O corpo é `{ sponsors: { name, logoUrl }[] }`, com no máximo 20 itens. Substitui a lista inteira, e a ordem do array vira `position`. Devolve a lista salva.
  - `listSponsors(db, eventId): Promise<EventSponsorDto[]>`, que a Task 5 reutiliza.

- [ ] **Step 1: Testes em `sponsors.test.ts`**
  - O PUT salva a lista na ordem enviada e o GET devolve na mesma ordem.
  - Um PUT com lista vazia limpa tudo.
  - `logoUrl` com `http://` ou `javascript:` → 400.
  - 21 itens → 400.
  - SECRETARY no PUT → 403. Sem login → 401.
  - Evento inexistente → 404.
  - Grava uma linha no `AuditLog` com a ação `event.sponsors.update`, seguindo o padrão das outras ações do organizador.
- [ ] **Step 2:** Rode o teste e confirme que FALHA.
- [ ] **Step 3:** Escreva a migration, o model e o service. O PUT roda numa transação: `deleteMany` seguido de `createMany`. Isto não é evento de tempo, então pode apagar. Depois, registre a rota.
- [ ] **Step 4:** Rode `pnpm db:migrate` (precisa aplicar do zero) e `pnpm db:seed`. Inclua 2 patrocinadores fictícios no evento do seed "Copa Verão de Motocross – Etapa 2", com URLs de imagem em `https://`. Em seguida rode o teste: PASSA.
- [ ] **Step 5:** Commit `feat(eventos): patrocinadores do evento`.

### Task 4: API — classificação ao vivo de uma bateria

**Files:**
- Create: `apps/api/src/live/live-heat.service.ts`, `apps/api/test/live-heat.test.ts`

**Interfaces:**
- Consumes: `heatStart`, `computeHeatResult`, `effectiveTimingEvents` (rules-engine); `publicDisplayName` e `eventDayKey` (Task 2).
- Produces: `computeLiveHeat(db: PrismaClient, heatId: string, version: number, now: Date): Promise<LiveHeatDto | null>`. Devolve `null` quando a bateria não existe ou o evento não está `PUBLISHED`/`FINISHED`.

Regras:
- **Inscritos:** os de `GridPosition` da bateria, cada um com a sua categoria.
- **Status:** `CANCELED` → `null`.
- **Config por categoria:** a versão cujo `id` está em `HEAT_START.payload.configVersionIds` para aquela `eventCategoryId`. Sem largada ou sem versão citada, usa a versão mais alta e grava um log `warn` com `configFallback`. Config que falha no `raceConfigSchema` → a categoria sai com `unavailable: true` e `rows: []`, com log `error`, e as outras categorias continuam.
- **Sem largada:** cada linha do grid vem com `position: null`, `laps: 0`, `status: 'DNS'` e `gap: null`, na ordem do grid. `startedAt` e `day` vêm de `scheduledAt`, e `day` é `null` se não houver.
- **Com largada:** `computeHeatResult` é chamado uma vez com todas as categorias.
  - `lastLapMs` é o último item de `lapTimesMs`.
  - `leaderLaps` são as voltas da `position` 1.
  - `totalLaps` vem da regra de término quando ela é por nº fixo de voltas. Caso contrário é `null`.
  - `day = eventDayKey(startedAt, event.timeZone)`.
- **Nomes:** `displayName = publicDisplayName(pilot.name, settings.publicNameDisplay)`.

- [ ] **Step 1: Testes** (banco real, com os helpers de `test/db-helpers.ts` para montar evento, categoria, grid e eventos):
  - O resultado é igual ao de `computeHeatResult` chamado direto com os mesmos eventos: posições, voltas e gap.
  - Config citada no `HEAT_START` (v1) prevalece sobre uma v2 criada depois. Monte o caso de forma que v1 e v2 deem `minLapMs` diferentes.
  - Sem largada, a saída segue a ordem do grid, com `DNS`.
  - DSQ e penalidade aparecem em `status` e `penaltyMs`.
  - `INITIALS` vale para o nome, e `JSON.stringify(dto)` não contém o e-mail, o telefone nem o CPF do piloto do fixture.
  - Bateria mista com categoria sem grid: essa categoria vem com `rows: []` e a outra vem preenchida.
  - Evento `DRAFT` → `null`.
  - Largada às 23:50 em São Paulo → `day` no dia local.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(ao-vivo): classificação da bateria calculada pelo motor de regras`.

### Task 5: API — evento ao vivo, geral do dia e rotas públicas de leitura

**Files:**
- Create: `apps/api/src/live/live-event.service.ts`, `apps/api/src/live/live-day.service.ts`, `apps/api/src/routes/live.ts`, `apps/api/test/live-routes.test.ts`
- Modify: `apps/api/src/app.ts`, para registrar `liveRoutes`.

**Interfaces:**
- Consumes: `computeLiveHeat` (Task 4) e `listSponsors` (Task 3).
- Produces:
  - `computeLiveEvent(db, eventId, now): Promise<LiveEventDto | null>`
    - `heats` exclui as `CANCELED` e vem ordenado por (`startedAt ?? scheduledAt`, nome).
    - `onAirHeatId` é a `IN_PROGRESS` de largada mais recente; senão, a `FINISHED` de bandeirada mais recente; senão, `null`.
    - `days` reúne os `day` distintos das baterias, sem `null`.
  - `computeLiveDay(db, eventId, categoryId, day: string, now): Promise<LiveDayDto | null>`
    - Usa as baterias daquele `day` que têm a categoria, já largadas e não canceladas, na ordem da largada.
    - Chama `computeDayStandings` com a config de cada bateria, que é a mesma regra da Task 4.
    - `provisional` é true se alguma bateria não cancelada da categoria naquele dia, inclusive as não largadas com `scheduledAt` nesse dia, não estiver `FINISHED`.
    - O nome sai como na Task 4.
  - `findCurrentLiveEventId(db, now): Promise<string | null>`: o evento `PUBLISHED`/`FINISHED` cujo intervalo `startDate..endDate` contém hoje no fuso do evento. Senão, o de `startDate` mais próxima de hoje, no futuro ou no passado.
  - Rotas, todas GET e sem login, com `config: { rateLimit: { max: 300, timeWindow: '1 minute' } }` e `cache-control: public, max-age=2`:
    - `GET /api/public/live/current` → `{ eventId: string | null }`
    - `GET /api/public/live/events/:eventId` → `LiveEventDto`
    - `GET /api/public/live/heats/:heatId` → `LiveHeatDto`. A `version` vem do cache da Task 6. Antes da Task 6 existir, use `0`.
    - `GET /api/public/live/events/:eventId/categories/:categoryId/day?dia=AAAA-MM-DD` → `LiveDayDto`. Sem `dia`: hoje, se estiver em `days`; senão, o último de `days`. Sem nenhum dia → 404 `DAY_NOT_FOUND`. `dia` malformado → 400 `INVALID_DAY`.
  - Não encontrado ou não publicado → 404 `EVENT_NOT_FOUND`, `HEAT_NOT_FOUND` ou `CATEGORY_NOT_FOUND`, com mensagens em pt-BR.

- [ ] **Step 1: Testes**
  - Cada rota devolve 200 com o formato esperado.
  - Evento DRAFT → 404 em todas.
  - Nenhum JSON contém e-mail, telefone ou CPF.
  - `onAirHeatId` muda conforme os status (`IN_PROGRESS` vence `FINISHED`).
  - Geral do dia com duas baterias de configs diferentes vem com os pontos da Task 1.
  - `provisional` é true enquanto a 2ª bateria está `SCHEDULED` e false quando as duas estão `FINISHED`.
  - `?dia=2027-13-40` → 400.
  - Evento de dois dias tem `days` com 2 itens, e o geral de cada dia só soma as baterias daquele dia.
  - `/current` escolhe o evento em andamento.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(ao-vivo): rotas públicas do evento, bateria e geral do dia`.

### Task 6: API — barramento, cache e stream SSE

**Files:**
- Create: `apps/api/src/live/live-bus.ts`, `apps/api/src/live/live-cache.ts`, `apps/api/src/live/live-stream.ts`, `apps/api/test/live-stream.test.ts`
- Modify: `apps/api/src/routes/timekeeping.ts` (emitir após a ingestão), `apps/api/src/routes/live.ts`, `apps/api/src/app.ts` (decorar `app.live`), `apps/api/src/config.ts` (`TRUST_PROXY`)

**Interfaces:**
- Produces:
  - `createLiveHub(deps: { db; now: () => Date; log; coalesceMs?: number = 250; pingMs?: number = 20_000; maxConnections?: number = 2000 }): LiveHub`, com:
    - `notifyHeatChanged(heatId: string): void`, chamado pela rota de ingestão depois de `ingestTimingBatch` quando `accepted.length > 0`. Não espera nada e nunca lança.
    - `getHeat(heatId): Promise<LiveHeatDto | null>`, com cache por bateria. A `version` é um inteiro por bateria que sobe a cada recálculo e começa em 1.
    - `getEvent(eventId)` e `getDay(eventId, categoryId, day)`, com cache invalidado quando muda qualquer bateria do evento.
    - `subscribe(eventId, send: (event: 'heat' | 'on-air', data: unknown) => void): () => void`
    - `close(): void`, que limpa timers e conexões. Ligue no hook `onClose` do Fastify.
  - Coalescência: N `notifyHeatChanged` da mesma bateria dentro de `coalesceMs` geram **um** recálculo, e depois um `send('heat', dto)` para cada assinante do evento. Quando `onAirHeatId` do evento muda, também sai `send('on-air', { heatId })`.
  - Rota `GET /api/public/live/events/:eventId/stream`:
    - cabeçalhos `content-type: text/event-stream`, `cache-control: no-cache`, `connection: keep-alive` e `x-accel-buffering: no`;
    - primeira linha `retry: 3000`, depois `event: heat` com o estado atual da bateria no ar, se houver;
    - comentário `: ping` a cada `pingMs`;
    - fecha e desinscreve quando o cliente desconecta (`request.raw.on('close')`);
    - acima de `maxConnections` → 503 `LIVE_BUSY`;
    - evento não publicado → 404.
  - Formato de cada mensagem: `event: <nome>\ndata: <json numa linha>\n\n`.
  - `trustProxy`: true quando `TRUST_PROXY=true` (padrão: `nodeEnv === 'production'`, como hoje).
  - A rota `GET /public/live/heats/:heatId` passa a ler `app.live.getHeat` (com a versão real).

- [ ] **Step 1: Testes.** Use `buildApp` com `app.listen({ port: 0 })` e `fetch` com leitor de stream. Passe `coalesceMs: 50` e `pingMs: 200` por injeção, adicionando `liveOptions` a `AppDeps`.
  - Ao conectar: recebe `retry: 3000` e o `event: heat` da bateria no ar.
  - Depois de um POST de lote do cronometrista: recebe um `event: heat` com `version` maior e a volta nova.
  - **20 POSTs em sequência** dentro da janela: no máximo **2** mensagens `heat` daquela bateria, e o service de cálculo é chamado no máximo 2 vezes (use um spy).
  - Recebe `: ping`.
  - A largada de outra bateria gera `event: on-air`.
  - Com `maxConnections: 1`, a segunda conexão recebe 503.
  - Fechar o cliente remove o assinante (o contador volta a 0).
  - Evento DRAFT → 404.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar. O SSE escreve em `reply.raw` com `reply.hijack()`. Comente em 2–3 linhas o que é SSE e por que `hijack`.
- [ ] **Step 4:** Rode `live-stream.test.ts`. Depois rode, um de cada vez, `timing-events.test.ts` e `live-routes.test.ts`. Esperado: PASSA.
- [ ] **Step 5:** Commit `feat(ao-vivo): classificação empurrada por SSE a cada lote da pista`.

### Task 7: Web — `LiveFeed` real (SSE + polling de reserva)

**Files:**
- Modify: `apps/web/src/app/features/live/live-feed.service.ts`, `apps/web/src/app/features/live/live.model.ts`
- Delete: `apps/web/src/app/features/live/live.mock.ts`, `live.mock.spec.ts`
- Create: `apps/web/src/app/features/live/live-api.ts`, `apps/web/src/app/features/live/live-feed.service.spec.ts`

**Interfaces:**
- Consumes: os tipos da Task 2 (`import type`) e as rotas das Tasks 5 e 6.
- Produces:
  - `LiveFeed`, `@Injectable()` fornecido por componente. Métodos e sinais:
    - `connect(eventId: string): void`
    - `event: Signal<LiveEventDto | null>`
    - `heats: Signal<ReadonlyMap<string, LiveHeatDto>>`. Para cada bateria fica a mensagem de maior `version`; uma `version` menor ou igual é ignorada.
    - `onAirHeatId: Signal<string | null>`
    - `stale: Signal<boolean>`: true quando está offline ou há mais de **45 s** sem nenhuma mensagem ou ping.
    - `mode: Signal<'sse' | 'polling'>`
    - `loadHeat(heatId): void`, que busca uma bateria por GET quando o usuário abre uma encerrada.
    - `loadDay(categoryId, day?): Promise<LiveDayDto>`
  - Comportamento do `connect`:
    1. GET do evento.
    2. Abre um `EventSource` em `/api/public/live/events/:id/stream`. O ping chega como comentário e não dispara evento no `EventSource`. Por isso o `stale` usa o horário da última mensagem `heat`/`on-air` ou do último `onopen`. Este também é o motivo do ping existir: manter a conexão aberta.
    3. Depois de **3** `onerror` seguidos sem nenhum `onopen` no meio, ou se `EventSource` não existir, passa a `mode = 'polling'`. Nesse modo faz GET do evento e da bateria no ar a cada **3 s** e tenta o SSE de novo a cada **60 s**.
    4. Fecha tudo no `DestroyRef`.
  - `LiveApi`: um `HttpClient` fino com as 4 rotas GET.
  - A lógica de "subiu de posição" (`movedUp`), que hoje está no `LiveFeed`, passa a ser uma função pura `withMovement(prev, next)` em `live.model.ts`, com teste.

- [ ] **Step 1: Testes** com um `EventSource` falso instalado em `globalThis`, `HttpTestingController` e fake timers.
  - Uma mensagem `heat` atualiza `heats`.
  - `version` 7 seguida da 6 mantém a 7.
  - Uma mensagem `on-air` troca `onAirHeatId`.
  - 3 erros seguidos → `mode` `polling` com GET a cada 3 s; aos 60 s tenta o SSE de novo e, se `onopen` acontecer, volta a `sse`.
  - 46 s sem mensagem → `stale` true.
  - `withMovement` marca quem subiu.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rode o grupo `src/app/features/live/**/*.spec.ts`. O telão continua compilando, ajustado na Task 9. Se precisar, adapte o mínimo no `live-board` para compilar.
- [ ] **Step 5:** Commit `feat(ao-vivo): telas recebem a classificação por SSE, com polling de reserva`.

### Task 8: Web — página pública `/ao-vivo/:eventId`

**Files:**
- Create: `apps/web/src/app/features/live/event-page/event-page.ts|html|spec.ts`, `apps/web/src/app/features/live/live-table/live-table.ts|html` (tabela reutilizável de linhas)
- Modify: `apps/web/src/app/features/live/live.routes.ts`, `apps/web/src/app/shared/format/date-time.ts` (se faltar algum formatador)

**Interfaces:**
- Consumes: `LiveFeed` (Task 7).
- Produces: rotas
  - `''` → redirect para `/ao-vivo/<current>`. Usa `GET /current`; sem evento, mostra "Nenhuma prova ao vivo agora".
  - `':eventId'` → `EventPage`.
  - `':eventId/telao'` → `LiveBoard` (Task 9).
  - `'telao'` → redirect para `/ao-vivo/<current>/telao`.
  - `LiveTable`, com `input()`s `rows: LiveRowDto[]` e `compact: boolean`.

Página, mobile-first, com a marca configurável (`BrandLogo` e os tokens de cor):
- **Cabeçalho:** nome do evento, local, cidade/UF e o selo "AO VIVO" quando há bateria `IN_PROGRESS`.
- **Seletor de dia:** só aparece quando `days.length > 1`.
- **Abas:** uma por categoria (componente `shared/ui/tabs`).
- **Em cada aba:**
  - A bateria no ar, se tiver essa categoria. Se não, a próxima bateria da categoria. A tabela tem POS / Nº / PILOTO / VOLTAS / MELHOR / DIF. e o indicador "Volta X/Y" (ou "X voltas" quando `totalLaps` é null).
  - Na coluna POS, `DSQ`, `NC` e `DNS` aparecem no lugar do número.
  - Sem largada: "Aguardando largada · previsto HH:MM", no fuso do evento.
  - Categoria `unavailable`: "Classificação indisponível".
  - Sem linhas: "Aguardando grid".
  - Baterias encerradas do dia ficam recolhidas (`<details>`) e são carregadas por `loadHeat` ao abrir.
  - "Geral do dia": tabela POS / Nº / PILOTO / pontos por bateria / TOTAL, com o selo "Provisório".
- **Aviso de desatualização:** quando `stale`, mostra "Sem conexão. Classificação atualizada às HH:MM:SS; reconectando…".

- [ ] **Step 1: Testes** com `LiveFeed` falso via signals.
  - As abas trocam a tabela.
  - DSQ, NC e DNS aparecem na coluna POS.
  - "Aguardando largada" com o horário em São Paulo, testado com o host em UTC.
  - Categoria sem linhas mostra "Aguardando grid".
  - O seletor de dia só aparece com 2 dias.
  - O "Provisório" aparece.
  - O aviso de `stale` aparece.
  - A rota `''` redireciona para o evento atual.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode `ng build` e verifique que o chunk `live-routes` não tem "zod" (`grep -l zod dist/.../chunk-*.js` não deve listar o chunk do live).
- [ ] **Step 5:** Commit `feat(ao-vivo): página pública do evento para celular`.

### Task 9: Web — telão com dados reais e patrocinadores

**Files:**
- Modify: `apps/web/src/app/features/live/live-board/live-board.ts|html|spec.ts`

**Interfaces:**
- Consumes: `LiveFeed` (Task 7), `LiveTable` (Task 8, se servir) e o parâmetro de rota `eventId` mais a query `bateria`. Ative `withComponentInputBinding` se ainda não estiver ativo, e comente o motivo.

Comportamento:
- **Qual bateria mostrar:** a de `?bateria=<id>` quando ela existir; senão, `onAirHeatId`. Quando `on-air` muda, o telão troca sozinho.
- **Bateria com mais de uma categoria:** alterna a categoria a cada **15 s**. Dentro de cada categoria, a paginação de 10 linhas continua como hoje.
- **Cabeçalho:** "AO VIVO • <categoria> - <bateria>" e "Volta X/Y". Depois da bandeirada, "BANDEIRADA", que fica na tela até outra bateria entrar no ar.
- **Rodapé:** logos dos patrocinadores do `LiveEventDto` em rodízio, de 4 em 4 a cada 10 s. Sem patrocinadores, o rodapé some. Cada logo tem `alt` com o nome. Se a imagem falhar, mostra o nome em texto.
- **Sem bateria no ar:** "Aguarde a próxima bateria".

- [ ] **Step 1: Testes**
  - Segue o `on-air`.
  - `?bateria` fixa a bateria e ignora o `on-air`.
  - A categoria alterna aos 15 s (fake timers).
  - "BANDEIRADA" depois do fim.
  - O rodízio dos patrocinadores funciona, e o rodapé some sem patrocinadores.
  - Logo com erro de carga mostra o nome.
  - Mostra "Aguarde a próxima bateria".
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(ao-vivo): telão segue a bateria no ar e mostra os patrocinadores`.

### Task 10: Web — patrocinadores no painel do organizador

**Files:**
- Create: `apps/web/src/app/features/organizer/events/event-sponsors/event-sponsors.ts|html|spec.ts`
- Modify: `apps/web/src/app/features/organizer/events/events-api.ts`, `apps/web/src/app/features/organizer/events/event-form/event-form.html` (incluir a seção ao editar um evento existente, como já se faz com categorias e baterias)

**Interfaces:**
- Consumes: `GET/PUT /api/events/:id/sponsors` (Task 3).
- Produces: a seção "Patrocinadores". Ela lista os patrocinadores com a prévia do logo e permite adicionar (nome + URL do logo), editar, remover, subir e descer, e salvar.
  - Valida no front `https://` e o máximo de 20 itens. Os erros da API aparecem em pt-BR.
  - Também mostra o link "Abrir página ao vivo" (`/ao-vivo/<id>`) e o link "Abrir telão" (`/ao-vivo/<id>/telao`).

- [ ] **Step 1: Testes**
  - Carrega a lista.
  - Adicionar, reordenar e salvar envia o PUT com a ordem certa.
  - URL `http://` mostra erro e não envia.
  - Erro 400 da API aparece na tela.
  - Os links do ao vivo aparecem.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implementar. Use Signal Forms, como pede o CLAUDE.md §12, se o padrão do `event-form` já usar. Caso contrário, siga o padrão existente.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(eventos): organizador cadastra os patrocinadores do telão`.

### Task 11: ADR 0007, README e teste manual ponta a ponta

**Files:**
- Create: `docs/decisions/0007-resultados-ao-vivo-sse.md`
- Modify: `README.md` (rotas novas, roteiro de teste ao vivo, roadmap com "6a concluída")

O que fazer:
- **ADR 0007.** Registre, nesta ordem:
  - SSE no lugar de WebSocket, e por quê;
  - stream por evento;
  - barramento em memória, que exige processo único e pode virar `LISTEN/NOTIFY`;
  - coalescência;
  - teto global em vez de limite por IP, por causa de CGNAT e do Wi‑Fi do local;
  - `TRUST_PROXY`;
  - o que o proxy de produção precisa: `X-Accel-Buffering: no`, sem buffering e timeout longo;
  - a regra do "dia";
  - config por bateria no geral do dia;
  - patrocinadores com URL, sem upload.
- **README, roteiro manual:**
  1. API e web no ar.
  2. Cronometrista abre uma bateria do seed e larga.
  3. Celular (ou janela estreita) em `/ao-vivo/<evento>` e outra aba em `/ao-vivo/<evento>/telao`.
  4. Lançar voltas e conferir a atualização em até ~2 s.
  5. Desligar a rede da aba pública (DevTools offline): aparece o aviso. Religar: retoma sozinho.
  6. Bandeirada: aparece "BANDEIRADA" e o geral do dia muda.
- [ ] **Step 1:** Execute o roteiro de verdade com Chrome do sistema e um script `playwright-core` no scratch (não versionar), contra o build de produção do web e a API.
  - Registre no relatório o tempo medido entre o POST do lote e a mensagem na página: tem que ficar abaixo de 2 s.
  - Registre que a classificação mostrada é igual à do GET `/public/live/heats/:id`.
- [ ] **Step 2:** Verificação final, uma coisa por vez:
  - `pnpm typecheck`;
  - eslint nas pastas tocadas;
  - testes do rules-engine e do shared;
  - API arquivo por arquivo;
  - web por pasta;
  - `ng build`.
- [ ] **Step 3:** Commit `docs: ADR 0007 e roteiro do resultado ao vivo; fase 6a concluída`.
