# Resultado oficial (Fase 6b) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O organizador revisa uma categoria no dia, vincula ou descarta as passagens "fora da lista", corrige com motivo e oficializa. O resultado fica congelado por revisão. O público vê "Oficial · Revisão N" e baixa o PDF, e o organizador baixa a planilha.

**Architecture:**
- **Motor:** uma função pura nova, `resolveTimingEvents`, aplica os vínculos (`LINK`) antes de `computeHeatResult`. O ao vivo (`resolveHeat`) passa a usá-la e a incluir os inscritos fora do grid que têm eventos.
- **Novo módulo `apps/api/src/results/`:**
  - estado da categoria no dia;
  - correções e vínculos, que gravam `TimingEvent`s pelo mesmo `ingestTimingBatch` com origem `PANEL`;
  - oficializar e reabrir: o snapshot JSON vai para a tabela `official_results`, calculado com as funções do ao vivo;
  - PDF (`pdfmake`) e planilha (`exceljs`), gerados sob demanda a partir do snapshot.
- **Ao vivo:** a rota do dia serve o congelado quando a categoria no dia está oficial. Uma mensagem SSE `official` avisa os clientes.
- **Painel:** a área `/painel/resultados` tem a lista e a tela de revisão.

**Tech Stack:** Fastify + Zod, Prisma 7 + PostgreSQL, `pdfmake`, `exceljs`, Angular 22 (zoneless, Signals, OnPush) e Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-resultado-oficial-design.md`. Leia a spec junto com este plano. As referências "§" abaixo são dela.

## Global Constraints

- **Idioma e commits:**
  - textos de UI, mensagens de erro e commits em pt-BR; identificadores em inglês;
  - Conventional Commits, **sem** linha `Co-Authored-By` e sem citar o assistente;
  - nunca versionar `CLAUDE.md`, `.claude/`, `.agents/`, `skills-lock.json`, `.superpowers/` nem o PDF do escopo.
- **Append-only:** nunca dar `UPDATE` nem `DELETE` em `timing_events`. Em `official_results`, só os campos de reabertura (`reopenedAt`, `reopenedById`, `reopenReason`) são atualizados, uma única vez.
- **Cálculo único:** o snapshot oficial é montado a partir de `resolveHeat` e `computeLiveDay`. Os mesmos dados geram tela, PDF e planilha, e nenhum código recalcula posição, pontos ou gap.
- **Motor puro:** `resolveTimingEvents` fica em `packages/rules-engine`, sem I/O.
- **Tempo e moeda:** ms inteiros. Formatação só na saída (PDF, planilha e front), com o mesmo formato `m:ss.mmm` de `shared/format/race-time.ts`.
- **Permissão:** todas as rotas de `results` usam `app.requireRole('ORGANIZER')`. No front, a rota `/painel/resultados` usa `requireRoles('ORGANIZER')`. O `TIMEKEEPER` continua podendo lançar pela pista, mas **nunca** `LINK`.
- **LGPD:**
  - rotas públicas, stream e PDF: só nº, nome conforme `Settings.publicNameDisplay` (`publicDisplayName`), equipe, dados de prova e motivos;
  - planilha: nome completo e moto;
  - nunca CPF, telefone, e-mail ou nascimento. Testes conferem.
- **Motivo:**
  - correções e vínculo/descarte exigem `reason` com 5 a 200 caracteres (`trim`);
  - reabrir exige 10 a 500 caracteres;
  - sem motivo → 422 `REASON_REQUIRED` ("Informe o motivo.").
- **Códigos de erro (`AppError`, pt-BR):**

  | Código | Status | Mensagem |
  |---|---|---|
  | `UNRESOLVED_PASSES` | 409 | "Há passagens não identificadas nesta categoria." (`details` com a lista) |
  | `CATEGORY_DAY_NOT_READY` | 409 | "Ainda há baterias desta categoria em andamento neste dia." |
  | `CATEGORY_DAY_OFFICIAL` | 409 | "Esta categoria já foi oficializada neste dia. Reabra para corrigir." |
  | `NOT_OFFICIAL` | 409 | "Esta categoria não está oficializada neste dia." |
  | `REGISTRATION_NOT_IN_HEAT` | 422 | "Essa inscrição não é de uma categoria desta bateria." |
  | `OFFICIAL_NOT_FOUND` | 404 | "Resultado oficial não encontrado." |
  | `NOTHING_TO_LINK` | 422 | "Não há passagens não identificadas com esse número." |

- **Bundle `live`:** importar de `@mxpro/shared` só com `import type`. O chunk de `live-routes` continua sem "zod".
- **Front:** standalone, OnPush, Signals, `inject()`, `@if`/`@for`, rotas lazy e componentes de `shared/ui`. O visual segue o PDF de escopo.
- **Modo aprendizado (CLAUDE.md §11):** todo conceito novo, como download de arquivo pelo `HttpClient` e `linkedSignal`, ganha um comentário de 2–3 linhas dizendo por quê.
- **Valores fixos:**
  - PDF em paisagem quando a geral do dia tiver **mais de 5** baterias;
  - busca do logo com timeout de **3 s** e no máximo **1 MB**;
  - LRU de arquivos com **50** entradas;
  - `PUBLIC_RATE_LIMIT_PER_MIN` com padrão **300**;
  - `deviceId` das ações do painel: `"painel"`.
- **Ambiente (máquina com pouca memória):**
  - nunca rodar `pnpm lint` na raiz: use `pnpm exec eslint <pastas tocadas>`;
  - API: um arquivo de teste por vez (`pnpm --filter api exec vitest run test/<arquivo>.test.ts`), com o Postgres na porta 5433;
  - web: `pnpm exec ng test --watch=false --include='<glob .spec.ts>'`, uma pasta por vez;
  - nunca rodar duas suítes ao mesmo tempo.
- **Pronto em cada task:** `pnpm typecheck`, eslint nas pastas tocadas e os testes do que foi tocado. No web, também `pnpm exec ng build` sem warnings novos.

## Review Focus

1. **Piloto vinculado que não está no grid.** Esse é o caso normal do "fora da lista", e as voltas dele precisam entrar no resultado, no ao vivo e no oficial. Hoje `resolveHeat` só considera o grid. → teste na Task 3.
2. **O tablet recebendo um `LINK` ou uma correção do painel pelo `GET .../events`.** O app de pista não quebra, não conta `LINK` como volta e mostra a penalidade do painel no piloto. → teste na Task 1.
3. **Oficializar com dois cliques ao mesmo tempo, ou em duas abas.** Uma revisão é criada e a outra chamada recebe 409, sem revisão duplicada nem 500. → teste na Task 5.
4. **Nome com acento, motivo longo e logo SVG ou quebrado no PDF.** O PDF sai válido, com o texto pt-BR certo, e o logo quebrado cai no texto da marca. → testes na Task 6.
5. **Página pública aberta quando a categoria é oficializada e depois reaberta.** O selo muda para "Oficial · Revisão 1" e volta para "Provisório" sem recarregar, e o link do PDF some depois da reabertura. → teste na Task 8.

---

### Task 1: Motor e contratos — `LINK` e `resolveTimingEvents`

**Files:**
- Modify: `packages/rules-engine/src/heat-result.ts` (o tipo `TimingEventType` ganha `'LINK'`; o payload ganha `linkedEventIds?: string[]` e `reason?: string`)
- Create: `packages/rules-engine/src/resolve-events.ts` e `packages/rules-engine/src/resolve-events.test.ts`; exportar em `index.ts`
- Modify: `packages/shared/src/timing.ts`:
  - `TIMING_EVENT_TYPES` ganha `'LINK'`;
  - o payload ganha `linkedEventIds: z.array(z.uuid()).min(1).max(200).optional()`;
  - regra: `LINK` exige `registrationId` não nulo, `linkedEventIds` e `reason`.
- Modify: `packages/db/prisma/schema.prisma` (enum `TimingEventType` + `LINK`) e uma nova migration
- Modify: `apps/api/src/timing/timing-events.service.ts` e `apps/api/test/timing-events.test.ts`
- Modify: `apps/web/src/app/features/timekeeping/timing-log.ts` (só se o teste falhar) e `timing-log.spec.ts`

**Interfaces:**
- Produces:
  - `resolveTimingEvents(events: readonly TimingEventInput[]): TimingEventInput[]`. Devolve os eventos **sem** os `LINK`. Cada evento citado por um `LINK` efetivo passa a ter o `registrationId` do `LINK`. Os `UNDO` são mantidos, porque `computeHeatResult` os aplica.
  - `ingestTimingBatch(db, heatId, userId, body, clock, origin: 'TRACK' | 'PANEL' = 'TRACK')`. Com `TRACK`, um evento `LINK` é rejeitado com `INVALID`.

Regras de `resolveTimingEvents`:
- um `LINK` desfeito por `UNDO` (`undoneEventId` = id do `LINK`) não vale;
- dois `LINK`s efetivos citando o mesmo evento: vale o último, por `deviceTimestamp` e depois pelo `id`;
- `LINK` citando um id inexistente: ignora esse id.

- [ ] **Step 1: Testes do motor** (`resolve-events.test.ts`, com o `computeHeatResult` usado no fim):
  - Passagens "fora da lista" (#99, sem inscrição) + `LINK` para A → A ganha essas voltas no `computeHeatResult`.
  - `LINK` desfeito → as voltas voltam a não contar.
  - Dois `LINK`s (A, depois B) → vale B.
  - Passagem vinculada abaixo da volta mínima continua ignorada (`BELOW_MIN_LAP`).
  - `PENALTY` "fora da lista" vinculada soma no `penaltyMs` de A.
  - A saída não contém nenhum evento `LINK`.
- [ ] **Step 2: Testes da API** (`timing-events.test.ts`):
  - `LINK` pela rota de pista (`POST /api/timekeeping/heats/:id/events`, como `TIMEKEEPER`) → `rejected` com `INVALID`, e nada gravado.
  - Com `origin: 'PANEL'` chamando o serviço direto, o `LINK` é aceito.
- [ ] **Step 3: Teste do tablet** (`timing-log.spec.ts`):
  - um `LINK` no log não conta como volta nem quebra o cálculo do cartão;
  - um `PENALTY` com `deviceId: 'painel'` soma no piloto.
- [ ] **Step 4:** Rode cada suíte e confirme que FALHA.
- [ ] **Step 5:** Implemente.
  - Migration: `ALTER TYPE "TimingEventType" ADD VALUE 'LINK'`.
  - `pnpm db:migrate` precisa aplicar do zero e o seed continua rodando.
- [ ] **Step 6:** Rode e confirme que PASSA: rules-engine, shared, `timing-events.test.ts` e a pasta `timekeeping` do web.
- [ ] **Step 7:** Commit `feat(regras): vínculo de passagem fora da lista como evento compensatório`.

### Task 2: Banco e contratos do resultado oficial

**Files:**
- Modify: `packages/db/prisma/schema.prisma` e uma nova migration
- Create: `packages/shared/src/official.ts`, `packages/shared/src/official.test.ts`; exportar em `index.ts`

**Interfaces:**
- Produces:
  - **Model `OfficialResult`** (`@@map("official_results")`), com os campos do §5.4:
    - `id` uuid(7), `eventId`, `eventCategoryId` (FK composta com o evento, como em `Registration`);
    - `day String @db.VarChar(10)`, `revision Int`;
    - `officializedAt`, `officializedById`;
    - `reopenedAt?`, `reopenedById?`, `reopenReason?`;
    - `lastEventReceivedAt DateTime?`, `eventCount Int`, `snapshot Json`;
    - `@@unique([eventCategoryId, day, revision])` e `@@index([eventId, day])`.
  - **Tipos em `official.ts`** (só tipos e zod de corpo de requisição, sem import de runtime pelo bundle `live`):
    ```ts
    export type CategoryDayState = 'PENDING' | 'READY' | 'OFFICIAL';
    export interface OfficialRow { position: number | null; registrationId: string; raceNumber: string; fullName: string; team: string | null; bike: string; laps: number; totalTimeMs: number | null; bestLapMs: number | null; gap: LiveGap | null; status: LiveRowStatus; penaltyMs: number; points: number }
    export interface OfficialHeat { heatId: string; name: string; startedAt: number; flagAt: number | null; configVersionId: string; rows: OfficialRow[] }
    export interface OfficialDayRow { position: number | null; registrationId: string; raceNumber: string; fullName: string; team: string | null; bike: string; totalPoints: number; heats: ({ heatId: string; status: LiveRowStatus; position: number | null; points: number } | null)[] }
    export type OfficialCorrectionKind = 'PENALTY' | 'DSQ' | 'UNDO' | 'LINK' | 'DISCARD';
    export interface OfficialCorrection { heatId: string; heatName: string; raceNumber: string; fullName: string | null; kind: OfficialCorrectionKind; penaltyMs: number | null; reason: string; at: number }
    export interface OfficialSnapshot { schemaVersion: 1; event: { id: string; name: string; timeZone: string }; category: { eventCategoryId: string; categoryId: string; name: string }; day: string; heats: OfficialHeat[]; dayStandings: OfficialDayRow[]; corrections: OfficialCorrection[] }
    export interface OfficialRevisionDto { id: string; revision: number; officializedAt: number; officializedBy: string; reopenedAt: number | null; reopenedBy: string | null; reopenReason: string | null }
    export interface CategoryDaySummaryDto { eventCategoryId: string; categoryId: string; categoryName: string; day: string; state: CategoryDayState; heatsFinished: number; heatsTotal: number; unresolvedCount: number; current: OfficialRevisionDto | null; lateEventCount: number; heatsChanged: boolean }
    export interface UnresolvedGroupDto { heatId: string; heatName: string; raceNumber: string; eventIds: string[]; firstAt: number; lastAt: number }
    export const reasonSchema: z.ZodString;       // trim, 5..200, mensagem "Informe o motivo."
    export const reopenReasonSchema: z.ZodString; // trim, 10..500
    export const penaltyBodySchema;  // { registrationId: uuid; penaltyMs: int 1..3_600_000; reason }
    export const dsqBodySchema;      // { registrationId: uuid; reason }
    export const undoBodySchema;     // { eventId: uuid; reason }
    export const linkBodySchema;     // { raceNumber: /^\d{1,5}$/; registrationId: uuid; reason }
    export const discardBodySchema;  // { raceNumber; reason }
    ```
  - **Estende `LiveDayDto`** (em `live.ts`) com `official: { revision: number; officializedAt: number } | null`.
  - **Estende `LiveEventDto`** com:
    - `officials: { categoryId: string; day: string; revision: number }[]`;
    - em cada `LiveHeatSummaryDto`, `version: number` (pendência N4, Task 7).
  - **Estende `LiveStreamEvent`** na API com `'official'`, que manda `data: { categoryId: string; day: string }`. A Task 5 usa.

- [ ] **Step 1: Testes** (`official.test.ts`):
  - `reasonSchema` recusa `"  abc "` e aceita `"corte de pista"`;
  - `penaltyBodySchema` recusa `penaltyMs` 0 e 1.5;
  - `linkBodySchema` recusa o `raceNumber` `"12a"`.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente o model, a migration e os tipos. Ajuste os pontos da API e do web que montam `LiveDayDto`/`LiveEventDto` com valores neutros (`official: null`, `officials: []`, `version: 0`), para o typecheck passar. As Tasks 5 e 7 preenchem esses valores.
- [ ] **Step 4:** Rode e confirme que PASSA: shared e `pnpm typecheck`. Confirme também que a migration aplica do zero.
- [ ] **Step 5:** Commit `feat(oficial): tabela e contratos do resultado oficial`.

### Task 3: Ao vivo com vínculos e inscritos fora do grid

**Files:**
- Modify: `apps/api/src/live/live-heat.service.ts` e `apps/api/test/live-heat.test.ts`

**Interfaces:**
- Consumes: `resolveTimingEvents` (Task 1).
- Produces:
  - **`resolveHeat` passa a:**
    1. aplicar `resolveTimingEvents` aos eventos antes de `computeHeatResult`;
    2. montar `entries` e `people` com o grid **mais** as inscrições que têm evento efetivo (após vínculo) na bateria e cuja `eventCategoryId` é de uma categoria da bateria, em qualquer status;
    3. expor `unresolved: UnresolvedGroupDto[]`: os eventos efetivos sem `registrationId` com `payload.raceNumber`, de tipo `LAP_PASS`, `PENALTY` ou `DSQ`, agrupados por `raceNumber`.
  - **`ResolvedHeat.people`** ganha `fullName: string` e `bike: string` em cada pessoa. O `displayName` continua.

- [ ] **Step 1: Testes:**
  - Inscrito da categoria **fora do grid**, identificado pela pista pelo nº, aparece com as voltas dele.
  - Passagens #99 não identificadas + `LINK` para C, que está fora do grid → C aparece, e `unresolved` fica vazio.
  - Sem `LINK`, `unresolved` traz o grupo #99 com os `eventIds`.
  - `UNDO` de todas as passagens #99 (descarte) → `unresolved` vazio.
  - `JSON.stringify` do `LiveHeatDto` continua sem `fullName` e sem `bike`: eles ficam só em `people` e não saem na rota pública.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode também `live-routes.test.ts` e `live-stream.test.ts`, um arquivo por vez.
- [ ] **Step 5:** Commit `fix(ao-vivo): passagens vinculadas e pilotos fora do grid entram na classificação`.

### Task 4: API — categoria no dia, correções, vínculo e descarte

**Files:**
- Create:
  - `apps/api/src/results/category-day.service.ts`
  - `apps/api/src/results/corrections.service.ts`
  - `apps/api/src/routes/results.ts`
  - `apps/api/test/results-corrections.test.ts`
- Modify: `apps/api/src/app.ts` (registrar `resultsRoutes`)

**Interfaces:**
- Consumes: `resolveHeat` (Task 3), `ingestTimingBatch(..., 'PANEL')` (Task 1) e os schemas da Task 2.
- Produces:
  - **`categoryDayHeats(db, eventId, eventCategoryId, day): Promise<ResolvedHeat[]>`:**
    - baterias do evento que incluem a categoria, cujo dia (`startedAt ?? scheduledAt`, via `eventDayKey`) é `day`;
    - todas, inclusive as canceladas, para contar o estado;
    - usa uma variante de `resolveHeat` que aceita evento `DRAFT` e bateria `CANCELED`. Crie o parâmetro `opts: { includeNonPublic?: boolean }` em `resolveHeat`.
  - **`categoryDayState(...)`** segue o §5.1:
    - `PENDING`: alguma bateria não está `FINISHED` nem `CANCELED`, ou nenhuma está `FINISHED`;
    - `OFFICIAL`: a última revisão existe e não foi reaberta;
    - `READY`: os outros casos.
  - **`listCategoryDays(db, eventId): Promise<CategoryDaySummaryDto[]>`:**
    - uma entrada por (categoria do evento × dia com bateria), na ordem de dia e de nome da categoria;
    - `unresolvedCount` soma os grupos de **todas** as baterias da categoria no dia, porque a bateria mista bloqueia todas as suas categorias (§5.1);
    - `lateEventCount` e `heatsChanged` ficam 0/false até a Task 5.
  - **Rotas (todas `ORGANIZER`):**
    - `GET /api/events/:id/results` → `CategoryDaySummaryDto[]`
    - `GET /api/events/:id/results/:eventCategoryId/:day`, que devolve:
      ```ts
      {
        summary: CategoryDaySummaryDto;
        heats: (LiveHeatDto & { people: { registrationId; raceNumber; fullName; team }[] })[];
        unresolved: UnresolvedGroupDto[];
        day: LiveDayDto;
        revisions: OfficialRevisionDto[];
        events: { heatId; id; type; registrationId; raceNumber; at; reason }[];
      }
      ```
      `events` são os efetivos que podem ser desfeitos, para a tela "Desfazer…".
    - `POST /api/events/:id/heats/:heatId/corrections/penalty` (`penaltyBodySchema`)
    - `POST .../corrections/dsq` (`dsqBodySchema`)
    - `POST .../corrections/undo` (`undoBodySchema`)
    - `POST .../unidentified/link` (`linkBodySchema`)
    - `POST .../unidentified/discard` (`discardBodySchema`)
    - Cada `POST` responde `201 { accepted: string[] }`.

Regras dos `POST`:
- **Como grava:** o serviço monta os `TimingEvent`s com:
  - `id = randomUUID()`;
  - `deviceTimestamp` = `app.now()`;
  - `source: 'MANUAL'`, `deviceId: 'painel'`, `createdById` = organizador;
  - `payload.reason`.

  Depois chama `ingestTimingBatch(..., 'PANEL')`, grava o `AuditLog` (§5.2 e §5.3, com `before`/`after` = posição e `totalTimeMs` do piloto, calculados por `resolveHeat` antes e depois) e chama `app.live.notifyHeatChanged(heatId)`.
- **Bloqueio por oficialização:** se a categoria afetada já está `OFFICIAL` no dia da bateria → 409 `CATEGORY_DAY_OFFICIAL`. A categoria afetada é:
  - a da inscrição, para penalidade, desclassificação e vínculo;
  - a do evento desfeito, para o desfazer. Se o evento não tem inscrição, vale qualquer categoria da bateria.

  O descarte nunca é bloqueado (§5.2).
- **Vínculo:**
  - a inscrição precisa ser de uma categoria da bateria; caso contrário, 422 `REGISTRATION_NOT_IN_HEAT`;
  - o `LINK` cita **todos** os eventos não identificados efetivos daquele `raceNumber` na bateria;
  - sem nenhum evento não identificado com aquele número na bateria → 422 `NOTHING_TO_LINK`; a mesma regra vale para o descarte.
- **Descarte:** um `UNDO` por evento do grupo, todos com o mesmo motivo.

- [ ] **Step 1: Testes** (Postgres real):
  - penalidade de 10 s com motivo → o piloto ganha `penaltyMs` 10000 na rota pública da bateria, e existe um `AuditLog` `correction.penalty` com o motivo;
  - sem motivo → 422 `REASON_REQUIRED`;
  - `SECRETARY` e `TIMEKEEPER` → 403 em todas as rotas;
  - vincular #99 a uma inscrição de outra categoria (fora da bateria) → 422;
  - vincular #99 a C → C aparece com as voltas, e `unresolvedCount` volta a 0;
  - descartar #99 → `unresolvedCount` 0, e as voltas não vão para ninguém;
  - desfazer a penalidade → `penaltyMs` 0;
  - o detalhe mostra o estado `PENDING` enquanto uma bateria está `IN_PROGRESS` e `READY` com todas `FINISHED` ou `CANCELED`;
  - bateria mista MX1+MX2 com #99 não identificado → as duas categorias têm `unresolvedCount` 1.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(resultados): correções do organizador e vínculo de passagens fora da lista`.

### Task 5: API — oficializar, reabrir e ao vivo com o oficial

**Files:**
- Create: `apps/api/src/results/official.service.ts` e `apps/api/test/results-official.test.ts`
- Modify:
  - `apps/api/src/results/category-day.service.ts`, com `lateEventCount` e `heatsChanged`;
  - `apps/api/src/routes/results.ts`;
  - `apps/api/src/live/live-bus.ts` (tipo `'official'`, `publishOfficial(eventId, categoryId, day)` e invalidação do cache de dia/evento);
  - `apps/api/src/live/live-day.service.ts` e `apps/api/src/live/live-event.service.ts`.

**Interfaces:**
- Produces:
  - `buildSnapshot(db, eventId, eventCategoryId, day): Promise<{ snapshot: OfficialSnapshot; lastEventReceivedAt: Date | null; eventCount: number }>`. Usa `categoryDayHeats` e `computeDayStandings` exatamente como `computeLiveDay`: extraia daí a parte comum para não duplicar.
    - `corrections` lista os eventos efetivos com `payload.reason` nas baterias da categoria no dia: `PENALTY`, `DSQ`, `UNDO` (que vira `DISCARD` quando o alvo era não identificado) e `LINK`.
    - O corte (`eventCount` e `lastEventReceivedAt`) conta só os eventos que afetam a categoria, conforme a spec §5.4 ("O corte").
  - `officialize(db, eventId, eventCategoryId, day, userId): Promise<OfficialRevisionDto>`. Numa transação:
    1. trava as baterias (`SELECT … FOR UPDATE`);
    2. confere o estado `READY` (senão 409 `CATEGORY_DAY_NOT_READY` ou `CATEGORY_DAY_OFFICIAL`);
    3. confere que não há não identificados (409 `UNRESOLVED_PASSES` com `details`);
    4. `revision` = max + 1, e a violação do unique vira 409 `CATEGORY_DAY_OFFICIAL`;
    5. grava o `AuditLog` `official.publish`.

    Depois do commit, chama `app.live.publishOfficial(...)`.
  - `reopen(db, officialResultId, userId, reason): Promise<OfficialRevisionDto>`. Só a revisão vigente pode ser reaberta; caso contrário, 409 `NOT_OFFICIAL`. Grava o `AuditLog` `official.reopen` e publica.
  - Rotas (`ORGANIZER`):
    - `POST /api/events/:id/results/:eventCategoryId/:day/officialize` → 201 `OfficialRevisionDto`;
    - `POST /api/events/:id/official-results/:officialResultId/reopen` (`{ reason }`) → 200.
  - **`categoryDayState`/`listCategoryDays`:**
    - `lateEventCount` = eventos que entram no corte com `serverReceivedAt > lastEventReceivedAt`, mais a diferença de contagem;
    - `heatsChanged` = o conjunto e os status das baterias do snapshot diferem dos atuais.
  - **Ao vivo:**
    - `computeLiveDay`: se a categoria no dia está `OFFICIAL`, devolve o snapshot vigente convertido para `LiveDayDto` com `displayName = publicDisplayName(fullName, modo atual)`, `provisional: false` e `official: { revision, officializedAt }`. Sem oficial, mantém o comportamento de hoje com `official: null`.
    - `computeLiveEvent` preenche `officials` (só as revisões vigentes).
    - O stream manda `event: official` com `{ categoryId, day }`, sendo `categoryId` o do catálogo, como nas rotas públicas.

- [ ] **Step 1: Testes:**
  - oficializar com uma bateria `IN_PROGRESS` → 409 `CATEGORY_DAY_NOT_READY`;
  - com #99 pendente → 409 `UNRESOLVED_PASSES`;
  - caminho feliz → revisão 1, `AuditLog`, e o snapshot com as mesmas posições e pontos da rota pública do dia antes de oficializar;
  - **duas chamadas simultâneas (`Promise.all`) → exatamente uma 201 e uma 409, e uma linha no banco;**
  - depois de oficializar, um lote atrasado da pista com uma volta a mais → a rota pública do dia continua igual ao snapshot e `lateEventCount` é 1;
  - reabrir sem motivo → 422; reabrir com motivo → a rota do dia volta a `provisional`/`official: null`; oficializar de novo → revisão 2, e a revisão 1 continua no banco com `reopenedAt`;
  - corrigir uma categoria `OFFICIAL` → 409 `CATEGORY_DAY_OFFICIAL`;
  - `publicNameDisplay = INITIALS` → a rota do dia oficial mostra iniciais; o snapshot no banco guarda o nome completo;
  - o stream recebe `official` ao oficializar e ao reabrir;
  - a rota pública do dia oficial não contém `bike`, e-mail, telefone nem CPF;
  - cancelar uma bateria depois de oficializar → `heatsChanged: true`.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode também `live-routes.test.ts` e `live-stream.test.ts`, um arquivo por vez.
- [ ] **Step 5:** Commit `feat(resultados): oficializar e reabrir categoria no dia com revisões`.

### Task 6: API — PDF e planilha

**Files:**
- Create:
  - `apps/api/src/results/official-pdf.ts`
  - `apps/api/src/results/official-xlsx.ts`
  - `apps/api/src/results/official-files.ts` (LRU, busca do logo, nome do arquivo)
  - `apps/api/test/results-files.test.ts`
- Modify: `apps/api/package.json` (`pnpm --filter api add pdfmake exceljs` e os `@types` necessários) e `apps/api/src/routes/results.ts` / `apps/api/src/routes/live.ts`

**Interfaces:**
- Consumes: `OfficialSnapshot` (Task 2) e `Settings` (`brandName`, `primaryColor`, `logoUrl`, `publicNameDisplay`).
- Produces:
  - `buildOfficialPdfDoc(snapshot, revision: { revision: number; officializedAt: number; reopened: boolean; supersededBy: number | null }, branding: { brandName: string; primaryColor: string; logo: { kind: 'png' | 'jpeg' | 'svg'; data: string } | null; nameMode: PublicNameDisplay }): TDocumentDefinitions`. É **pura** e segue o layout do §5.6.
  - `renderPdf(doc): Promise<Buffer>`. Usa a API Node do `pdfmake` da versão instalada (leia o README dela) e a Roboto que vem com o pacote.
  - `buildOfficialXlsx(snapshot, revision): Promise<Buffer>`. Abas "Bateria 1"… (com o nome real da bateria, cortado em 31 caracteres e sem `[]:*?/\`), "Geral do dia" e "Penalidades". Os tempos ficam numa coluna em ms (oculta) mais uma coluna formatada; nome completo e moto.
  - `fetchLogo(url: string | null, fetcher = fetch): Promise<... | null>`. Timeout de 3 s, até 1 MB, só PNG/JPEG/SVG por `content-type`; qualquer falha devolve `null`.
  - `officialFileName(snapshot, revision, ext)`, por exemplo `resultado-copa-verao-etapa-2-mx2-2026-12-14-rev1.pdf` (slug sem acento).
  - LRU de 50 entradas pela chave `(officialResultId, formato, settings.updatedAt)`.
  - **Rotas:**
    - Pública: `GET /api/public/live/events/:eventId/official/:categoryId/:day.pdf`. O `categoryId` é o do catálogo, como nas rotas públicas da 6a (a spec escreve `eventCategoryId`; usamos o mesmo identificador das rotas vizinhas). Serve só a revisão vigente, com 404 `OFFICIAL_NOT_FOUND` se não houver. `Content-Disposition: attachment` e `Cache-Control: public, max-age=30`.
    - Organizador: `GET /api/events/:id/official-results/:officialResultId.pdf` e `.xlsx`, para qualquer revisão. Revisão reaberta leva a marca d'água "SUBSTITUÍDO PELA REVISÃO N+1" ou "REABERTO".

- [ ] **Step 1: Testes:**
  - `buildOfficialPdfDoc` com um snapshot fixo: contém "RESULTADO OFICIAL", "Revisão 1", as posições, o motivo "corte de pista na curva 4", e `pageOrientation` `'portrait'` com 5 baterias e `'landscape'` com 6;
  - com `nameMode: 'INITIALS'`, o texto do doc não contém o nome completo;
  - piloto "João Ávila" aparece com os acentos;
  - `renderPdf` devolve um buffer que começa com `%PDF-`;
  - `fetchLogo` com fetcher que estoura o tempo, devolve 404 ou devolve `text/html` → `null`, e o doc usa o `brandName`;
  - `buildOfficialXlsx`, relido com `exceljs`, tem as abas esperadas, os valores da linha 1 e nenhuma coluna de e-mail ou CPF;
  - rota pública 200 com `content-type: application/pdf` e 404 depois de reabrir;
  - rota do organizador `.xlsx` → 200, e 403 para `SECRETARY`.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `feat(resultados): PDF e planilha do resultado oficial`.

### Task 7: API — pendências da 6a (N4, N2, N3)

**Files:**
- Modify:
  - `apps/api/src/live/live-event.service.ts` e `apps/api/src/live/live-bus.ts` (`version` por bateria no resumo, vinda do mapa de versões do hub);
  - `apps/api/src/live/live-stream.ts` (N2);
  - `apps/api/src/config.ts` e `apps/api/src/routes/live.ts` (N3);
  - `apps/api/test/live-routes.test.ts` e `apps/api/test/live-stream.test.ts`.

**Interfaces:**
- Produces:
  - `LiveHeatSummaryDto.version` = a mesma `version` que o `LiveHeatDto` daquela bateria teria agora; 0 quando nunca foi calculada.
  - Stream (N2): se a foto inicial falhar depois do `200`, o servidor escreve `event: error`, `data: {"code":"SNAPSHOT_FAILED"}` e fecha.
  - `config.publicRateLimitPerMin` vem de `PUBLIC_RATE_LIMIT_PER_MIN` (inteiro ≥ 1, padrão 300) e vale para todas as rotas públicas `/api/public/live/*`, inclusive o PDF.

- [ ] **Step 1: Testes:**
  - depois de uma correção numa bateria `FINISHED`, a `version` dela no `GET` do evento aumenta;
  - com a foto inicial forçada a falhar (dep injetada), o cliente recebe `event: error` e a conexão fecha;
  - com `PUBLIC_RATE_LIMIT_PER_MIN=2`, o 3º GET em 1 min → 429.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA.
- [ ] **Step 5:** Commit `fix(ao-vivo): versão por bateria no resumo, erro da foto inicial e limite público configurável`.

### Task 8: Web — página pública com o oficial e as pendências da 6a

**Files:**
- Modify:
  - `apps/web/src/app/features/live/live-feed.service.ts`, `live-api.ts`, `live.model.ts` e `live.testing.ts`;
  - `event-page/*`;
  - os specs correspondentes.

**Interfaces:**
- Consumes: `LiveDayDto.official`, `LiveEventDto.officials`, `LiveHeatSummaryDto.version` e a mensagem `official` (Tasks 2, 5 e 7). Tudo com `import type`.
- Produces:
  - **`LiveFeed`:**
    - ouve `official`, recarrega o evento e emite um sinal `officialChanged` com `{ categoryId, day }`;
    - ouve `error` do servidor (N2) e o conta como falha do SSE, o que leva ao polling pela regra dos 3 erros;
    - no polling, busca de novo toda bateria cujo `version` no resumo for maior que a do `LiveHeatDto` guardado (N4).
  - **Página pública:**
    - na aba de uma categoria oficial no dia selecionado: selo "Oficial · Revisão N" no lugar de "Provisório" e o link "Baixar resultado oficial (PDF)" para a rota pública da Task 6;
    - `officialChanged` da categoria e do dia em tela recarrega a geral do dia na hora, sem o debounce de 2 s;
    - textos: falha do `/current` → "Não foi possível conectar. Tentando de novo…"; erro da geral do dia → "Não foi possível carregar a geral do dia." com nova tentativa em 5 s; enquanto o evento carrega → "Carregando…", nunca "Aguarde a próxima bateria".

- [ ] **Step 1: Testes:**
  - stream `official` → o selo muda para "Oficial · Revisão 1" e o link aparece;
  - novo `official` depois de reabrir, com `official: null` no dia → volta "Provisório" e o link some;
  - `event: error` do servidor 3 vezes → modo polling;
  - polling com `version` maior no resumo para uma bateria `FINISHED` fora do ar → `GET` dessa bateria;
  - os três textos acima.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode `ng build` e confira que o chunk de `live-routes` não tem "zod".
- [ ] **Step 5:** Commit `feat(ao-vivo): página pública mostra o resultado oficial e o PDF`.

### Task 9: Web — lista de resultados no painel

**Files:**
- Create:
  - `apps/web/src/app/features/organizer/results/results-api.ts`
  - `results.testing.ts`
  - `results-list/results-list.{ts,html,spec.ts}`
- Modify: `apps/web/src/app/features/organizer/organizer.routes.ts`, com `resultados` deixando o `ComingSoon`, lazy e `canMatch: [requireRoles('ORGANIZER')]`

**Interfaces:**
- Produces: o serviço `ResultsApi`, com:
  - `list(eventId)`;
  - `detail(eventId, eventCategoryId, day)`;
  - `penalty`, `dsq`, `undo`, `link` e `discard` (`heatId`, corpo);
  - `officialize(eventId, eventCategoryId, day)`;
  - `reopen(eventId, officialResultId, reason)`;
  - `downloadOfficial(eventId, officialResultId, 'pdf' | 'xlsx')`, que baixa por `HttpClient` com `responseType: 'blob'` e um `<a download>` temporário, porque a rota exige o cookie de sessão.

Tela `/painel/resultados`:
- escolha de evento, com o evento atual pré-selecionado, e de dia, em abas;
- uma linha por categoria com:
  - o estado: "Aguardando baterias", "Pronta para oficializar" ou "Oficial · Rev. N";
  - "N/M baterias encerradas";
  - o selo "Não identificadas: N" quando houver;
  - o selo "Eventos depois da oficialização: N" quando houver;
  - os botões **Revisar** (rota da Task 10), **PDF** e **Planilha** (estes quando oficial).

- [ ] **Step 1: Testes** (com `HttpTestingController`):
  - os três estados aparecem com os textos certos;
  - os selos aparecem só quando há valor;
  - "Revisar" navega para `/painel/resultados/:eventId/:eventCategoryId/:day`;
  - PDF chama `downloadOfficial` com `'pdf'`.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode também o `ng build`.
- [ ] **Step 5:** Commit `feat(resultados): lista de categorias por dia no painel`.

### Task 10: Web — tela de revisão, oficializar e reabrir

**Files:**
- Create: `apps/web/src/app/features/organizer/results/result-review/result-review.{ts,html,spec.ts}` e diálogos de correção (no mesmo diretório; o construtor escolhe quantos arquivos)
- Modify: `organizer.routes.ts`, com a rota `resultados/:eventId/:eventCategoryId/:day`

**Interfaces:**
- Consumes: `ResultsApi` (Task 9).

Tela (§6):
- **Cabeçalho:** categoria, dia e estado.
- **Avisos no topo**, cada um com o botão **Reabrir**:
  - "N eventos chegaram depois da oficialização";
  - "As baterias deste dia mudaram depois da oficialização".
- **Quadro "Passagens não identificadas":** nº, bateria, quantidade, horário. Ações:
  - **Vincular a…**: busca por nº ou nome entre as `people` da bateria e outras inscrições das categorias da bateria. A lista de inscrições vem do detalhe;
  - **Descartar**.
- **Uma tabela por bateria** (POS, Nº, PILOTO, VOLTAS, TOTAL, MELHOR, DIF., PEN.) com o menu por piloto: **+ Penalidade**, **Desclassificar** e **Desfazer…** (lista os eventos desfazíveis do piloto).
- **Formulários de motivo:**
  - campo com contador e mínimo de 5;
  - abaixo do campo, o texto "Este motivo aparece no PDF público.";
  - penalidade aceita `10`, `10s` ou `1:05`, convertidos para ms. Qualquer outro formato → "Use segundos (10) ou minutos (1:05).".
- **"Geral do dia"**.
- **Histórico de revisões:** revisão, quem, quando, motivo da reabertura, PDF e Planilha.
- **Botão Oficializar:**
  - desabilitado fora de `READY` ou com não identificadas, com uma dica do motivo;
  - abre o `confirm-dialog` com o pódio da geral do dia (top 3) e "Depois de oficializar, correções exigem reabrir.".
- **Botão Reabrir:** diálogo com motivo de pelo menos 10 caracteres.
- **Erros da API:** viram toast com a `message`. `UNRESOLVED_PASSES` recarrega o detalhe.

- [ ] **Step 1: Testes:**
  - vincular envia `{ raceNumber, registrationId, reason }` e recarrega;
  - motivo com 4 caracteres → botão desabilitado;
  - penalidade `1:05` → `penaltyMs` 65000, e `1,5` → mensagem de formato;
  - "Oficializar" desabilitado com `unresolvedCount` > 0;
  - confirmar oficializar → `POST` e o estado vira "Oficial · Rev. 1";
  - reabrir com motivo curto → bloqueado;
  - aviso de eventos atrasados aparece com `lateEventCount` 2;
  - 409 `CATEGORY_DAY_OFFICIAL` → toast com a mensagem.
- [ ] **Step 2:** Rode e confirme que FALHA.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Rode e confirme que PASSA. Rode também o `ng build`.
- [ ] **Step 5:** Commit `feat(resultados): revisão, correções e oficialização no painel`.

### Task 11: ADR 0008, README e teste manual ponta a ponta

**Files:**
- Create: `docs/decisions/0008-resultado-oficial.md`, com:
  - snapshot JSON por revisão;
  - `LINK` como evento compensatório;
  - `pdfmake` em vez de Puppeteer;
  - oficial por categoria no dia;
  - reabrir com motivo.
- Modify: `README.md`, com:
  - as rotas novas;
  - `PUBLIC_RATE_LIMIT_PER_MIN`;
  - o roteiro manual;
  - a marcação "Fase 6b concluída".

- [ ] **Step 1:** Escreva o ADR e o README.
- [ ] **Step 2: Rodada manual** com Chrome real (`playwright-core`, como na 6a, usando o build de produção e a API real), seguindo o "Sucesso" do §1 da spec:
  1. bateria com #99 não identificado;
  2. vincular;
  3. aplicar +10 s;
  4. oficializar;
  5. conferir que a página pública mostra "Oficial · Revisão 1" em poucos segundos e que o PDF baixado tem as mesmas posições da tela;
  6. enviar um lote atrasado: o oficial não muda e o painel avisa;
  7. reabrir, oficializar e conferir a Revisão 2.

  Anote os tempos no relatório. Pare todos os processos iniciados.
- [ ] **Step 3: Verificação final**, um item por vez:
  1. `pnpm typecheck`;
  2. eslint nas pastas tocadas;
  3. rules-engine e shared;
  4. a API, arquivo por arquivo;
  5. o web, pasta por pasta;
  6. `ng build`.
- [ ] **Step 4:** Commit `docs: ADR 0008 e roteiro do resultado oficial; fase 6b concluída`.
