# Enduro: grid de largada com horários

Primeira de duas entregas do CH do Enduro (fase 8). O CH (controle de horário) vai calcular atraso/adiantamento a partir do **horário de largada de cada piloto**, que hoje não existe: o grid só existe por bateria (Motocross) e o Enduro não tem bateria (ADR 0010). Ao tentar gerar o grid de uma bateria com categoria Enduro, o usuário vê "O grid de Enduro ainda não está disponível no sistema.".

## Objetivo

Por categoria Enduro e por dia do evento, gerar a ordem de largada e o horário de largada de cada piloto, ver/imprimir e regenerar enquanto nenhum tempo do dia foi digitado.

Não-objetivos (ficam para a entrega do CH ou depois): CH em si, ajuste manual do horário de um piloto, coluna de largada na grade de tempos, página pública do grid.

## Abordagens

- **A — Lista própria do Enduro por categoria e dia (escolhida).** Tabelas novas, sem bateria; reaproveita o `buildGrid` do motor para a ordem. Coerente com o ADR 0010 (enduro sem bateria).
- **B — Criar uma "bateria" por categoria/dia e reusar o grid do Motocross.** Rejeitada pelo mesmo motivo da abordagem C do ADR 0010: bateria falsa misturaria cronometragem, ao vivo e resultados.

## Regras

- **Quem entra:** todos os inscritos **confirmados** da categoria (incluindo inscrição manual). Quem confirmou depois de gerado aparece em "fora do grid" (como no Motocross) e o grid fica "desatualizado"; inscrição que saiu (cancelada etc.) continua listada, marcada como inativa.
- **Ordem** (escolhida na hora de gerar; não é regra da config — decisão minha: horário e intervalo mudam a cada dia, e a config congela no primeiro tempo):
  - `GRID_DRAW` — sorteio com semente (mesmo `buildGrid`/mulberry32, semente de `crypto.randomInt`, gravada);
  - `GRID_REGISTRATION_ORDER` — ordem de inscrição (mesmo `buildGrid`);
  - `RACE_NUMBER` — nº de largada crescente (numérico quando ambos forem só dígitos, senão comparação de texto `localeCompare` com `numeric: true`; desempate por id). Nova função pura no motor.
- **Horários:** parâmetros `firstStart` (`HH:mm`, no fuso do evento, no dia escolhido), `intervalSeconds` (30 a 3600, múltiplo de 30) e `ridersPerSlot` (1 a 10). O piloto na posição `p` (1-based) larga em `firstStart + floor((p-1)/ridersPerSlot) * intervalSeconds`. Gravar o instante em UTC (`timestamptz`); exibir no fuso do evento. Função pura no motor (`enduroStartTimes`) recebendo o instante inicial em ms.
- **Padrões no formulário:** os da última geração da categoria/dia; sem nenhuma, `08:00`, `60` s, `1` piloto, `GRID_DRAW`.
- **Regenerar:** permitido enquanto **não existir tempo digitado** (qualquer `enduro_stage_times`) para aquela categoria **naquele dia** e o dia não estiver oficializado, e o evento não estiver encerrado/cancelado (mesma regra de evento editável do grid do Motocross). Depois disso → `409 ENDURO_GRID_LOCKED` ("Já há tempos digitados neste dia; o grid não pode mais ser gerado de novo."). Regenerar substitui a lista (não é evento de tempo, não é append-only) e grava `AuditLog` `entityType: 'enduro_start_list'`, `action: 'enduro_grid.generate'`, com `before`/`after` resumidos (método, semente, parâmetros, ordem de ids).
- **Sem inscritos confirmados:** `409 ENDURO_GRID_EMPTY` ("Não há inscritos confirmados nesta categoria.").
- **Permissão:** ver e gerar — ORGANIZER e SECRETARY (igual ao grid do Motocross). Categoria precisa ser `modality = ENDURO` (senão 404 `CATEGORY_NOT_FOUND` ou 409 claro), dia precisa estar entre início e fim do evento (`enduroDays`).

## Dados (migração aditiva `enduro_grid_largada`)

- `EnduroStartList` (`enduro_start_lists`): `id`, `eventCategoryId`, `day` (`@db.Date`), `method` (string), `seed Int?`, `firstStartAt timestamptz`, `intervalSeconds Int`, `ridersPerSlot Int`, `generatedAt`, `generatedById` (User, SetNull). Único `(eventCategoryId, day)`.
- `EnduroStartPosition` (`enduro_start_positions`): `listId` (Cascade), `registrationId` (Restrict), `position Int`, `startAt timestamptz`. PK `(listId, position)`, único `(listId, registrationId)`.

## API

- `GET /api/events/:id/enduro/:eventCategoryId/:day/grid` → `EnduroStartGridDto`:
  `{ eventName, categoryName, day, days, timeZone, generated: { method, seed, firstStart: 'HH:mm', intervalSeconds, ridersPerSlot, generatedAt, generatedBy } | null, positions: [{ position, startAt (ISO), registrationId, raceNumber, pilotName, team, inspectionStatus, active }], missing: [{ registrationId, raceNumber, pilotName, team, inspectionStatus }], stale, confirmedCount, canGenerate, lockedReason: string | null }`.
- `POST …/grid` com `{ method, firstStart, intervalSeconds, ridersPerSlot }` (schema Zod em `@mxpro/shared`, mensagens pt-BR) → mesmo DTO.
- `GET …/grid.pdf` → PDF para imprimir (pdfmake, com a marca como nos outros PDFs): título "Grid de largada — <categoria> — <dia>", colunas Horário, Nº, Piloto, Equipe; rodapé com método, parâmetros e data de geração. 404 `ENDURO_GRID_NOT_GENERATED` se não houver.
- A mensagem do grid da bateria para categoria Enduro muda para: "Enduro não usa bateria: gere o grid na página da categoria (Eventos › categorias › Grid de largada)."

## Telas

- Rota `/painel/eventos/:id/enduro/:eventCategoryId/:day/grid` (lazy), organizador e secretaria.
- Acesso: na tabela de categorias do evento (`event-categories`), linhas com modalidade Enduro ganham o link **Grid de largada** (dia = primeiro dia do evento; a tela tem seletor de dia quando o evento tiver mais de um).
- Conteúdo: formulário (Ordem: Sorteio / Ordem de inscrição / Nº de largada; Primeira largada `HH:mm`; Intervalo em segundos com sugestões 30/60/120; Pilotos por horário), botão **Gerar grid** / **Gerar de novo** (com aviso de que substitui o atual), tabela Horário · Nº · Piloto · Equipe · Vistoria (sinaliza não aprovada; inativo riscado), bloco "Fora do grid" quando houver, selo "Desatualizado", botão **Baixar PDF**, e quando bloqueado o `lockedReason` no lugar do botão.
- Erros da API no formato `{ code, message, details? }` exibidos; botões desabilitados durante o envio.

## Testes

- Motor: `enduroStartTimes` (1 e N pilotos por horário, intervalos), ordem `RACE_NUMBER` (numérico, alfanumérico, empate).
- API (um arquivo por vez): gerar/ver, permissões (TIMEKEEPER/PILOT 403), não-Enduro, dia fora do evento, sem inscritos, bloqueio após tempo digitado no dia (e não bloqueia por tempo de outro dia), dia oficial bloqueia, missing/stale, audit log, PDF 200/404, fuso (08:00 em America/Sao_Paulo = 11:00Z).
- Front: tela carrega, gera, mostra horários no fuso do evento, bloqueado, erro da API, link na tabela de categorias só para Enduro.
