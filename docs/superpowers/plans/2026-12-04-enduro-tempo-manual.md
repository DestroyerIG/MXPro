# Enduro com tempo digitado e inscrição manual — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O organizador configura uma categoria como Enduro, com especiais, pontos e desempate. A secretaria cadastra inscrições à mão, já confirmadas e sem Pix, e digita o tempo de cada piloto em cada especial. O sistema calcula o resultado do dia, e o caminho que já existe faz o resto: oficializar, PDF, planilha e ranking do campeonato.

**Architecture:**
- **Motor:** a config ganha a variante `EnduroConfigV1`, numa união discriminada por `modality`, e a função pura `computeEnduroDay`.
- **Tempos:** ficam na tabela append-only `enduro_stage_times`, com trigger que recusa UPDATE/DELETE. O valor vigente é o último registro de cada (inscrição, dia, `specialKey`).
- **Resultado oficial:** reaproveita `official_results`. O snapshot vira uma união; o novo tem `kind: 'ENDURO'` e `dayStandings` com **uma entrada sintética em `heats`**, por isso o ranking da fase 7 não muda.
- **Inscrição manual:** cria `User` PILOT sem senha e com e-mail opcional, e a inscrição já `CONFIRMED`, com `source: 'MANUAL'` e consentimento `method: 'PAPER'`.

**Tech Stack:** Fastify + Zod, Prisma 7 + PostgreSQL, `pdfmake`, `exceljs`, Angular 22 (zoneless, Signals, OnPush) e Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-enduro-tempo-manual-design.md`. Leia a spec junto com este plano. As referências "§" abaixo são dela.

## Global Constraints

- **Idioma e commits:**
  - textos de UI, mensagens de erro e commits em pt-BR; identificadores em inglês;
  - Conventional Commits, **sem** linha `Co-Authored-By` e sem citar o assistente;
  - nunca versionar `CLAUDE.md`, `.claude/`, `.agents/`, `skills-lock.json`, `.superpowers/`, o PDF do escopo nem `packages/db/criar-usuario.local.ts`. Arquivos entram no stage **um a um**, pelo caminho.
- **Tempo:** sempre em **ms inteiros**. Um tempo de especial vale de **1 000 ms a 86 400 000 ms** (1 s a 24 h). Entrada aceita `ss.mmm`, `m:ss.mmm` e `h:mm:ss.mmm`; casas decimais de 0 a 3 são completadas com zeros.
- **Config Enduro (§6.1):**
  - `specials` com 1 a 30 itens `{ key, name }`;
  - `key` é estável, gerada ao criar (formato `es_<8 chars [a-z0-9]>`) e única na lista;
  - `name` tem 1 a 20 caracteres, nomes únicos ignorando maiúsculas; o nome padrão é `ES1`, `ES2`, …;
  - `points` segue as mesmas regras do motocross;
  - `tiebreak ∈ { 'BEST_SPECIAL', 'LAST_SPECIAL' }`, padrão `'BEST_SPECIAL'`.
- **Congelamento:**
  - Enduro fica congelado quando existe **qualquer** registro em `enduro_stage_times` da categoria;
  - Motocross continua congelado pela bateria que largou.
- **Append-only:**
  - `enduro_stage_times` nunca recebe UPDATE/DELETE;
  - apagar um tempo = novo registro com `timeMs = null`;
  - substituir ou apagar um valor existente exige `reason` (de 5 a 500 caracteres) e grava `AuditLog` (`entityType 'enduro_time'`, `action 'time.correct'`, `before {timeMs}`, `after {timeMs}`).
- **Permissão:**
  - digitar tempos, ver a grade, inscrição manual e busca de pilotos: ORGANIZER e SECRETARY;
  - regras, oficializar e reabrir: ORGANIZER, como hoje.
- **Dia oficial:** enquanto o (categoria, dia) tem resultado oficial vigente, gravar tempos falha com **409 `RESULT_OFFICIAL`**, "Este resultado está oficializado. Reabra para corrigir.".
- **Snapshot:** o snapshot de motocross antigo, sem `kind`, continua lido como motocross. O snapshot ENDURO tem `schemaVersion: 1, kind: 'ENDURO'`, e o seu `dayStandings[i].heats` é `[{ heatId: 'enduro-day', status, position, points }]`.
- **Privacidade:**
  - nenhuma rota pública expõe e-mail;
  - a busca de pilotos (`GET /pilots?search=`) é só para a equipe, devolve no máximo 20 itens `{ id, name, emailMasked, lastRaceNumber }` e exige ao menos 2 caracteres;
  - `emailMasked` tem o formato `r***@gmail.com`.
- **Login:** usuário com `passwordHash` nulo nunca loga. A resposta é a mesma de senha errada, sem revelar se a conta existe.
- **Migração aditiva:** sai em uma só migração, `enduro_tempo_manual`, e roda no `prisma migrate deploy` sem passo manual.
- **Máquina com pouca memória:**
  - nunca rodar `pnpm test`/`pnpm lint` na raiz;
  - testes de API **um arquivo por vez**;
  - testes web **uma pasta por vez** (`pnpm exec ng test --watch=false --include <pasta>`).
- **Angular:** standalone, OnPush e Signals; conceito novo ganha um comentário curto de "por quê" (CLAUDE.md §11).

## Review Focus

1. **Piloto cadastrado duas vezes.** Na inscrição manual, um piloto que já existe tem que ser achado pela busca. Criar "novo" com um e-mail que já existe responde 409 `PILOT_EMAIL_EXISTS` e devolve o id do piloto para a tela oferecer "usar este piloto". Teste na Task 3.
2. **Tempo digitado com vírgula ou sem milissegundos** (`4:12,3`, `4:12`, `252.31`). Tem que virar o ms certo ou ser recusado com mensagem clara, nunca gravar valor errado em silêncio. Teste na Task 1 (parser em shared).
3. **Especial removida ou reordenada depois de digitar tempos.** Os tempos continuam na especial certa, e a especial removida some do cálculo e da grade. Teste na Task 4.
4. **Dois usuários salvando a mesma célula.** O último registro vence, os dois registros ficam guardados, e a segunda gravação conta como correção: sem `reason`, responde 422. Teste na Task 4.
5. **Reabrir e oficializar de novo com tempo corrigido.** O ranking do campeonato passa a refletir o tempo novo, e a revisão anterior continua no histórico. Teste na Task 5.

---

### Task 1: Motor e shared — config Enduro, `computeEnduroDay` e leitura de tempo

**Files:**
- Modify: `packages/rules-engine/src/config.ts`, `packages/rules-engine/src/config.schema.ts`, `packages/rules-engine/src/index.ts`
- Create: `packages/rules-engine/src/enduro.ts`, `packages/rules-engine/src/enduro.test.ts`
- Modify: `packages/rules-engine/src/config.test.ts`
- Create: `packages/shared/src/time-input.ts`, `packages/shared/src/time-input.test.ts`; Modify: `packages/shared/src/index.ts`
- Modify (só o estreitamento de tipo): `apps/api/src/events/grid.service.ts`, `apps/api/src/live/live-heat.service.ts`, `apps/api/src/timing/timekeeping-heats.service.ts` e qualquer outro ponto que o `pnpm typecheck` acusar

**Interfaces:**
- Produces:
  - `EnduroConfigV1 { schemaVersion: 1; modality: 'ENDURO'; specials: { key: string; name: string }[]; points: number[]; tiebreak: EnduroTiebreak }`;
  - `RaceConfig = MotocrossConfigV1 | EnduroConfigV1`;
  - `ENDURO_TIEBREAKS = ['BEST_SPECIAL','LAST_SPECIAL'] as const`, `ENDURO_TIEBREAK_LABELS` (`'Melhor tempo numa especial'`, `'Melhor tempo na última especial'`);
  - `ENDURO_TEMPLATE` (3 especiais `ES1..ES3`, `DEFAULT_POINTS`, `BEST_SPECIAL`);
  - `newSpecialKey(random: () => number = Math.random): string`;
  - `enduroConfigSchema`; `raceConfigSchema` (união discriminada por `modality`);
  - `computeEnduroDay(config: EnduroConfigV1, entries: EnduroEntry[]): EnduroDayRow[]`;
  - `EnduroEntry { registrationId: string; raceNumber: string; times: Record<string, number> }` (chave = `specialKey`);
  - `EnduroDayRow { registrationId; position: number | null; specials: (number | null)[]; totalMs: number | null; gapMs: number | null; status: 'FINISHED' | 'INCOMPLETE'; points: number }`; a ordem de `specials` é a de `config.specials`;
  - em shared: `parseTimeInput(text: string): { ok: true; ms: number } | { ok: false; message: string }` e `formatTimeMs(ms: number): string` (`m:ss.mmm`, ou `h:mm:ss.mmm` a partir de 1 h).

- [ ] **Step 1: Testes do motor** (`enduro.test.ts`):
  - **soma e ordena:** com tempos ES1/ES2 de três pilotos, as posições ficam 1, 2, 3, `gapMs` do líder é `null` e dos demais é a diferença, e os pontos são 25, 22, 20;
  - **empate BEST_SPECIAL:** totais iguais; vence quem tem a menor especial. Se as melhores empatam, compara a segunda melhor. Se tudo empata, os dois ficam com a mesma posição e o próximo pula (1, 1, 3);
  - **empate LAST_SPECIAL:** vence o melhor na última especial; empatando, olha a penúltima;
  - **incompleto:** sem tempo em uma especial dá `status 'INCOMPLETE'`, `position null`, `totalMs null`, 0 pontos. Fica abaixo dos completos, ordenado por nº de especiais feitas (desc), depois soma parcial (asc), depois `raceNumber` (numérico);
  - **especial fora da config:** tempo numa `key` que não está na config é ignorado;
  - **ordem da entrada:** embaralhar `entries` não muda a saída;
  - **schema:**
    - aceita `ENDURO_TEMPLATE`;
    - recusa 0 ou 31 especiais;
    - recusa `key` repetida e nome repetido ignorando maiúsculas (mensagem "Os nomes das especiais devem ser diferentes.");
    - recusa um `modality` que não seja MOTOCROSS/ENDURO.
- [ ] **Step 2: Testes de `parseTimeInput`:**
  - aceita: `'4:12.310'` → 252310; `'4:12,3'` → 252300; `'252.31'` → 252310; `'1:02:03.004'` → 3723004; `'4:12'` → 252000;
  - recusa, com mensagem pt-BR "Use o formato m:ss.mmm (ex.: 4:12.310).": `''`, `'4:61.000'` (segundos ≥ 60), `'abc'` e `'4:12.3456'`;
  - recusa `'0.5'`, abaixo de 1 s, com "O tempo deve ser de pelo menos 1 segundo.";
  - `formatTimeMs(252310)` = `'4:12.310'` e `formatTimeMs(3723004)` = `'1:02:03.004'`.
- [ ] **Step 3: Rodar e ver falhar:** `pnpm --filter @mxpro/rules-engine test` e `pnpm --filter @mxpro/shared test`.
- [ ] **Step 4: Implementar.**
  - O desempate é uma comparação lexicográfica dos vetores de tempos: ordenados crescentes para `BEST_SPECIAL`, na ordem inversa da config para `LAST_SPECIAL`.
  - Nos consumidores de `raceConfigSchema` da API, quando `config.modality !== 'MOTOCROSS'`, trate como "sem config de motocross": pule o grid, o cálculo ao vivo e o pacote de cronometragem, com o comportamento que esses pontos já têm quando não há config.
- [ ] **Step 5: Verificar:**
  - os testes dos dois pacotes passam;
  - `pnpm typecheck` passa;
  - sem regressão em `test/grid.test.ts`, `test/live-heat.test.ts` e `test/timekeeping-heats.test.ts`, rodados um por vez.
- [ ] **Step 6: Commit:** `feat(regras): modalidade enduro com soma das especiais`.

### Task 2: Banco, contratos e regras da categoria Enduro

**Files:**
- Modify: `packages/db/prisma/schema.prisma`
- Create: `packages/db/prisma/migrations/<timestamp>_enduro_tempo_manual/migration.sql`
- Modify: `packages/shared/src/official.ts`, `packages/shared/src/registrations.ts`
- Create: `packages/shared/src/enduro.ts`; Modify: `packages/shared/src/index.ts`
- Modify: `apps/api/src/events/rules.service.ts`, `apps/api/src/auth/auth.service.ts` e os pontos que o typecheck acusar por `email`/`passwordHash` opcionais
- Test: `apps/api/test/rules.test.ts`, `apps/api/test/auth.test.ts`, `apps/api/test/timing-db.test.ts`, este para o trigger

**Interfaces:**
- Produces (Prisma):
  - `User.email String? @unique`, `User.passwordHash String?`;
  - `enum RegistrationSource { PUBLIC MANUAL }` e `Registration.source RegistrationSource @default(PUBLIC)`;
  - `enum ConsentMethod { ONLINE PAPER }`, `Consent.method ConsentMethod @default(ONLINE)`, `Consent.recordedById String? @db.Uuid` (FK User, SetNull);
  - `model EnduroStageTime` (`@@map("enduro_stage_times")`) com os campos:
    - `id uuid(7)`;
    - `eventCategoryId` (FK EventCategory, Restrict);
    - `day VarChar(10)`;
    - `registrationId` (FK Registration, Restrict);
    - `specialKey VarChar(20)`;
    - `timeMs Int?`;
    - `reason String?`;
    - `createdById` (FK User, Restrict);
    - `createdAt Timestamptz(3)`;
    - `@@index([eventCategoryId, day, registrationId, specialKey, createdAt])`;
  - trigger que recusa UPDATE/DELETE, no mesmo padrão do trigger de `timing_events` (veja a migração que o criou).
- Produces (shared, `enduro.ts`):
  - `EnduroGridDto { eventCategoryId; categoryName; day; days: string[]; specials: {key,name}[]; state: CategoryDayState; frozen: boolean; rows: EnduroGridRowDto[]; officialResultId: string | null }`;
  - `EnduroGridRowDto { registrationId; raceNumber; fullName; team: string|null; bike; times: Record<string, number>; result: { position: number|null; totalMs: number|null; gapMs: number|null; status: 'FINISHED'|'INCOMPLETE'; points: number } }`;
  - `saveEnduroTimesSchema` (Zod): `{ times: { registrationId: uuid; specialKey: string; timeMs: int 1000..86400000 | null; reason?: string(5..500) }[] (1..500) }`.
- Produces (shared, `official.ts`):
  - `EnduroOfficialSnapshot { schemaVersion: 1; kind: 'ENDURO'; event; category; day; specials: {key,name}[]; enduroRows: EnduroOfficialRow[]; dayStandings: OfficialDayRow[]; corrections: EnduroTimeCorrection[] }`;
  - `EnduroOfficialRow { position; registrationId; raceNumber; fullName; team; bike; specials: (number|null)[]; totalMs; gapMs; status: 'FINISHED'|'INCOMPLETE'; points }`;
  - `EnduroTimeCorrection { raceNumber; fullName; specialName; beforeMs: number|null; afterMs: number|null; reason; at: number }`;
  - `AnyOfficialSnapshot = OfficialSnapshot | EnduroOfficialSnapshot` e `isEnduroSnapshot(s): s is EnduroOfficialSnapshot`.
- Produces (shared, `registrations.ts`):
  - `createManualRegistrationSchema`:
    - `{ pilot: { existingPilotId: uuid } | { name: 2..120; email?: email lowercased }, eventCategoryId: uuid, raceNumber, bike, team?, paperConsent: literal(true) }`;
    - a mensagem de `paperConsent` é "Confirme que o termo e a política de privacidade foram assinados em papel.";
    - `raceNumber`, `bike` e `team` seguem as mesmas regras da inscrição pública;
  - `PilotSearchItemDto { id; name; emailMasked: string|null; lastRaceNumber: string|null }`;
  - `StaffRegistrationDto` ganha `source: 'PUBLIC'|'MANUAL'`.
- Produces (rules.service): `TEMPLATES` ganha `ENDURO: ENDURO_TEMPLATE`. `isFrozen` passa a considerar enduro: há algum `enduroStageTime` com aquele `eventCategoryId`.

- [ ] **Step 1: Testes:**
  - `rules.test.ts`:
    - salvar config ENDURO numa categoria Enduro é aceito;
    - config MOTOCROSS numa categoria Enduro dá 422 `modality`;
    - depois de inserir um `enduroStageTime`, `frozen` é `true` e salvar sem motivo dá 422;
  - `auth.test.ts`: um usuário com `passwordHash` nulo, logando com qualquer senha, recebe a mesma resposta 401 de senha errada;
  - `timing-db.test.ts`: UPDATE e DELETE em `enduro_stage_times` falham.
- [ ] **Step 2: Rodar e ver falhar,** um arquivo por vez.
- [ ] **Step 3: Implementar.**
  - Gere a migração com `pnpm --filter @mxpro/db exec prisma migrate dev --name enduro_tempo_manual --create-only` e acrescente o SQL do trigger à mão.
  - O DTO de staff/registrations que expõe `email` passa a tratar `null`.
- [ ] **Step 4: Verificar:**
  - os 3 arquivos de teste passam;
  - `pnpm --filter @mxpro/shared test` passa;
  - `pnpm typecheck` passa;
  - `pnpm exec ng test --watch=false --include src/app/features/organizer/events`, em `apps/web`, passa (fixtures de DTO).
- [ ] **Step 5: Commit:** `feat(enduro): tabela de tempos, inscrição manual no banco e regras de enduro`.

### Task 3: API — inscrição manual e busca de pilotos

**Files:**
- Create: `apps/api/src/registrations/manual-registration.service.ts`
- Modify: `apps/api/src/routes/registrations.ts`, `apps/api/src/registrations/staff-registrations.service.ts`, `apps/api/src/registrations/registrations.service.ts` (mensagem de colisão na inscrição pública)
- Test: `apps/api/test/manual-registration.test.ts`

**Interfaces:**
- Consumes: `lockCategory`, `checkAvailability`/`mapUniqueError`/`numberTaken` de `registrations.service.ts` (exporte o que faltar) e `createManualRegistrationSchema`.
- Produces:
  - `POST /events/:id/registrations/manual` (ORGANIZER, SECRETARY) → 201 `StaffRegistrationDto`;
  - `GET /pilots?search=` (ORGANIZER, SECRETARY) → `{ pilots: PilotSearchItemDto[] }`;
  - `createManualRegistration(db, eventId, body, userId, now)`;
  - `searchPilots(db, search)`.

- [ ] **Step 1: Testes** (`manual-registration.test.ts`):
  - **Piloto novo, com e sem e-mail:**
    - 201 com `status 'CONFIRMED'`, `source 'MANUAL'`, `confirmedAt` preenchido e nenhum `Payment`;
    - o `User` criado tem `role PILOT` e `passwordHash null`;
    - há 2 `Consent` com `method PAPER` (termo + privacidade) e `recordedById` = quem cadastrou;
    - há 1 `AuditLog` com `action 'registration.manual_create'`.
  - **Piloto existente** (`existingPilotId`): reusa o mesmo `pilotId` e grava só o termo.
  - **E-mail que já existe ao criar novo:** 409 `PILOT_EMAIL_EXISTS` com `details.pilotId` do dono.
  - **Número em uso:** 422 no campo `raceNumber`, com a mesma mensagem da inscrição pública.
  - **Categoria lotada:** mesma resposta da inscrição pública.
  - **Evento cancelado:** recusado, com a mesma regra de evento editável usada pela equipe.
  - **Permissões:** PILOT recebe 403 nas duas rotas; TIMEKEEPER recebe 403.
  - **Busca:** `search` com menos de 2 caracteres dá 422; encontra por parte do nome sem acento e sem diferenciar maiúsculas; no máximo 20; só usuários PILOT; e-mail mascarado.
  - **Inscrição pública** com o e-mail de um piloto sem senha: 422 em `account.email` com "Este e-mail já foi cadastrado pela organização. Procure a secretaria.".
  - **Inscrição pública** de um piloto que já tem conta continua igual (regressão).
  - **Lista da equipe** (`GET /events/:id/registrations`) traz `source`.
- [ ] **Step 2: Rodar e ver falhar:** `pnpm --filter @mxpro/api exec vitest run test/manual-registration.test.ts`.
- [ ] **Step 3: Implementar.**
  - A criação inteira roda numa transação com `lockCategory`: cria o usuário, valida disponibilidade, cria a inscrição, os consents e a auditoria.
  - A busca usa `unaccent` se a extensão existir. Se não existir, use `mode: 'insensitive'` e registre a limitação de acento no relatório. Não crie extensão.
- [ ] **Step 4: Verificar:**
  - o arquivo novo passa;
  - `test/registrations.test.ts` e `test/staff-registrations.test.ts` passam, um por vez;
  - `pnpm typecheck` passa.
- [ ] **Step 5: Commit:** `feat(inscricoes): inscrição manual pela equipe, sem Pix`.

### Task 4: API — grade e gravação dos tempos do enduro

**Files:**
- Create: `apps/api/src/enduro/enduro-times.service.ts`, `apps/api/src/routes/enduro.ts` (registrar em `app.ts`)
- Modify: `apps/api/src/results/category-day.service.ts`, para que `listCategoryDays` inclua o enduro
- Test: `apps/api/test/enduro-times.test.ts`

**Interfaces:**
- Consumes: `computeEnduroDay`, `raceConfigSchema`, `EnduroGridDto`, `saveEnduroTimesSchema`, `loadRevisions`/`isCategoryDayOfficial`.
- Produces:
  - `enduroGrid(db, eventId, eventCategoryId, day): Promise<EnduroGridDto>`;
  - `saveEnduroTimes(db, eventId, eventCategoryId, day, body, userId): Promise<EnduroGridDto>`;
  - `currentEnduroTimes(db, eventCategoryId, day): Promise<Map<registrationId, Record<specialKey, number>>>`, o último registro por chave, ignorando os nulos;
  - `enduroDays(event): string[]`, com cada dia `YYYY-MM-DD` de `startDate..endDate`;
  - rotas `GET /events/:id/enduro/:eventCategoryId/:day` e `POST /events/:id/enduro/:eventCategoryId/:day/times` (ORGANIZER, SECRETARY);
  - em `listCategoryDays`: para cada categoria Enduro com config salva, um item por dia de `enduroDays` que tenha ao menos um tempo, ou o primeiro dia se não houver nenhum. O estado é `READY` com algum tempo vigente, `OFFICIAL` com oficial vigente e `PENDING` sem tempo.

- [ ] **Step 1: Testes** (`enduro-times.test.ts`):
  - **Grade sem tempos:**
    - lista as inscrições `CONFIRMED` da categoria ordenadas por nº;
    - as especiais da config vigente;
    - `state 'PENDING'`;
    - `days` com os dias do evento.
  - **Gravar lote novo:** 200, os tempos aparecem, `result` vem calculado (posição/total/gap) e o estado vira `READY`.
  - **Regravar o mesmo valor:** não cria registro (só grava o que mudou).
  - **Trocar um valor sem `reason`:** 422 em `times.0.reason`. Com `reason`:
    - cria registro novo;
    - grava `AuditLog` `time.correct` com `before`/`after`;
    - os dois registros continuam no banco.
  - **Apagar** (`timeMs: null`) com motivo: o tempo some da grade e o piloto vira `INCOMPLETE`.
  - **Validações:**
    - inscrição de outra categoria ou não confirmada: 422;
    - `specialKey` fora da config: 422;
    - `timeMs` 999 ou 86 400 001: 422;
    - dia fora de `startDate..endDate`: 404 `ENDURO_DAY_NOT_FOUND`;
    - categoria que não é Enduro: 409 `NOT_ENDURO`;
    - Enduro sem config salva: 409 `RULES_NOT_SET`.
  - **Especial removida e reordenada** (Review Focus 3): salve tempos em ES1..ES3, salve uma nova config com ES3, ES1 e sem ES2 (com motivo). A grade mostra 2 colunas na ordem nova com os tempos certos, e o total ignora ES2.
  - **Concorrência** (Review Focus 4): dois POST sequenciais na mesma célula com valores diferentes. O segundo sem `reason` dá 422; com `reason`, vence.
  - **Dia oficializado:** depois de oficializar (Task 5) — aqui, insira um `official_result` vigente direto no banco — o POST dá 409 `RESULT_OFFICIAL`.
  - **Permissões:** PILOT e TIMEKEEPER recebem 403.
  - **`GET /events/:id/results`:** inclui o item enduro do dia com o estado certo.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.** A gravação inteira fica numa transação:
  - lê os valores vigentes das células enviadas;
  - descarta as que não mudaram;
  - exige `reason` onde já havia valor;
  - insere;
  - audita.
- [ ] **Step 4: Verificar:**
  - o arquivo novo passa;
  - `test/results-official.test.ts` passa (regressão do `listCategoryDays`);
  - `pnpm typecheck` passa.
- [ ] **Step 5: Commit:** `feat(enduro): grade de tempos digitados por especial`.

### Task 5: API — oficializar o enduro, PDF, planilha e leitores do snapshot

**Files:**
- Modify: `apps/api/src/results/official.service.ts` (ramo enduro em `buildSnapshot`/`officialize`/`reopen`)
- Modify: `apps/api/src/results/official-pdf.ts`, `apps/api/src/results/official-xlsx.ts`, `apps/api/src/results/official-files.ts`
- Modify: `apps/api/src/live/live-day.service.ts`, `apps/api/src/routes/live.ts`
- Modify: `apps/api/src/championship/pilot.service.ts`, `apps/api/src/championship/standings.service.ts`
- Test: `apps/api/test/enduro-official.test.ts`

**Interfaces:**
- Consumes: `currentEnduroTimes`, `computeEnduroDay`, `AnyOfficialSnapshot`, `isEnduroSnapshot`.
- Produces:
  - `buildEnduroSnapshot(db, eventId, eventCategoryId, day): Promise<EnduroOfficialSnapshot>`;
  - `officialize` decide pelo `modality` da categoria. No enduro, a revisão é feita do mesmo jeito: `revision` + 1, `eventCount` = nº de registros de tempo do (categoria, dia), `lastEventReceivedAt` = `createdAt` do último. Isso mantém a detecção de "mudou depois de oficializar";
  - `buildEnduroPdfDoc(snapshot, revision, branding)` e `buildEnduroXlsx(snapshot, revision)`, com as colunas `Pos | Nº | Piloto | Equipe | ES… | Total | Dif. | Pts`. "Não completou" aparece no lugar da posição; as correções vão numa seção "Correções de tempo".

- [ ] **Step 1: Testes** (`enduro-official.test.ts`):
  - **Oficializar:** com tempos digitados, `POST .../results/:eventCategoryId/:day/officialize` dá 201, e o snapshot tem `kind 'ENDURO'`, `enduroRows` igual ao `computeEnduroDay` e `dayStandings[i].heats` com 1 entrada (`heatId 'enduro-day'`) e posição/pontos do dia.
  - **Arquivos:**
    - o PDF (`.pdf`) responde `application/pdf`;
    - a planilha tem os cabeçalhos ES1…, Total e Dif., e os valores batem com o snapshot.
  - **Ranking do campeonato:** com duas etapas de enduro oficializadas, `GET /championships/:id/standings` soma os pontos. Vitória e pódio contam a posição do dia, e o desempate por contagem funciona.
  - **Reabrir** (Review Focus 5): reabrir, corrigir um tempo e oficializar de novo. O ranking reflete o novo tempo, `revision` = 2, e a revisão 1 continua listada.
  - **Histórico do piloto:** o item de enduro tem posição, pontos, `heats` vazio e `officialPdfUrl`.
  - **Página pública:** a rota pública de PDF serve o PDF do enduro. O dia ao vivo (`/public/live/...`) da categoria enduro não quebra e indica que só há resultado oficial.
  - **Regressão:** um snapshot motocross antigo sem `kind` continua gerando o PDF e o ranking.
- [ ] **Step 2: Rodar e ver falhar.**
- [ ] **Step 3: Implementar.**
  - Todo leitor de snapshot usa `isEnduroSnapshot` antes de acessar `heats` ou `enduroRows`.
  - O ranking só lê `dayStandings`, então não muda. Ajuste só o tipo dele para `AnyOfficialSnapshot`.
- [ ] **Step 4: Verificar,** um arquivo por vez:
  - `enduro-official.test.ts`;
  - `results-official.test.ts`;
  - `results-files.test.ts`;
  - `championship-standings.test.ts`;
  - `pilot-area.test.ts`;
  - `live-routes.test.ts`;
  - por último, `pnpm typecheck`.
- [ ] **Step 5: Commit:** `feat(enduro): resultado oficial, PDF e planilha do enduro`.

### Task 6: Web — regras de Enduro e inscrição manual

**Files:**
- Modify: `apps/web/src/app/features/organizer/events/category-rules/*`, com o formulário Enduro:
  - lista de especiais com nome editável, adicionar, remover e reordenar (subir/descer);
  - pontos e desempate;
  - nova especial ganha `key` via `newSpecialKey()` e nome `ES<n>`.
- Create: `apps/web/src/app/features/organizer/registrations/manual-registration-dialog/*`
- Modify: `apps/web/src/app/features/organizer/registrations/registrations-page.*`, `staff-registrations-api.ts`

**Interfaces:**
- Consumes: `EnduroConfigV1`, `ENDURO_TEMPLATE`, `ENDURO_TIEBREAK_LABELS`, `newSpecialKey`, `PilotSearchItemDto`, `createManualRegistrationSchema` (tipos), `POST /api/events/:id/registrations/manual`, `GET /api/pilots?search=`.

- [ ] **Step 1: Specs.**
  - **Regras:**
    - categoria Enduro mostra o formulário de especiais e esconde baterias, volta mínima e largada;
    - remover a ES2 e salvar envia a config sem ela, mantendo as `key`s das outras;
    - nome repetido mostra o erro do campo;
    - categoria congelada pede motivo, no mesmo fluxo do motocross.
  - **Inscrição manual:**
    - o botão "Nova inscrição" abre o diálogo, que começa pela busca de piloto (debounce de 300 ms; só busca com 2+ caracteres);
    - escolher um resultado preenche o piloto; "Cadastrar piloto novo" abre nome e e-mail;
    - a caixa "Termo de responsabilidade e política de privacidade assinados em papel" é obrigatória;
    - 409 `PILOT_EMAIL_EXISTS` mostra "Já existe um piloto com este e-mail." com o botão "Usar este piloto";
    - sucesso fecha o diálogo, mostra o toast "Inscrição confirmada." e recarrega a lista.
  - **Lista:** a coluna Pagamento mostra "Manual" (tom neutro) para `source 'MANUAL'`, e o rodapé conta como pago.
- [ ] **Step 2: Rodar e ver falhar:** `pnpm exec ng test --watch=false --include src/app/features/organizer/registrations` e depois `.../organizer/events`.
- [ ] **Step 3: Implementar,** com `httpResource`/signals como as telas vizinhas e o diálogo no padrão de `results/reason-dialog`.
- [ ] **Step 4: Verificar:**
  - as duas pastas passam;
  - `pnpm typecheck` passa;
  - eslint nas pastas tocadas;
  - `pnpm exec ng build` sem avisos novos.
- [ ] **Step 5: Commit:** `feat(painel): regras de enduro e inscrição manual`.

### Task 7: Web — grade de tempos do enduro e página pública

**Files:**
- Create: `apps/web/src/app/features/organizer/results/enduro-times/*`, com rota `resultados/:eventId/enduro/:eventCategoryId/:day`, lazy, no `organizer.routes.ts`
- Modify:
  - `results-list.*`: o item de enduro leva à grade;
  - `results-api.ts`;
  - a área de resultado oficial: os botões oficializar e reabrir reaproveitam os diálogos existentes;
  - `apps/web/src/app/features/live/*`: a categoria enduro mostra só "Resultado oficial (PDF)".

**Interfaces:**
- Consumes: `EnduroGridDto`, `parseTimeInput`, `formatTimeMs`, as rotas da Task 4 e as de oficializar e reabrir que já existem.

- [ ] **Step 1: Specs:**
  - **A grade mostra:** uma linha por piloto, uma coluna por especial, e Total, Dif., Pos. e Pts vindos da API. "Não completou" aparece quando incompleto.
  - **Digitar:**
    - `4:12,3` e sair da célula envia `timeMs 252300`;
    - Enter e Tab vão para a próxima célula (direita, depois a próxima linha);
    - valor inválido marca a célula com a mensagem do parser e não envia.
  - **Salvamento em lote:** as edições de 800 ms são agrupadas num POST; cada célula mostra salvando, salvo ou erro.
  - **Correção:** alterar uma célula que já tinha valor salvo abre o diálogo de motivo; cancelar devolve o valor antigo. Apagar o conteúdo também pede motivo.
  - **Dia oficial:** a grade fica só leitura, com o aviso "Reabra o resultado para corrigir." e o botão Reabrir (só ORGANIZER).
  - **Seletor de dia:** só aparece quando `days.length > 1`.
  - **Público:** a categoria enduro oficializada mostra o link do PDF; sem oficial, mostra "Resultado ainda não oficializado".
- [ ] **Step 2: Rodar e ver falhar:** `pnpm exec ng test --watch=false --include src/app/features/organizer/results` e `.../features/live`.
- [ ] **Step 3: Implementar.** A classificação vem da API; o front não recalcula.
- [ ] **Step 4: Verificar:**
  - as pastas passam;
  - `pnpm typecheck` passa;
  - eslint nas pastas tocadas;
  - `pnpm exec ng build` sem avisos novos. O bundle `live` não pode importar Zod (use `import type`).
- [ ] **Step 5: Commit:** `feat(resultados): grade de tempos do enduro`.

### Task 8: ADR 0010, README e teste manual ponta a ponta

**Files:**
- Create: `docs/decisions/0010-enduro-tempo-manual.md`
- Modify: `README.md`

- [ ] **Step 1: Escrever a ADR 0010.** Ela registra:
  - o contexto (cronômetro externo);
  - as abordagens;
  - as decisões da §6;
  - as chamadas do controlador registradas durante a execução;
  - as pendências com o contratante (§8).
- [ ] **Step 2: Atualizar o README:** rotas novas e "Enduro (tempo digitado) disponível".
- [ ] **Step 3: Verificação completa, estritamente sequencial:**
  - `pnpm typecheck`;
  - eslint nas pastas tocadas;
  - testes de rules-engine e shared;
  - API um arquivo por vez;
  - web uma pasta por vez;
  - `ng build`.
- [ ] **Step 4: Teste manual no Chrome,** em banco descartável `mxpro_manual` (criar, migrar, seed, apagar no fim; nunca tocar no `mxpro`). Passos:
  1. criar um evento com categoria Enduro (3 especiais) numa etapa de campeonato;
  2. cadastrar 3 pilotos à mão: um novo sem e-mail, um novo com e-mail e um existente;
  3. digitar os tempos, deixando um piloto incompleto;
  4. corrigir um tempo com motivo;
  5. oficializar;
  6. baixar o PDF e a planilha;
  7. abrir o ranking do campeonato;
  8. reabrir, corrigir e oficializar de novo;
  9. conferir que a página pública mostra só o PDF.
- [ ] **Step 5: Commit:** `docs: ADR 0010 e roteiro do enduro com tempo digitado`.
