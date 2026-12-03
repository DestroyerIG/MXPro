# Campeonato e área do piloto (Fase 7) — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O ranking de cada campeonato soma, por categoria do catálogo, os pontos de cada bateria das etapas oficializadas, com descarte e desempate configuráveis. O organizador vê e exporta o ranking (PDF e planilha), e o piloto ganha uma área privada com resumo, campeonatos, histórico e próxima etapa.

**Architecture:**
- **Motor:** função pura `computeChampionshipStandings(rules, stages)` em `packages/rules-engine`.
- **API, novo módulo `apps/api/src/championship/`:**
  - junta os snapshots oficiais **vigentes** (`official_results` sem `reopenedAt`, maior `revision`) das etapas;
  - traduz `registrationId → pilotId` e chama o motor;
  - nenhuma tabela nova de pontos; o cálculo é feito a cada consulta.
- **Reaproveitamento da 6b:** o PDF (`pdfmake`) e a planilha (`exceljs`) reaproveitam `fetchLogo`, `renderPdf` e o padrão de `official-*.ts`.
- **Web:**
  - `/painel/campeonato` substitui o `ComingSoon`;
  - a nova área `/piloto` (lazy, só PILOT) tem as abas Resumo, Campeonatos, Histórico e Minhas inscrições.

**Tech Stack:** Fastify + Zod, Prisma 7 + PostgreSQL, `pdfmake`, `exceljs`, Angular 22 (zoneless, Signals, OnPush) e Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-campeonato-design.md`. Leia a spec junto com este plano. As referências "§" abaixo são dela.

## Global Constraints

- **Idioma e commits:**
  - textos de UI, mensagens de erro e commits em pt-BR; identificadores em inglês;
  - Conventional Commits, **sem** linha `Co-Authored-By` e sem citar o assistente;
  - nunca versionar `CLAUDE.md`, `.claude/`, `.agents/`, `skills-lock.json`, `.superpowers/`, o PDF do escopo nem `packages/db/criar-usuario.local.ts`. Arquivos entram no stage **um a um**, pelo caminho.
- **Fonte única:** o ranking só usa resultados oficiais **vigentes**, ou seja, a maior `revision` de cada (`eventCategoryId`, `day`) com `reopenedAt = null`.
  - **Eventos que contam:** `championshipId` = o campeonato, `stageNumber` não nulo e `status` diferente de `DRAFT` e `CANCELED`.
  - **Pontos:** vêm de `snapshot.dayStandings[].totalPoints`, e as posições de bateria de `dayStandings[].heats[].position`. Nenhum código recalcula pontos.
- **Cálculo único:** tela do painel, área do piloto, PDF e planilha usam o mesmo `computeChampionshipStandings` através do mesmo service da API. Exportar tem que bater número a número com a tela.
- **Motor puro:** `computeChampionshipStandings` não tem I/O nem relógio. É determinístico, e a ordem da entrada não muda a saída.
- **Regras (§5):**
  - `discardCount` é inteiro de **0 a 20** (padrão **0**);
  - `tiebreak ∈ { 'COUNTBACK', 'LAST_STAGE' }` (padrão `'COUNTBACK'`);
  - descartam-se as **min(discardCount, etapas realizadas − 1)** etapas de menor pontuação;
  - etapa realizada sem participação vale **0**;
  - empate entre candidatas ao descarte: sai a de **menor `stageNumber`**;
  - empate persistente **divide a posição**.
- **Permissão:**
  - `GET /championships/:id`, `GET /championships/:id/standings[.pdf|.xlsx]`: `requireRole('ORGANIZER', 'SECRETARY')`;
  - `PATCH /championships/:id`: só `ORGANIZER`;
  - `/me/pilot/*` e `/me/championships/*`: `requireRole('PILOT')`, sempre o usuário da sessão.
  - No front, `/painel/campeonato` usa `requireRoles('ORGANIZER', 'SECRETARY')` e `/piloto` usa `requireRoles('PILOT')`.
- **LGPD:**
  - nunca CPF, telefone, e-mail ou nascimento em nenhuma resposta desta fase;
  - ranking visto pelo piloto, PDF e planilha: nome via `publicDisplayName(nome, Settings.publicNameDisplay)`;
  - painel do organizador: nome completo;
  - a resposta do piloto **não** traz `pilotId` dos outros; traz `isMe`.
- **Erros novos (`AppError`, pt-BR):**

  | Código | Status | Mensagem |
  |---|---|---|
  | `STANDINGS_CATEGORY_NOT_FOUND` | 404 | "Categoria não encontrada neste campeonato." |
  | `NOT_IN_CHAMPIONSHIP` | 404 | "Você não disputa esta categoria neste campeonato." |

- **Auditoria:** cada mudança de regras grava `AuditLog` com:
  - `entityType: 'championship'` e `action: 'rules.change'`;
  - `before`/`after` = `{ discardCount, tiebreak }`;
  - `userId` da sessão.
- **Arquivos:**
  - nome `campeonato-<slug do nome>-<temporada>-etapa-<N>.<pdf|xlsx>`, ou `...-sem-etapas.<ext>` sem etapa realizada;
  - o `content-disposition` já está em `exposedHeaders` do CORS;
  - cabeçalho do arquivo: "Atualizado após a Etapa N — gerado em DD/MM/AAAA HH:MM", com horário em `America/Sao_Paulo`.
- **Front:**
  - standalone, OnPush, Signals, `inject()`, `@if`/`@for`, rotas lazy e componentes de `shared/ui`;
  - visual conforme o PDF de escopo ("Perfil do piloto" e estilo do painel);
  - modo aprendizado (CLAUDE.md §11): conceito novo ganha um comentário de 2–3 linhas.
- **Máquina com pouca memória:**
  - nunca `pnpm lint` nem `pnpm test` na raiz, e nunca suítes em paralelo;
  - API: um arquivo por vez (`pnpm --filter @mxpro/api exec vitest run test/<arquivo>.test.ts`);
  - Web: uma pasta por vez (`pnpm exec ng test --watch=false --include <pasta>` dentro de `apps/web`);
  - Postgres: `pnpm db:up` se o container `mxpro-postgres` estiver parado.

## Review Focus

1. **Etapa reaberta depois de oficializada:** os pontos somem do ranking na consulta seguinte e voltam ao oficializar de novo. Teste na Task 3.
2. **Mesmo piloto com nº de largada diferente** em etapas diferentes: uma linha só, com os pontos somados, mostrando o nº mais recente. Teste na Task 3.
3. **Evento cancelado, rascunho ou avulso** (sem `stageNumber`) com resultado oficial: não entra no ranking nem na contagem "após a Etapa N". Teste na Task 3.
4. **Piloto pedindo o ranking** de uma categoria ou campeonato que não disputa: 404 `NOT_IN_CHAMPIONSHIP`. **Histórico:** só as inscrições dele. Testes na Task 5.
5. **Próxima etapa no próprio dia do evento**, no fuso do evento: conta como próxima. Evento de ontem não conta. Teste na Task 5.

---

### Task 1: Motor — `computeChampionshipStandings`

**Files:**
- Create: `packages/rules-engine/src/championship.ts`, `packages/rules-engine/src/championship.test.ts`
- Modify: `packages/rules-engine/src/index.ts` (export)

**Interfaces:**
- Produces:
  ```ts
  export const CHAMPIONSHIP_TIEBREAKS = ['COUNTBACK', 'LAST_STAGE'] as const;
  export type ChampionshipTiebreak = (typeof CHAMPIONSHIP_TIEBREAKS)[number];
  export const CHAMPIONSHIP_TIEBREAK_LABELS: Record<ChampionshipTiebreak, string>;
  //   COUNTBACK: 'Mais vitórias de bateria, depois mais 2º lugares, 3º…; por fim, a última etapa'
  //   LAST_STAGE: 'Melhor resultado na última etapa'
  export interface ChampionshipRules { discardCount: number; tiebreak: ChampionshipTiebreak }
  export interface StagePilotInput { pilotId: string; points: number; heatPositions: (number | null)[] }
  export interface StageInput { stageNumber: number; pilots: StagePilotInput[] }
  export interface ChampionshipStageCell { stageNumber: number; points: number; discarded: boolean }
  export interface ChampionshipRow {
    position: number; pilotId: string; total: number;
    stages: ChampionshipStageCell[]; // uma por etapa da entrada, em ordem crescente de stageNumber
    wins: number; podiums: number;   // contados em TODAS as baterias, inclusive etapas descartadas
  }
  export function computeChampionshipStandings(rules: ChampionshipRules, stages: StageInput[]): ChampionshipRow[];
  ```
  - **Etapas da entrada:** a entrada traz só etapas **realizadas**.
  - **Linhas da saída:** ordenadas por `position`. Empatadas por completo ficam com a mesma `position` e são ordenadas por `pilotId`, para ser determinístico. A API reordena entre empatadas, sem mudar a posição.

- [ ] **Step 1: Escrever os testes que falham** em `championship.test.ts`, um `it` por caso, com nomes em pt-BR:
  - **soma das etapas:** A com 47 e 50, B com 44 e 47 → A 97 (1º), B 91 (2º).
  - **etapa faltada vale 0 e é descartada:** com `discardCount: 1`, etapas 1–3, A ausente na 2 → `stages[1]` = `{ points: 0, discarded: true }`.
  - **descarte limitado:** `discardCount: 5` com 2 etapas realizadas → descarta só 1.
  - **empate entre candidatas ao descarte:** 20 e 20 → descarta a de menor `stageNumber`.
  - **desempate por vitórias:** totais iguais; A com 2 primeiros lugares e B com 1 → A em 1º.
  - **desempate por 2º lugares:** vitórias iguais, A com mais 2º → A em 1º.
  - **desempate pela última etapa:** contagem igual, A com mais pontos na maior `stageNumber` → A em 1º.
  - **`LAST_STAGE` ignora vitórias:** B com mais vitórias e A melhor na última etapa → A em 1º.
  - **empate persistente divide a posição:** duas linhas com `position` 1 e a próxima com 3.
  - **só DSQ ainda aparece:** piloto com `points: 0` e `heatPositions` `[null]` aparece com total 0.
  - **sem etapas:** `[]` → `[]`.
  - **determinismo:** embaralhar `stages` e `pilots` dá a mesma saída (`toEqual`).
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm --filter @mxpro/rules-engine exec vitest run src/championship.test.ts`
  Esperado: FAIL, módulo não existe.
- [ ] **Step 3: Implementar.**
  - **Ordenação:**
    1. total (decrescente);
    2. depois, para `COUNTBACK`, o vetor de contagem `[nº de 1º, nº de 2º, …]` comparado posição a posição;
    3. por fim, os pontos por etapa da maior para a menor `stageNumber`.
  - **`LAST_STAGE`:** pula o item 2.
  - **Vitórias e pódios:** `wins` = posições iguais a 1 e `podiums` = posições de 1 a 3, ambos contados em `heatPositions`.
- [ ] **Step 4: Rodar e ver passar** (mesmo comando).
- [ ] **Step 5: Commit.**
  `feat(regras): ranking de campeonato com descarte e desempate`

---

### Task 2: Banco, contratos e regras do campeonato

**Files:**
- Modify: `packages/db/prisma/schema.prisma` (enum `ChampionshipTiebreak { COUNTBACK LAST_STAGE }`; em `Championship`: `discardCount Int @default(0) @map("discard_count")` e `tiebreak ChampionshipTiebreak @default(COUNTBACK)`)
- Create: migration via `pnpm db:migrate --name campeonato_regras`, `packages/shared/src/championship.ts`, `packages/shared/src/championship.test.ts`
- Modify:
  - `packages/shared/src/events-defaults.ts`: `ChampionshipDto` ganha `discardCount: number` e `tiebreak: ChampionshipTiebreak`;
  - `packages/shared/src/index.ts`;
  - `apps/api/src/events/championships.service.ts`;
  - `apps/api/src/routes/championships.ts`.
- Test: `apps/api/test/events.test.ts` (ou o arquivo que já cobre campeonatos; procure com `grep -l championships apps/api/test`)

**Interfaces:**
- Consumes: `CHAMPIONSHIP_TIEBREAKS` e `ChampionshipTiebreak` (Task 1). O `shared` já depende de `@mxpro/rules-engine`, então reexporte de lá em vez de duplicar.
- Produces (shared):
  ```ts
  export const championshipRulesSchema: z.ZodObject<{ discardCount: z.int().min(0).max(20); tiebreak: z.enum(CHAMPIONSHIP_TIEBREAKS) }>;
  export type ChampionshipRulesInput = z.input<typeof championshipRulesSchema>;
  export interface StandingsStageDto { stageNumber: number; eventId: string; eventName: string }
  export interface StandingsRowDto {
    position: number; pilotId?: string; isMe?: boolean;
    raceNumber: string; name: string; team: string | null;
    total: number; stages: { stageNumber: number; points: number; discarded: boolean }[];
    wins: number; podiums: number;
  }
  export interface CategoryStandingsDto { categoryId: string; categoryName: string; stages: StandingsStageDto[]; rows: StandingsRowDto[] }
  export interface ChampionshipStandingsDto {
    championship: ChampionshipDto; updatedAfterStage: number | null; computedAt: number;
    categories: CategoryStandingsDto[];
  }
  export interface NextStageDto {
    eventId: string; name: string; championshipName: string | null; stageNumber: number | null;
    startDate: string; venue: string; city: string; state: string;
    registrationOpen: boolean; registrationId: string | null;
  }
  export interface PilotSummaryDto {
    stagesRaced: number; heatWins: number; podiums: number; bestDayPosition: number | null;
    championships: { championshipId: string; championshipName: string; season: number; categoryId: string; categoryName: string; position: number; total: number }[];
    nextStage: NextStageDto | null;
  }
  export interface PilotHistoryItemDto {
    eventId: string; eventName: string; championshipName: string | null; stageNumber: number | null;
    categoryId: string; categoryName: string; day: string;
    position: number | null; totalPoints: number;
    heats: { name: string; status: LiveRowStatus; position: number | null; points: number }[];
    officialPdfUrl: string; // `/api/public/live/events/${eventId}/official/${categoryId}/${day}.pdf`
  }
  ```
  - **`CategoryStandingsDto.stages`:** lista só as etapas **realizadas** daquela categoria, em ordem crescente.
  - **`StandingsRowDto.pilotId`:** só nas respostas do painel.
  - **`StandingsRowDto.isMe`:** só na resposta do piloto.
- Produces (API):
  - `getChampionship(db, id): Promise<ChampionshipDto>`;
  - `updateChampionship` passa a aceitar `{ name?, season?, discardCount?, tiebreak? }` e grava o `AuditLog` (§Global) quando as regras mudam, na mesma transação;
  - rota `GET /championships/:id` (equipe).

- [ ] **Step 1: Testes que falham.**
  - **shared:** o schema aceita `{ discardCount: 0, tiebreak: 'COUNTBACK' }` e recusa `21`, `-1`, `1.5` e `'X'`, com mensagens em pt-BR.
  - **API:**
    - `GET /championships/:id` devolve `discardCount: 0` e `tiebreak: 'COUNTBACK'`; id inexistente → 404 `CHAMPIONSHIP_NOT_FOUND`;
    - `PATCH` com `{ discardCount: 1 }` como ORGANIZER → 200 e um `AuditLog` com `before.discardCount: 0` e `after.discardCount: 1`;
    - mesma ação como SECRETARY → 403;
    - `PATCH` só de `name` não grava auditoria de regras.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm --filter @mxpro/shared exec vitest run src/championship.test.ts` e o arquivo da API.
- [ ] **Step 3: Implementar.**
  Schema e migration (reversível: só adiciona colunas e enum), shared, service e rota.
  - `pnpm db:migrate` precisa aplicar do zero, e `pnpm db:seed` continua rodando.
- [ ] **Step 4: Rodar e ver passar. Rodar `pnpm typecheck`.**
- [ ] **Step 5: Commit.**
  `feat(campeonato): regras de descarte e desempate no campeonato`

---

### Task 3: API — ranking do campeonato (equipe)

**Files:**
- Create:
  - `apps/api/src/championship/standings.service.ts`;
  - `apps/api/src/routes/championship-standings.ts`, registrada em `app.ts` junto de `championshipRoutes`;
  - `apps/api/test/championship-standings.test.ts`.

**Interfaces:**
- Consumes: `computeChampionshipStandings` (Task 1); DTOs (Task 2); `OfficialSnapshot` de `@mxpro/shared`; `publicDisplayName`.
- Produces:
  ```ts
  export type NameMode = 'FULL' | 'PUBLIC';
  export async function championshipStandings(
    db: PrismaClient, championshipId: string,
    opts: { nameMode: NameMode; now: Date; categoryId?: string },
  ): Promise<ChampionshipStandingsDto>;
  ```
  - **Comportamento:**
    - carrega os oficiais vigentes das etapas que contam e agrupa por `categoryId` do catálogo;
    - por etapa, soma o `totalPoints` de cada `pilotId` em todos os dias e concatena as posições de bateria;
    - chama o motor.
  - **Dados de exibição por piloto:**
    - `raceNumber` e `team` da inscrição da **maior** `stageNumber` em que ele aparece;
    - `name` = `User.name`, passado por `publicDisplayName` quando `nameMode = 'PUBLIC'`.
  - **Ordem entre empatados:** reordena por `raceNumber` (numérico, depois texto) e depois por `name`.
  - **Categorias:** em ordem de nome.
  - **`updatedAfterStage`:** maior `stageNumber` realizada em qualquer categoria, ou `null`.
  - **`categoryId` inexistente no campeonato:** 404 `STANDINGS_CATEGORY_NOT_FOUND`.
- Rota `GET /championships/:id/standings` (equipe): `nameMode: 'FULL'`, inclui `pilotId`.

- [ ] **Step 1: Testes que falham** (integração com banco).
  - **Fixture:** crie os `official_results` direto com snapshots montados no teste. O snapshot é JSON, então não precisa correr baterias. Pode haver um helper local `seedOfficial(db, { event, eventCategory, day, revision, reopenedAt?, dayStandings })`.
  - **Casos:**
    - **duas etapas:** dois pilotos, os totais somam e as posições batem com o motor;
    - **evento de 2 dias:** os pontos dos dois dias somam na mesma etapa;
    - **reabertura (Review Focus 1):** revisão 1 reaberta e revisão 2 vigente → usa a 2; só a revisão 1 reaberta → a etapa não aparece;
    - **nº de largada diferente (Review Focus 2):** mesmo piloto com nº "27" na etapa 1 e "07" na etapa 2 → uma linha com `raceNumber: '07'`;
    - **eventos que não contam (Review Focus 3):** cancelado, `DRAFT` e evento sem `stageNumber`, todos com oficial, ficam de fora, e `updatedAfterStage` os ignora;
    - **duas categorias:** piloto em MX1 e Master → uma linha em cada categoria;
    - **resposta:** traz nome completo e `pilotId`, e não tem `email` em nenhum lugar (`JSON.stringify` sem `@`);
    - **permissão:** PILOT → 403; SECRETARY → 200.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm --filter @mxpro/api exec vitest run test/championship-standings.test.ts`
- [ ] **Step 3: Implementar** o service e a rota.
  - **Consulta:** uma consulta para os oficiais vigentes (filtrar `reopenedAt: null` e pegar a maior `revision` por chave) e uma consulta `registration.findMany({ where: { id: { in } } })` para os pilotos.
- [ ] **Step 4: Rodar e ver passar.**
- [ ] **Step 5: Commit.**
  `feat(campeonato): ranking por categoria a partir dos resultados oficiais`

---

### Task 4: API — PDF e planilha do ranking

**Files:**
- Create:
  - `apps/api/src/championship/standings-pdf.ts`;
  - `apps/api/src/championship/standings-xlsx.ts`;
  - `apps/api/test/championship-files.test.ts`.
- Modify: `apps/api/src/routes/championship-standings.ts`.

**Interfaces:**
- Consumes:
  - `championshipStandings(..., { nameMode: 'PUBLIC' })` (Task 3);
  - de `results/`: `fetchLogo`, `renderPdf`, `PdfBranding` e `PdfLogo`;
  - a leitura das configurações de marca que `official-files.ts` já usa.
- Produces:
  ```ts
  export function buildStandingsPdfDoc(dto: ChampionshipStandingsDto, branding: PdfBranding): TDocumentDefinitions;
  export async function buildStandingsXlsx(dto: ChampionshipStandingsDto): Promise<Buffer>;
  export function standingsFileName(dto: ChampionshipStandingsDto, ext: 'pdf' | 'xlsx'): string;
  ```
  - **Rotas (equipe):**
    - `GET /championships/:id/standings.pdf?categoryId=`: sem `categoryId`, todas as categorias, uma por página;
    - `GET /championships/:id/standings.xlsx`: uma aba por categoria, com nome da aba = nome da categoria truncado em 31 caracteres.
  - **Colunas:** POS, Nº, PILOTO, EQUIPE, ET1…ETn, TOTAL. A etapa descartada aparece como `(22)` no PDF. Na planilha, o número vai numa célula e uma coluna "Descartes" lista as etapas descartadas.
  - **Rodapé do PDF:** "( ) = etapa descartada".

- [ ] **Step 1: Testes que falham.**
  - **Cabeçalhos HTTP:**
    - PDF → 200, `content-type: application/pdf`, `content-disposition` com `campeonato-copa-verao-2026-etapa-2.pdf`;
    - planilha → 200 com o MIME de xlsx.
  - **A planilha bate com a tela:** ler o xlsx com `exceljs`. Os valores de TOTAL e das etapas são iguais aos de `GET /standings` para todos os pilotos.
  - **Nome público:** com `publicNameDisplay = 'INITIALS'`, a planilha mostra o nome em iniciais e a tela do painel continua com o nome completo.
  - **Sem etapa realizada:** PDF 200 com a linha "Nenhuma etapa oficializada ainda neste campeonato." e nome `...-sem-etapas.pdf`.
  - **Permissão:** PILOT → 403.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm --filter @mxpro/api exec vitest run test/championship-files.test.ts`
- [ ] **Step 3: Implementar.**
  - O cabeçalho do arquivo segue §Global.
  - O logo segue a regra da 6b: o PDF sai sem logo se `fetchLogo` falhar.
  - Sem cache de arquivo nesta fase, porque o cálculo é na hora.
- [ ] **Step 4: Rodar e ver passar.**
- [ ] **Step 5: Commit.**
  `feat(campeonato): ranking em PDF e planilha`

---

### Task 5: API — área do piloto

**Files:**
- Create:
  - `apps/api/src/championship/pilot.service.ts`;
  - `apps/api/src/routes/pilot.ts`, registrada em `app.ts`;
  - `apps/api/test/pilot-area.test.ts`.

**Interfaces:**
- Consumes: `championshipStandings` (Task 3) e os DTOs (Task 2).
- Produces:
  ```ts
  export async function pilotSummary(db: PrismaClient, pilotId: string, now: Date): Promise<PilotSummaryDto>;
  export async function pilotHistory(db: PrismaClient, pilotId: string): Promise<PilotHistoryItemDto[]>;
  export async function pilotChampionshipStandings(db: PrismaClient, pilotId: string, championshipId: string, categoryId: string): Promise<CategoryStandingsDto>;
  ```
- **Rotas (PILOT):**
  - `GET /me/pilot/summary`;
  - `GET /me/pilot/history`;
  - `GET /me/championships/:id/standings?categoryId=`. O `categoryId` é obrigatório e validado por Zod como uuid.
- **Regras:**
  - **Histórico:** itens de oficiais vigentes que têm uma linha com `registrationId` de uma inscrição do piloto. Ordem: dia decrescente, depois nome da categoria.
  - **Resumo:**
    - `stagesRaced` = eventos distintos no histórico;
    - `heatWins` e `podiums` contados nas baterias do histórico;
    - `bestDayPosition` = menor `position` não nula.
  - **`championships`:** uma entrada por (campeonato, categoria) em que o piloto aparece no ranking.
  - **Ranking do piloto:**
    - usa `nameMode: 'PUBLIC'`, sem `pilotId`, com `isMe` na linha dele;
    - 404 `NOT_IN_CHAMPIONSHIP` se ele não tiver linha nem inscrição **ativa** (não cancelada/expirada) numa categoria desse catálogo em etapa desse campeonato.
  - **`nextStage`:** regra da §7.3, com "hoje" calculado **no fuso de cada evento** (`Event.timeZone`) a partir de `now`.
    - `registrationOpen` usa a mesma regra da inscrição pública (janela + `closedEarly`);
    - `registrationId` traz a inscrição ativa do piloto naquele evento, se existir.

- [ ] **Step 1: Testes que falham.**
  - **Histórico:** piloto A vê só os itens dele, com `heats` na ordem das baterias e `officialPdfUrl` no formato acima.
  - **Resumo:** com 2 vitórias e 1 segundo lugar, `heatWins: 2`, `podiums: 3` e `bestDayPosition: 1`.
  - **Ranking do próprio piloto:** A pede o ranking da categoria dele e recebe `isMe: true` na linha dele, nenhum `pilotId` e nomes em iniciais quando `INITIALS`.
  - **Categoria alheia (Review Focus 4):** A pede o ranking de uma categoria sem inscrição nem linha dele → 404 `NOT_IN_CHAMPIONSHIP`.
  - **Inscrito sem pontos:** A inscrito (CONFIRMED) na etapa 3 ainda sem oficial pode ver o ranking. A linha dele não aparece, e `isMe` não aparece em ninguém.
  - **Próxima etapa (Review Focus 5):** com `now` = 2026-12-14T02:30Z e um evento em `America/Sao_Paulo` com `startDate` 2026-12-13 (que ainda é dia 13 em São Paulo), ele é a `nextStage`. Com `now` = 2026-12-14T04:00Z, já é dia 14 lá, e ele não é mais a próxima.
  - **Fallback e `null`:** sem campeonato, vem o próximo evento publicado com inscrições abertas. Sem nenhum, `nextStage: null`.
  - **Permissão:** ORGANIZER em `/me/pilot/summary` → 403. Nenhuma resposta contém `email`.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm --filter @mxpro/api exec vitest run test/pilot-area.test.ts`
- [ ] **Step 3: Implementar.**
  - **Relógio:** as rotas passam `new Date()`. Os testes chamam os services com `now` fixo, ou injetam o relógio, como os testes existentes fazem.
- [ ] **Step 4: Rodar e ver passar.**
- [ ] **Step 5: Commit.**
  `feat(piloto): resumo, histórico e ranking na área do piloto`

---

### Task 6: Web — Campeonato no painel

**Files:**
- Create:
  - `apps/web/src/app/features/organizer/championship/championship-api.ts`;
  - `championship-page/championship-page.ts` (+ `.html` se o padrão da pasta usar), com spec;
  - `rules-dialog/rules-dialog.ts`, com spec;
  - `championship.testing.ts` (fixtures).
- Modify: `apps/web/src/app/features/organizer/organizer.routes.ts`: rota `campeonato` com `requireRoles('ORGANIZER', 'SECRETARY')`, e tirar `'campeonato'` do filtro do `ComingSoon`.

**Interfaces:**
- Consumes:
  - rotas da Tasks 2–4;
  - a lista de campeonatos que já existe (`GET /championships`);
  - o padrão de download de `organizer/results/results-api.ts` (nome do `content-disposition`, `setTimeout` no `revokeObjectURL`, botão travado durante o download). **Reaproveite** extraindo o helper para `core/http/download.ts` se ainda não estiver isolado, e atualize `results-api.ts` para usá-lo.
- Produces: `ChampionshipApi`, com:
  - `list()`;
  - `get(id)`;
  - `updateRules(id, rules)`;
  - `standings(id)`;
  - `downloadPdf(id, categoryId?)`;
  - `downloadXlsx(id)`.

**Tela (§8.1):**
- **Seletor de campeonato:** começa no de temporada mais recente; o id vai no query param `?campeonato=`.
- **Regras e cabeçalho:**
  - linha de regras com o rótulo `CHAMPIONSHIP_TIEBREAK_LABELS`;
  - "Atualizado após a Etapa N · DD/MM/AAAA HH:MM".
- **Conteúdo:**
  - abas por categoria (componente `tabs` de `shared/ui`);
  - tabela com o descartado entre parênteses e "–" para etapa ainda não realizada naquela categoria;
  - rodapé "( ) = etapa descartada · – = etapa ainda não realizada".
- **Botões:**
  - "Editar regras" só para ORGANIZER; abre o diálogo com descarte (0–20) e desempate;
  - "Exportar PDF" (da aba atual ou de todas) e "Planilha".
- **Estados:**
  - vazio: "Nenhuma etapa oficializada ainda neste campeonato.";
  - sem campeonato cadastrado: link para `/painel/eventos`.

- [ ] **Step 1: Specs que falham** (`HttpTestingController`).
  - A tabela mostra `(22)` para a etapa descartada e o total certo.
  - A troca de aba muda a categoria.
  - SECRETARY não vê "Editar regras".
  - Salvar regras faz `PATCH` com `{ discardCount: 1, tiebreak: 'COUNTBACK' }` e recarrega o ranking.
  - Erro 422 mostra a mensagem da API no diálogo.
  - O download usa o nome do `content-disposition`, e o segundo clique durante o download é ignorado.
  - O estado vazio aparece.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm exec ng test --watch=false --include src/app/features/organizer/championship` (em `apps/web`)
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar.** Rode também a pasta `src/app/features/organizer/results` se mexeu no download, e a `src/app/features/organizer/organizer-shell`.
- [ ] **Step 5: Commit.**
  `feat(campeonato): ranking, regras e exportação no painel`

---

### Task 7: Web — área do piloto

**Files:**
- Create em `apps/web/src/app/features/pilot/`:
  - `pilot.routes.ts`;
  - `pilot-api.ts`;
  - `pilot-shell/` (abas);
  - `pilot-summary/`;
  - `pilot-championships/`;
  - `pilot-history/`;
  - `pilot.testing.ts`;
  - specs de cada componente.
- Modify:
  - `apps/web/src/app/app.routes.ts`: `piloto` com `requireRoles('PILOT')`, lazy. `minhas-inscricoes` continua existindo;
  - `apps/web/src/app/core/auth/session.service.ts`: home do PILOT = `/piloto`;
  - `registration/pilot-frame/pilot-frame.ts`: link "Minha área" → `/piloto`;
  - specs afetadas (login e sessão).

**Interfaces:**
- Consumes: rotas da Task 5, DTOs da Task 2 e o `MyRegistrations` que já existe.
- **Abas e rotas:**
  - `/piloto`: Resumo;
  - `/piloto/campeonatos`: ranking; com mais de um campeonato/categoria, um seletor, e `?campeonato=&categoria=`;
  - `/piloto/historico`;
  - `/piloto/inscricoes`: renderiza o `MyRegistrations`. Os links de pagamento continuam indo para `/minhas-inscricoes/:id`.

**Telas (§8.2):**
- **Resumo:**
  - cards "N etapas · N vitórias · N pódios · melhor dia: Nº";
  - lista de campeonatos ("Copa Verão 2026 — MX1: 2º · 87 pts", com [Ver ranking]);
  - próxima etapa com [Inscrever-se] → `/inscricao/:eventId`, ou "Inscrito" com link para `/minhas-inscricoes/:registrationId`;
  - sem próxima etapa: "Nenhuma etapa agendada."
- **Campeonatos:** a mesma tabela do painel, sem exportar e sem regras editáveis. A linha `isMe` fica destacada.
- **Histórico:**
  - lista por prova: evento, categoria, dia, posição, pontos e baterias ("B1 2º · 22 pts");
  - link "PDF oficial" (`officialPdfUrl`, abre em nova aba);
  - vazio: "Seus resultados aparecem aqui depois que a prova for oficializada."

- [ ] **Step 1: Specs que falham.**
  - **Resumo:** mostra os números e o botão "Inscrever-se" com `href` para `/inscricao/<id>`; com `registrationId`, mostra "Inscrito".
  - **Campeonatos:** a linha `isMe` tem a classe de destaque.
  - **Histórico:** lista na ordem da API e mostra o link do PDF.
  - **Login:** o login de PILOT navega para `/piloto`. Ajuste as specs de login e sessão.
  - **Estados de erro** com a mensagem da API.
- [ ] **Step 2: Rodar e ver falhar.**
  `pnpm exec ng test --watch=false --include src/app/features/pilot`
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar.** Rode também as pastas `src/app/features/registration`, `src/app/core/auth` e `src/app/features/auth`. Por fim, `pnpm exec ng build`, sem warnings novos.
- [ ] **Step 5: Commit.**
  `feat(piloto): área do piloto com resumo, campeonatos e histórico`

---

### Task 8: ADR 0009, README e teste manual ponta a ponta

**Files:**
- Create: `docs/decisions/0009-campeonato.md`
- Modify: `README.md` (rotas novas e marca "Fase 7 concluída")

- [ ] **Step 1: Escrever o ADR.** Ele cobre:
  - cálculo na hora a partir do oficial vigente (abordagem A; B e C descartadas, com o motivo);
  - soma das baterias;
  - regras de descarte e desempate (§5);
  - área do piloto privada e nomes públicos nos arquivos;
  - nada de tabela de pontos.
- [ ] **Step 2: Atualizar o README.**
- [ ] **Step 3: Verificação.** Em sequência, nunca em paralelo:
  - `pnpm typecheck`;
  - eslint só nas pastas tocadas;
  - rules-engine;
  - shared;
  - API, um arquivo por vez;
  - web, uma pasta por vez;
  - `ng build`.
- [ ] **Step 4: Teste manual no Chrome**, com build de produção e banco descartável (`mxpro_manual`, apagado no fim; o banco `mxpro` de dev não é tocado):
  1. Oficializar 2 etapas (MX1).
  2. Ver o ranking no painel.
  3. Mudar o descarte para 1 e ver a coluna marcada.
  4. Reabrir a etapa 2 e ver os pontos sumirem.
  5. Exportar PDF e planilha e conferir com a tela.
  6. Entrar como piloto e conferir: resumo, ranking com o piloto destacado, histórico com o PDF oficial, próxima etapa com "Inscrever-se".
- [ ] **Step 5: Commit.**
  `docs: ADR 0009 e roteiro do campeonato; fase 7 concluída`
