# Cronometragem PWA offline (Fase 5) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tornar a tela de pista real e à prova de queda de internet: eventos gravados no aparelho primeiro, sincronizados com a API sem duplicar, largada na própria tela, piloto fora da lista e app que abre offline.

**Architecture:** Outbox no IndexedDB (Dexie) no front, enviada em lotes por `POST` idempotente (`ON CONFLICT (id) DO NOTHING`) e mesclada com eventos de outros aparelhos por `GET ?since=`. Tabela `timing_events` append-only travada por trigger. O status da bateria é derivado dos eventos (largada/bandeirada) na mesma transação, com `AuditLog`. A regra "qual largada vale" mora no motor de regras puro.

**Tech Stack:** Angular 22 (zoneless, Signals, OnPush), Dexie 4, `@angular/service-worker`, Fastify + Zod, Prisma 7 + PostgreSQL 18, Vitest (+ `fake-indexeddb` no web).

**Spec:** `docs/superpowers/specs/2026-12-01-cronometragem-offline-design.md` (ler junto; as referências "§" abaixo são dele).

## Global Constraints

- Textos de UI, mensagens de erro e commits em pt-BR; identificadores em inglês. Commits Conventional Commits, **sem** linha `Co-Authored-By`.
- Tempo em ms inteiros (`number` inteiro no TS, `timestamptz(3)` no banco); nunca `float` nem string de tempo somada.
- Nada de `UPDATE`/`DELETE` em `timing_events` em nenhuma camada; correção = evento `UNDO`.
- Um toque só aparece na tela **depois** de gravado no IndexedDB.
- Lançar/ler eventos: perfis `TIMEKEEPER` e `ORGANIZER` (checado no backend com `app.requireRole`).
- Pacote offline sem dados pessoais além de nº e nome do piloto.
- Erros da API no formato `{ code, message, details? }` via `AppError` (`apps/api/src/errors.ts`).
- Front: standalone, OnPush, Signals, `inject()`, `@if/@for`; rotas lazy; Dexie só no bundle de `timekeeping`.
- Modo aprendizado (CLAUDE.md §11): ao introduzir conceito novo de Angular (service worker, `liveQuery`→signal, `DestroyRef`, `HttpContext`…), comentário curto de 2–3 linhas dizendo por quê.
- Lote do aparelho: até **50** eventos; lote aceito pela API: até **200**. Retentativa: a cada **5 s** com pendentes; após falha, espera crescente até **30 s**.
- DoD (CLAUDE.md §10) em cada task: `pnpm typecheck`, `pnpm lint`, testes do pacote tocado; no web, `pnpm exec ng build` sem warnings novos.

## Review Focus

1. **Relógio do tablet errado antes da primeira sincronização** (offset desconhecido): o aparelho deve lançar normalmente, mostrar "Relógio não sincronizado" e usar o offset salvo da última vez. → teste em Task 8.
2. **IndexedDB recusa a gravação** (cota cheia, navegação privada): a tela não pode mostrar a passagem como registrada; mostra erro fixo vermelho. → teste em Task 9.
3. **Recarregar a página offline no meio da bateria:** volta para a mesma bateria (sem ir ao login), com eventos e pendentes intactos. → testes em Tasks 9 e 11.
4. **Resposta do `POST` se perde após o servidor gravar** (timeout): o reenvio do mesmo lote tem que voltar tudo como aceito, sem duplicar. → teste em Task 5.
5. **Nº "fora da lista" que existe no evento mas em categoria que não corre a bateria:** fica "não identificado", não é vinculado ao piloto errado. → teste em Task 5.

---

### Task 1: Motor de regras — largada (`HEAT_START`)

**Files:**
- Modify: `packages/rules-engine/src/heat-result.ts`
- Create: `packages/rules-engine/src/heat-start.ts`, `packages/rules-engine/src/heat-start.test.ts`
- Modify: `packages/rules-engine/src/index.ts`, `packages/rules-engine/src/heat-result.test.ts`

**Interfaces:**
- Produces:
  - `TimingEventType` passa a incluir `'HEAT_START'`.
  - `TimingEventInput.payload` ganha `raceNumber?: string; configVersionIds?: string[]`.
  - `heatStart(events: readonly TimingEventInput[]): HeatStartInfo | null` com
    `interface HeatStartInfo { startedAt: number; startEventId: string; extraStartEventIds: string[] }`.
  - `effectiveTimingEvents(events): TimingEventInput[]` (exporta o atual `effectiveEvents`, sem mudar o comportamento).

- [ ] **Step 1: Testes que falham em `heat-start.test.ts`** (reusar o estilo `at(seconds)`/`ev()` do `heat-result.test.ts`):
  - `nenhuma largada → null`
  - `uma largada → startedAt = at(0), extraStartEventIds = []`
  - `duas largadas de aparelhos diferentes → vale a mais cedo; a outra em extraStartEventIds`
  - `largada desfeita (UNDO) não vale → próxima não desfeita assume`
  - `empate de horário → menor id vence`
  - `mesmo id duas vezes conta uma`
- [ ] **Step 2:** `pnpm --filter @mxpro/rules-engine test` → FAIL (`heatStart` não existe).
- [ ] **Step 3:** Implementar `heat-start.ts` sobre `effectiveTimingEvents` + ordem `byTime`; adicionar `'HEAT_START'` ao tipo. Em `computeHeatResult`, ignorar `HEAT_START` e descartar `LAP_PASS` com `deviceTimestamp < startedAt` (não entra em `ignoredPasses`; é anterior à prova).
- [ ] **Step 4:** Em `heat-result.test.ts`, testes `ignora HEAT_START na contagem` e `passagem antes da largada não conta como volta`. Rodar → PASS. Rodar a suíte inteira do pacote → PASS.
- [ ] **Step 5:** Commit `feat(rules-engine): largada da bateria pelo evento HEAT_START`.

### Task 2: `packages/shared` — contratos da cronometragem

**Files:**
- Create: `packages/shared/src/timing.ts`, `packages/shared/src/timing.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Consumes: `TimingEventType`, `RaceConfig` de `@mxpro/rules-engine`; `HeatStatus` de `./events-defaults.js`.
- Produces (Zod + tipos inferidos):
  - `TIMING_EVENT_TYPES` (`LAP_PASS, PENALTY, DSQ, UNDO, FINISH_FLAG, HEAT_START`), `TIMING_BATCH_MAX = 200`.
  - `timingEventSchema` → `TimingEventDto { id: uuid; heatId: uuid; registrationId: uuid | null; type; deviceTimestamp: int ≥ 0; source: 'MANUAL'|'TRANSPONDER'; deviceId: string(1..64); createdById: uuid; payload: { penaltyMs?: int>0; undoneEventId?: uuid; reason?: string(≤200); raceNumber?: string(1..5, dígitos); configVersionIds?: uuid[] } }` com `superRefine`: `PENALTY` exige `penaltyMs`; `UNDO` exige `undoneEventId`; `registrationId` nulo só em `HEAT_START`/`FINISH_FLAG` ou com `payload.raceNumber`.
  - `timingBatchSchema = { events: TimingEventDto[] (1..200) }`.
  - `TimingRejectCode = 'INVALID' | 'WRONG_HEAT' | 'NOT_IN_HEAT' | 'WRONG_USER'`.
  - `TimingSyncResponse { accepted: string[]; rejected: { id: string; code: TimingRejectCode }[]; warnings: TimingWarning[]; serverNow: number }`, com `TimingWarning = { code: 'HEAT_CANCELED' | 'CONFIG_CHANGED'; message: string }`.
  - `TimingEventsPage { events: (TimingEventDto & { serverReceivedAt: number })[]; nextCursor: string | null; serverNow: number }`.
  - `TimekeepingHeatDto { id; name; eventId; eventName; scheduledAt: string|null; status: HeatStatus; categoryNames: string[]; gridReady: boolean }`.
  - `HeatPackDto { heat: TimekeepingHeatDto & { timeZone: string }; entries: { registrationId; raceNumber; pilotName; categoryId; eventCategoryId }[]; categories: { eventCategoryId; name; configVersionId: string; config: RaceConfig }[]; serverNow: number }`.

- [ ] **Step 1:** Testes em `timing.test.ts`: aceita um `LAP_PASS` válido; recusa `PENALTY` sem `penaltyMs`; recusa `deviceTimestamp` fracionário; aceita `LAP_PASS` com `registrationId: null` + `raceNumber: '77'`; recusa `LAP_PASS` sem os dois; recusa lote com 201 eventos.
- [ ] **Step 2:** `pnpm --filter @mxpro/shared test` → FAIL.
- [ ] **Step 3:** Implementar `timing.ts` e exportar no `index.ts`. Os tipos de evento do motor (`TimingEventInput`) continuam no motor; `TimingEventDto` é estruturalmente compatível com ele.
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5:** Commit `feat(shared): contratos da cronometragem`.

### Task 3: Banco — `timing_events` append-only

**Files:**
- Modify: `packages/db/prisma/schema.prisma` (enums `TimingEventType`, `TimingSource`; model `TimingEvent`; relações em `Heat`, `Registration`, `User`)
- Create: `packages/db/prisma/migrations/<timestamp>_cronometragem/migration.sql` (gerada com `prisma migrate dev --create-only`, depois editada)
- Test: `apps/api/test/timing-db.test.ts`

**Interfaces:**
- Produces: `db.timingEvent` com campos do §5.1 (`id`, `heatId`, `registrationId?`, `type`, `deviceTimestamp: DateTime`, `serverReceivedAt: DateTime @default(now())`, `source`, `deviceId`, `createdById`, `payload: Json`), `@@map("timing_events")`, índices `(heat_id, device_timestamp)` e `(heat_id, server_received_at, id)`. FKs com `onDelete: Restrict` (heat, registration, user).

- [ ] **Step 1:** Teste `timing-db.test.ts` (padrão `testDb()/resetDb()` de `db-helpers.ts`): inserir um evento; `db.timingEvent.update(...)` rejeita; `db.timingEvent.delete(...)` rejeita; `db.heat.delete` de bateria com evento rejeita; `CHECK` recusa `PENALTY` sem `payload->'penaltyMs'`.
- [ ] **Step 2:** `pnpm --filter @mxpro/api test timing-db` → FAIL.
- [ ] **Step 3:** Model + migration. No SQL, acrescentar à mão: `CHECK`s do §5.1, função `timing_events_append_only()` que `RAISE EXCEPTION 'timing_events é append-only'` e trigger `BEFORE UPDATE OR DELETE ... FOR EACH ROW`. `resetDb` precisa de `TRUNCATE` (trigger de linha não dispara em TRUNCATE) — ajustar `db-helpers.ts` se ele usar `deleteMany`.
- [ ] **Step 4:** `pnpm db:migrate` do zero e `pnpm db:seed` → ok; teste → PASS.
- [ ] **Step 5:** `heats.service.deleteHeat`: bateria com eventos → `AppError(409, 'HEAT_HAS_TIMING', 'Esta bateria já tem cronometragem e não pode ser excluída.')`; teste em `apps/api/test/events.test.ts`. Commit `feat(db): eventos de cronometragem append-only`.

### Task 4: API — lista de baterias e pacote offline

**Files:**
- Create: `apps/api/src/timing/timekeeping-heats.service.ts`, `apps/api/src/routes/timekeeping.ts`
- Modify: `apps/api/src/app.ts` (registrar `timekeepingRoutes` com prefixo `/api` como as demais)
- Test: `apps/api/test/timekeeping-heats.test.ts`

**Interfaces:**
- Consumes: DTOs da Task 2; `RaceConfigVersion` vigente = maior `version` da categoria do evento.
- Produces:
  - `listTimekeepingHeats(db, now: Date): Promise<TimekeepingHeatDto[]>` — eventos `PUBLISHED` com `endDate ≥ hoje` (fuso do evento), baterias não `CANCELED`, ordenadas por `scheduledAt`.
  - `getHeatPack(db, heatId, now): Promise<HeatPackDto>` — `entries` a partir de `GridPosition` (ordem do grid) com inscrição `CONFIRMED`; sem grid → `AppError(409, 'GRID_PENDING', 'O grid desta bateria ainda não foi gerado.')`; bateria inexistente → 404 `HEAT_NOT_FOUND`.
  - Rotas `GET /api/timekeeping/heats`, `GET /api/timekeeping/heats/:heatId`, `preHandler: app.requireRole('TIMEKEEPER','ORGANIZER')`.

- [ ] **Step 1:** Testes: cronometrista lista só baterias de evento publicado e futuro; `gridReady` reflete o grid; pacote traz pilotos do grid na ordem, `configVersionId` da versão mais alta, `serverNow = now`; pacote **não** contém `email`/`phone`/`cpf` (assert sobre `JSON.stringify`); sem grid → 409 `GRID_PENDING`; `PILOT` e `SECRETARY` → 403.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3:** Implementar service e rotas (controller fino).
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5:** Commit `feat(api): baterias e pacote offline da cronometragem`.

### Task 5: API — receber lote de eventos

**Files:**
- Create: `apps/api/src/timing/timing-events.service.ts`
- Modify: `apps/api/src/routes/timekeeping.ts`
- Test: `apps/api/test/timing-events.test.ts`

**Interfaces:**
- Consumes: `timingBatchSchema`, `TimingSyncResponse` (Task 2).
- Produces: `ingestTimingBatch(db, heatId: string, userId: string, body: unknown, now: Date): Promise<TimingSyncResponse>`; rota `POST /api/timekeeping/heats/:heatId/events` (mesmos perfis; `bodyLimit` 512 KiB; rate limit 120/min por sessão).

Regras (spec §5.3), em uma transação:
1. Lote inválido no Zod → 400. Evento individual com `heatId ≠ :heatId` → `WRONG_HEAT`; `createdById ≠ userId` → `WRONG_USER` (não grava); `registrationId` fora das categorias da bateria → `NOT_IN_HEAT`.
2. Fora da lista (`registrationId` nulo + `raceNumber`): procurar `Registration` `CONFIRMED` com aquele `raceNumber` nas `eventCategoryId` da bateria; achou exatamente uma → grava com `registrationId` preenchido; senão grava nulo.
3. `INSERT ... ON CONFLICT (id) DO NOTHING` (`createMany({ skipDuplicates: true })`); id já existente conta como `accepted`.
4. Bateria/evento `CANCELED` → grava e adiciona warning `HEAT_CANCELED`.
- Status e auditoria ficam na Task 6 (chamados daqui por `applyHeatStatus(tx, heatId, userId)`; nesta task, um stub que não faz nada).

- [ ] **Step 1:** Testes: lote válido → todos `accepted`, linhas no banco com `serverReceivedAt = now`; **mesmo lote 2× → 2ª resposta com todos `accepted` e o banco com 1 linha cada** (Review Focus 4); lote fora de ordem grava tudo; `WRONG_USER` não grava; `NOT_IN_HEAT`; fora da lista com nº da bateria → `registrationId` preenchido; **nº que existe só numa categoria que não corre a bateria → `registrationId` nulo** (Review Focus 5); bateria cancelada → gravado + warning; `PILOT` → 403.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5:** Commit `feat(api): recebe lançamentos da pista de forma idempotente`.

### Task 6: API — status da bateria derivado, auditoria e versão das regras

**Files:**
- Create: `apps/api/src/timing/heat-status.ts`
- Modify: `apps/api/src/timing/timing-events.service.ts`
- Test: `apps/api/test/timing-heat-status.test.ts`

**Interfaces:**
- Consumes: `heatStart`, `effectiveTimingEvents` (Task 1).
- Produces:
  - Pura: `deriveHeatStatus(current: HeatStatus, events: TimingEventInput[]): HeatStatus` — `CANCELED` fica; `FINISH_FLAG` efetivo → `FINISHED`; senão largada efetiva → `IN_PROGRESS`; senão, se havia `IN_PROGRESS`/`FINISHED` e não há `LAP_PASS` efetivo → `SCHEDULED`, se há passagens → `IN_PROGRESS`.
  - `applyHeatStatus(tx, heatId, userId): Promise<TimingWarning[]>` — recalcula com todos os eventos da bateria; se mudou, `heat.update({status})` + `auditLog.create({ entityType: 'heat', entityId, action: 'heat.status.timing', before: {status}, after: {status}, userId })`. Na transição para `IN_PROGRESS`, compara `payload.configVersionIds` do `HEAT_START` efetivo com a versão vigente de cada categoria; diferente → `auditLog` `action: 'heat.start.config_mismatch'` + warning `CONFIG_CHANGED` ("As regras mudaram depois que o tablet baixou a bateria.").

- [ ] **Step 1:** Testes unitários de `deriveHeatStatus` (6 casos acima) e de integração: largada → `IN_PROGRESS` + 1 linha de auditoria + `GET rules` mostra congelada; bandeirada → `FINISHED`; desfazer bandeirada → `IN_PROGRESS`; desfazer largada sem passagens → `SCHEDULED`; reenviar o mesmo lote não cria auditoria nova; `configVersionIds` antigos → warning `CONFIG_CHANGED`; evento aceito em bateria `FINISHED` continua gravado.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3:** Implementar e trocar o stub da Task 5.
- [ ] **Step 4:** Rodar → PASS; `pnpm --filter @mxpro/api test` inteiro → PASS.
- [ ] **Step 5:** Commit `feat(api): largada e bandeirada mudam o status da bateria com auditoria`.

### Task 7: API — leitura incremental

**Files:**
- Modify: `apps/api/src/timing/timing-events.service.ts`, `apps/api/src/routes/timekeeping.ts`
- Test: `apps/api/test/timing-events.test.ts`

**Interfaces:**
- Produces: `listTimingEventsSince(db, heatId, cursor: string | null, now: Date): Promise<TimingEventsPage>`; rota `GET /api/timekeeping/heats/:heatId/events?since=<cursor>`. Cursor opaco = base64url de `"<serverReceivedAtMs>|<id>"`; ordem `(serverReceivedAt, id)`; página de até 500; `nextCursor` null quando acabou. Cursor inválido → 400 `INVALID_CURSOR`.

- [ ] **Step 1:** Testes: sem cursor traz tudo em ordem; com o `nextCursor` traz só os novos; eventos gravados no mesmo ms não se perdem entre páginas (forçar 501 eventos com o mesmo `now`); cursor lixo → 400.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(api): leitura incremental dos lançamentos da bateria`.

### Task 8: Web — armazenamento local (Dexie), aparelho e relógio

**Files:**
- Modify: `apps/web/package.json` (dep `dexie@^4`, devDep `fake-indexeddb`), setup de teste para importar `fake-indexeddb/auto` (`apps/web/src/test-setup.ts` ou o equivalente já configurado no `angular.json`)
- Create: `apps/web/src/app/features/timekeeping/storage/timing-db.ts`, `timing-store.service.ts`, `timing-store.service.spec.ts`, `clock-sync.service.ts`, `clock-sync.service.spec.ts`

**Interfaces:**
- Produces:
  - `type LocalTimingEvent = TimingEventDto & { syncState: 'PENDING'|'SYNCED'|'REJECTED'; origin: 'LOCAL'|'REMOTE'; rejectCode?: TimingRejectCode }`.
  - `class TimingDb extends Dexie` (nome `mxpro-timing`), tabelas `events: 'id, heatId, [heatId+syncState]'`, `packs: 'heatId'` (valor `HeatPackDto & { downloadedAt: number }`), `meta: 'key'`.
  - `@Injectable({ providedIn: 'root' }) TimingStore` (root, mas só importado pela feature `timekeeping`, então o Dexie fica no bundle lazy): `deviceId(): Promise<string>` (gera `crypto.randomUUID()` uma vez); `add(e: LocalTimingEvent): Promise<void>`; `eventsOf(heatId): Promise<LocalTimingEvent[]>`; `pending(heatId, limit): Promise<LocalTimingEvent[]>` (ordem `deviceTimestamp`); `pendingCount(): Promise<number>` (todas as baterias); `markSynced(ids)`, `markRejected(list)`; `putRemote(events)` (id já existente: não sobrescreve, **exceto** preencher `registrationId` quando o local é nulo e o servidor identificou o piloto fora da lista; também marca `SYNCED`); `savePack`, `getPack`, `listPacks`; `getMeta<T>(key)`, `setMeta(key, value)`.
  - `ClockSync`: `readonly offsetMs: Signal<number>`, `readonly synced: Signal<boolean>`; `now(): number` = `Math.round(performance.timeOrigin + performance.now() + offset)`; `record(sentAt: number, receivedAt: number, serverNow: number): void` mantém as 5 últimas amostras e usa a de menor ida e volta; persiste em `meta('clock')`; `load(): Promise<void>` restaura.

- [ ] **Step 1:** Testes do `TimingStore`: `deviceId` estável entre instâncias; `add` + `eventsOf`; `pending` respeita ordem e limite; `markSynced` tira do pendente; `putRemote` não sobrescreve um LOCAL pendente com mesmo id; `putRemote` preenche o `registrationId` de um evento fora da lista que o servidor identificou. Testes do `ClockSync`: amostra com RTT menor vence; **sem amostra → `synced() === false` e `now()` = relógio local; após `load()` usa o offset salvo** (Review Focus 1).
- [ ] **Step 2:** `pnpm exec ng test --watch=false` (em `apps/web`) → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(cronometragem): armazenamento local, id do aparelho e relógio sincronizado`.

### Task 9: Web — `TimingSession` grava antes de exibir

**Files:**
- Modify: `apps/web/src/app/features/timekeeping/timing.model.ts` (passa a reexportar/derivar de `@mxpro/shared`; `HeatInfo` vira derivado do `HeatPackDto`), `timing-session.service.ts`, `timing-session.service.spec.ts`, `timing-log.ts`, `timing-log.spec.ts`
- Delete: `timing.mock.ts` (mover o que os specs precisarem para `timing.testing.ts`)

**Interfaces:**
- Consumes: `TimingStore`, `ClockSync` (Task 8); `heatStart` (Task 1); `SessionService.user()` (`id`, `name`).
- Produces (`TimingSession`, ainda provido pelo componente):
  - `open(heatId: string): Promise<'OK' | 'NO_PACK'>` — carrega pacote e eventos do `TimingStore`.
  - `readonly heat`, `entries` (inclui cartões provisórios fora da lista), `events`, `pilots`, `passes`, `started: Signal<boolean>`, `startedAt: Signal<number | null>`, `extraStartWarning: Signal<{ diffMs: number } | null>`, `storageError: Signal<boolean>`, `clockSynced`.
  - Ações agora **assíncronas**: `start()`, `recordLap(registrationId)`, `recordOffListLap(raceNumber)`, `applyPenalty`, `disqualify`, `finishFlag`, `undoLast`, `undo(id)` → `Promise<TimingEvent | undefined>`. `append` faz `await store.add(...)` **antes** de atualizar o signal; se falhar, `storageError.set(true)` e não atualiza.
  - `HEAT_START` leva `payload.configVersionIds` do pacote. `createdById = session.user().id`. `deviceTimestamp = clock.now()`.
  - `undoLast` só considera eventos `origin: 'LOCAL'`; largada só é desfazível se não houver `LAP_PASS` efetivo.
  - `minLapMs`/`defaultPenaltyMs` por piloto (categoria dele); fora da lista usa a 1ª categoria; relógio/término pela 1ª categoria e `finishRulesDiffer: Signal<boolean>`.
  - `mergeRemote(events: LocalTimingEvent[]): void` — atualiza o signal (usado pela Task 10).

- [ ] **Step 1:** Testes: `recordLap` com `store.add` rejeitando → evento **não** aparece e `storageError()` true (Review Focus 2); nova instância com o mesmo `TimingStore` após `open()` mostra os mesmos eventos (recarga, Review Focus 3); antes de `start()` `started()` false; `start()` grava `HEAT_START` com `configVersionIds`; `undoLast` desfaz largada só sem passagens; `recordOffListLap('77')` cria cartão provisório e evento com `registrationId: null, payload.raceNumber: '77'`; `recordOffListLap` com nº existente usa o `registrationId` dele; dois `HEAT_START` (um remoto) → `extraStartWarning` com a diferença.
- [ ] **Step 2–4:** FAIL → implementar → PASS (ajustar `timing-board.spec.ts` para as ações assíncronas).
- [ ] **Step 5:** Commit `feat(cronometragem): grava cada toque no aparelho antes de mostrar`.

### Task 10: Web — sincronização real (`TimingOutbox`) e mescla de aparelhos

**Files:**
- Create: `apps/web/src/app/features/timekeeping/sync/timing-api.service.ts`
- Modify: `timing-outbox.service.ts` (+ `timing-outbox.service.spec.ts` novo), `apps/web/src/app/core/connectivity/connectivity.service.ts`, `apps/web/src/app/core/auth/auth.interceptor.ts`, `timing-log.ts` (+ spec)

**Interfaces:**
- Consumes: `TimingStore`, `ClockSync`, `TimingSession` (Tasks 8–9); rotas das Tasks 4–7.
- Produces:
  - `TimingApi`: `listHeats()`, `getPack(heatId)`, `sendBatch(heatId, events)`, `eventsSince(heatId, cursor)`; cada chamada mede `sentAt/receivedAt` e alimenta `ClockSync.record`. Usa `HttpContext` token `SKIP_SESSION_EXPIRE` para que o interceptor **não** redirecione ao login num 401 da cronometragem.
  - `ConnectivityService.reportServer(ok: boolean)`; `online = browserOnline && !simulateOffline && serverReachable`.
  - `TimingOutbox`: `pendingCount`, `online` (mantidos), `rejectedCount: Signal<number>`, `waitingForUser: Signal<{ name: string; count: number } | null>`, `needsLogin: Signal<boolean>`, `syncNow(): Promise<void>`. Laço: dispara em toque, em `online` e a cada 5 s; lotes de 50 em ordem; um por vez; erro de rede/5xx → `reportServer(false)` + espera 5→10→20→30 s; 401 → `needsLogin`; `WRONG_USER` → continua `PENDING` e conta em `waitingForUser`; depois do envio `eventsSince` com cursor salvo em `meta('cursor:<heatId>')` → `store.putRemote` + `session.mergeRemote`.
  - `timing-log.ts`: `probableDuplicates(entries, events, minLapMsOf: (registrationId) => number): Set<string>` — passagens do mesmo piloto de **aparelhos diferentes** a menos de `minLapMs`.

- [ ] **Step 1:** Testes (HttpTestingController + `fake-indexeddb`): pendentes sobem em lotes de 50 na ordem e ficam `SYNCED`; falha de rede mantém pendentes e marca offline; 401 → `needsLogin()` true, fila intacta, **sem** navegação para `/entrar`; `WRONG_USER` mantém pendente e preenche `waitingForUser`; `rejected` `NOT_IN_HEAT` → `rejectedCount() === 1`; eventos remotos entram no `TimingSession`; `probableDuplicates` sinaliza duas passagens de aparelhos distintos a 2 s e não sinaliza do mesmo aparelho.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(cronometragem): sincroniza lançamentos com a API e mescla aparelhos`.

### Task 11: Web — escolha da bateria e preparo offline

**Files:**
- Create: `apps/web/src/app/features/timekeeping/heat-picker/heat-picker.ts`, `heat-picker.html`, `heat-picker.spec.ts`
- Modify: `timekeeping.routes.ts` (`''` → `HeatPicker`; `':heatId'` → `TimingBoard`), `apps/web/src/app/core/auth/session.service.ts` (só se o teste abaixo falhar), `HOME_BY_ROLE` se apontar para algo diferente de `/cronometragem`

**Interfaces:**
- Consumes: `TimingApi.listHeats/getPack`, `TimingStore.savePack/listPacks`.
- Produces: tela que lista baterias (online: da API, baixando o pacote de cada uma com `gridReady`; offline: só `listPacks()`), com selo "Pronta para offline" / "Sem dados offline" / "Grid pendente" e horário do último download; tocar abre `/cronometragem/:heatId`. Chama `navigator.storage.persist()` na primeira abertura.

- [ ] **Step 1:** Testes: online baixa e salva o pacote das baterias com grid; bateria sem grid aparece "Grid pendente" e não é clicável; offline lista só os pacotes salvos; **guard `requireRoles` com usuário em cache e API inacessível deixa entrar** (Review Focus 3).
- [ ] **Step 2–4:** FAIL → implementar (visual do PDF de escopo, alvos grandes) → PASS.
- [ ] **Step 5:** Commit `feat(cronometragem): escolha da bateria com preparo para offline`.

### Task 12: Web — tela de pista: largada, fora da lista, avisos

**Files:**
- Modify: `timing-board/timing-board.ts`, `.html`, `.spec.ts`, `pilot-card/pilot-card.ts`
- Create: `timing-board/off-list-keypad.ts` (teclado numérico grande)

**Interfaces:**
- Consumes: tudo de `TimingSession` e `TimingOutbox` (Tasks 9–10).
- Produces (comportamento, textos exatos):
  - Antes da largada: botão **LARGADA** no lugar do relógio; cartões desabilitados.
  - Botão **Piloto fora da lista** → teclado → cartão "#NN (fora da lista)".
  - Cabeçalho: `OFFLINE – N pendentes` (já existe); `Relógio não sincronizado` quando `!clockSynced()`; vermelho `N recusados` (abre lista com motivo); `N lançamentos aguardando <nome> entrar para sincronizar`; `Entre de novo para sincronizar` com link para `/entrar?voltar=/cronometragem/<id>`; `As categorias desta bateria têm regras de término diferentes`.
  - Erro fixo vermelho quando `storageError()`: `Não foi possível salvar no aparelho. Os toques não estão sendo registrados.`
  - Âmbar: `Largada também registrada em outro aparelho (diferença de X s)`; duplicata provável reusa o aviso "REPETIDO?" do ADR 0001 com Desfazer.
  - **Sair** bloqueado com aviso se `pendingCount() > 0`; `beforeunload` só com pendentes.
  - Bandeirada após o fim continua como hoje.

- [ ] **Step 1:** Testes de componente para cada item acima (um `it` por comportamento).
- [ ] **Step 2–4:** FAIL → implementar → PASS; `pnpm exec ng build` sem warnings novos.
- [ ] **Step 5:** Commit `feat(cronometragem): largada, piloto fora da lista e avisos de sincronização`.

### Task 13: PWA, ADR 0006 e documentação

**Files:**
- Run: `pnpm exec ng add @angular/pwa` em `apps/web` (revisar o que ele gera)
- Modify: `apps/web/ngsw-config.json`, `apps/web/public/manifest.webmanifest`, `apps/web/src/app/app.config.ts`
- Create: `apps/web/src/app/core/pwa/app-update.service.ts` (+ spec), `docs/decisions/0006-cronometragem-offline.md`
- Modify: `README.md` (funcionalidades, roteiro de teste offline, roadmap: fase 5 concluída), `docs/arquitetura.md` se citar o mock, `CLAUDE.md` §5.3 só se algo mudou de rumo (não deve)

**Interfaces:**
- `ngsw-config.json`: assetGroup `app` (prefetch: index, css, js — inclui os chunks lazy), `assets` (lazy), **nenhum** dataGroup para `/api/**`.
- `AppUpdate`: escuta `SwUpdate.versionUpdates`; se `VERSION_READY`, expõe `updateAvailable: Signal<boolean>`; a tela de pista mostra "Nova versão disponível — atualize entre baterias" e **nunca** recarrega sozinha.
- ADR 0006: `HEAT_START` na pista e regra da largada mais cedo; status derivado (largada/bandeirada); piloto fora da lista; autor = quem tocou (`WRONG_USER`); bateria sem grid não abre; mescla e duplicatas.

- [ ] **Step 1:** Teste do `AppUpdate` (mock de `SwUpdate`): `VERSION_READY` → `updateAvailable()` true, sem chamar `activateUpdate`.
- [ ] **Step 2–4:** FAIL → implementar → PASS. `pnpm exec ng build` gera `ngsw.json`.
- [ ] **Step 5:** Roteiro manual (no README e executado): `ng build` + servir `dist` com a API; abrir `/cronometragem` online; DevTools → Offline; recarregar; abrir bateria; LARGADA, 10 passagens, penalidade, desclassificar, desfazer, fora da lista, recarregar no meio, bandeirada; voltar online; conferir no banco 1 linha por evento e bateria `FINISHED`. Registrar o resultado na mensagem final.
- [ ] **Step 6:** `pnpm typecheck && pnpm lint && pnpm test` na raiz → tudo verde. Commit `feat(cronometragem): app instalável que abre offline` e `docs: ADR 0006 e roteiro de teste offline; fase 5 concluída`.
