# Fase 6a — Resultados ao vivo (design)

- **Data:** 2026-12-02
- **Status:** aguardando aprovação
- **Base:** CLAUDE.md §2 (princípios 2, 4 e 7), §4.4, §5.1, §5.4, §5.7 (LGPD); ADR 0003 (regras do motocross);
  ADR 0006 (cronometragem offline).
- **Divisão da fase 6 (decisão do usuário):** 6a = ao vivo (este documento); 6b = vincular passagens "fora da
  lista", fechar/oficializar, PDF e planilha (documento próprio, depois).

## 1. Intenção

A pista já lança e sincroniza tempos (fase 5), mas ninguém fora da pista vê nada: o telão (`/ao-vivo/telao`) mostra
dados fictícios (`live.mock.ts`) e a API não calcula classificação. Esta fase liga as pontas: **cada lote aceito da
pista recalcula a classificação no servidor, com o motor de regras, e ela chega em segundos ao celular do público e ao
telão**, sem login.

**Por quê:** é o que o público, as equipes e o locutor esperam de uma prova moderna (§4.4) e é a vitrine do produto
para o contratante. Também é o primeiro uso real do motor de regras com eventos de verdade.

**Sucesso:** numa bateria do seed, enquanto o cronometrista lança voltas, a página pública num celular e o telão num
notebook mostram a classificação certa (a mesma que o motor calcula), atualizando em até ~2 s após o lote chegar à API.
Derrubar a internet do celular e voltar retoma sozinho, sem recarregar.

## 2. Objetivos, não objetivos e antiobjetivos

**Objetivos**
1. Serviço na API que calcula a classificação de uma bateria com `computeHeatResult`, usando a **versão de config
   citada no `HEAT_START`** (pendência da fase 5), e a classificação geral do dia por categoria
   (`computeDayStandings`).
2. Endpoints públicos (sem login, só leitura) com a classificação pronta, sem dados pessoais.
3. Atualização em tempo real por **SSE (Server-Sent Events)**, com polling HTTP como reserva.
4. Página pública leve para celular: `/ao-vivo/<eventId>`, abas por categoria.
5. Telão com dados reais: segue a bateria em andamento sozinho; pode ser fixado numa bateria.
6. Patrocinadores por evento (nome + URL do logo), cadastrados pelo organizador, exibidos no telão.
7. ADR 0007: SSE no lugar de WebSocket.

**Não objetivos (6b ou depois)**
- Vincular passagens "fora da lista" a uma inscrição (6b). Até lá, passagem não identificada **não entra** na
  classificação ao vivo (Ruling A da fase 5), como já acontece no motor.
- Fechar/oficializar resultado, resultado oficial congelado, PDF e planilha (6b).
- Correções de tempo pelo organizador depois da bateria (6b).
- Ranking do campeonato (fase 7).
- Upload de arquivo de logo: não há armazenamento de imagens ainda; patrocinador usa URL.
- Enduro, Cross Country, Supercross etc. (fase 8): o ao vivo cobre o que o motor cobre hoje (motocross).

**Antiobjetivos (seria fracasso mesmo funcionando)**
- O front recalcular classificação (§6: o cálculo vem do motor, no servidor).
- Página pública expor CPF, telefone, e-mail, data de nascimento ou nome completo quando a configuração pede iniciais.
- Página pública/telão pesada: o bundle de `live` precisa continuar enxuto (sem biblioteca de tempo real).
- A classificação ao vivo divergir do que o motor calcula com os mesmos eventos.
- Uma tela aberta por horas parar de atualizar sem avisar.

## 3. Restrições

- Single-tenant, **um único processo da API** (como hoje). O aviso "classificação mudou" pode ser em memória
  (EventEmitter no processo). Se um dia houver mais de uma instância, troca-se por `LISTEN/NOTIFY` do Postgres sem
  mudar o contrato — registrar na ADR.
- Eventos de tempo são append-only; o ao vivo só **lê** e **deriva**.
- Tempo em ms inteiros; formatação só no front (`race-time.ts` já existe).
- Telão e página pública aplicam a marca configurável (logo, cor, nome) — nada hardcoded.
- Endpoints públicos: rate limit, validação Zod dos parâmetros, `cache-control` curto, CORS como hoje.
- Exibição do nome conforme `Settings.publicNameDisplay` (`FULL_NAME` | `INITIALS`).
- Só eventos `PUBLISHED` ou `FINISHED` aparecem no ao vivo; `DRAFT`/`CANCELED` → 404.

## 4. Abordagens consideradas

| Abordagem | Como | Prós | Contras |
|---|---|---|---|
| WebSocket (CLAUDE.md §3) | Socket.IO/`ws`, salas `heat:{id}` | Padrão conhecido; mão dupla | Biblioteca no servidor e no front; reconexão manual; mão dupla sobra (público só recebe) |
| **SSE (escolhida)** | `GET …/stream` com `text/event-stream`; `EventSource` no navegador | Zero biblioteca; reconexão nativa; HTTP comum; bundle leve | Só servidor→tela (suficiente); limite de conexões por domínio em HTTP/1.1 (irrelevante: uma por aba) |
| Só polling | `GET` a cada 2–5 s | Mais simples | Atraso maior; mais carga com muito público |

**Escolha do usuário:** SSE, com polling como reserva quando o `EventSource` falha repetidamente ou não existe.

## 5. Design

### 5.1 Cálculo no servidor (`apps/api/src/live/`)

- `computeLiveHeat(db, heatId)`:
  1. Carrega a bateria, as categorias (`HeatCategory`), os inscritos do grid (`GridPosition` → `Registration`) e
     os eventos de tempo (`timing_events`).
  2. Acha a largada com `heatStart(events)` (rules-engine). **Sem largada → bateria "aguardando largada"**: devolve
     a lista do grid sem tempos.
  3. Config por categoria: a versão citada em `HEAT_START.payload.configVersionIds`; se não houver (largada antiga
     ou ausente), a versão vigente da categoria — e o DTO marca `configFallback: true` (aparece só em log).
  4. Chama `computeHeatResult` e monta o DTO público (5.2).
- `computeLiveDay(db, eventId, categoryId)`: geral do dia da categoria com `computeDayStandings`, a partir dos
  resultados das baterias do dia (provisória enquanto alguma bateria não terminou).
- **"Dia" da prova:** a data no fuso do evento do instante da largada (`HEAT_START`); bateria sem largada usa
  `scheduledAt`; sem nenhum dos dois, aparece em qualquer dia selecionado na página pública, como "Aguardando
  largada · sem horário previsto" (ver §10). Evento de um dia só tem um dia; evento
  de vários dias ganha um seletor de dia na página pública (o padrão é hoje, ou o último dia com baterias). O endpoint
  do geral do dia recebe `?dia=AAAA-MM-DD` (padrão: o mesmo critério da página).
- **Baterias que entram no geral do dia de uma categoria:** as do dia que têm a categoria, **já largadas** e **não
  canceladas**, ordenadas por largada (desempate "melhor bateria final" usa essa ordem). Baterias canceladas não
  aparecem. O geral é **provisório** enquanto alguma bateria não cancelada da categoria naquele dia não estiver
  `FINISHED` (inclusive as ainda não largadas). Não há corte por `heatsPerCategory`: o que foi corrido conta.
- **Regras que mudam no meio do dia:** cada bateria pontua com **a sua** config (a citada no `HEAT_START`), como o
  CLAUDE.md §5.1 pede ("congelar a config no momento da largada"). O desempate usa a config da última bateria do dia.
  Isso pede uma mudança pequena no motor: `computeDayStandings` passa a aceitar a config por bateria (com testes). A 6b
  vai congelar exatamente o mesmo cálculo, então ao vivo e oficial não divergem.
- **Cache em memória** por bateria (e por evento/categoria para o geral do dia), invalidado quando um lote dessa
  bateria é aceito. Evita recalcular para cada espectador.
- **Gancho na ingestão:** depois do commit de `ingestTimingBatch` com ≥1 evento novo aceito, emite
  `liveBus.emit('heat-changed', { heatId, eventId })`. Recalcula **uma vez** (com coalescência de ~250 ms para
  rajadas) e empurra para os assinantes.

### 5.2 Contrato público (em `packages/shared`, schemas Zod)

`LiveHeatDto` (evolui o `LiveStandingsDto` que o telão já usa):
- `heat`: `id`, `name`, `status` (`SCHEDULED` | `IN_PROGRESS` | `FINISHED`), `startedAt`, `finished`, `flagAt`.
- `categories[]`: `categoryName`, `leaderLaps`, `totalLaps` quando a regra é por voltas (senão `null`), e `rows[]`
  com `position`, `raceNumber`, `displayName`, `team`, `laps`, `bestLapMs`, `lastLapMs`, `gap`
  (`LEADER` | `TIME ms` | `LAPS n`), `status` (`CLASSIFIED` | `NOT_CLASSIFIED` | `DNS` | `DSQ`), `penaltyMs` total.
- `updatedAt` (ms, servidor), `version` (inteiro crescente por bateria, para o front ignorar mensagem velha).

`LiveEventDto` (página do evento): nome, datas, local, cidade/UF, fuso, categorias, baterias do dia com status e
horário, patrocinadores, e qual bateria está "no ar" (a `IN_PROGRESS` mais recente; senão a última `FINISHED`).

`LiveDayDto`: geral do dia por categoria (posição, nº, nome, equipe, pontos por bateria, total).

**Privacidade:** `displayName` = nome completo ou iniciais ("R. M.") conforme `publicNameDisplay`; nenhum outro dado
pessoal. Testes de API conferem que CPF/telefone/e-mail/nascimento **não** aparecem no JSON.

### 5.3 Endpoints (todos sem login, só GET, rate limit por IP)

- `GET /api/public/live/events/:eventId` → `LiveEventDto`.
- `GET /api/public/live/heats/:heatId` → `LiveHeatDto` (também é o polling de reserva).
- `GET /api/public/live/events/:eventId/categories/:categoryId/day` → `LiveDayDto`.
- `GET /api/public/live/events/:eventId/stream` → **SSE**. Mensagens:
  - `event: heat` com `LiveHeatDto` (qualquer bateria do evento que mudou);
  - `event: on-air` com `{ heatId }` quando a bateria "no ar" muda (largada/bandeirada);
  - `event: ping` com `data: {}` a cada 20 s (mantém proxies abertos e o front detecta conexão morta). É um evento
    nomeado, e não um comentário `: ping`, porque o `EventSource` não entrega comentários ao JavaScript e o front
    precisa ver o ping para zerar o contador de 45 s do aviso "Sem conexão" (ADR 0007).
  - `retry: 3000`. Ao conectar, envia o estado atual da bateria no ar (o cliente não precisa de GET separado).
  - Um stream por **evento** (não por bateria): a página pública troca de aba sem reconectar; o telão segue a
    bateria no ar.
- **Limites sem punir rede compartilhada:** na pista, muita gente sai pelo mesmo IP (Wi‑Fi do local, CGNAT da
  operadora). Por isso **não** há limite de streams por IP: há um teto **global** de conexões SSE (ex.: 2000; acima
  dele, 503 e o front cai para polling) e o rate limit dos GETs públicos é folgado (ex.: 300/min por IP). O IP real
  atrás de proxy reverso vem de `trustProxy`, ligado por variável de ambiente. A ADR 0007 anota o que o proxy de
  produção precisa: sem buffering para `text/event-stream` (`X-Accel-Buffering: no`) e timeout longo. Não há deploy
  definido ainda; esta fase não configura proxy.

### 5.4 Front: `features/live` (bundle enxuto, sem libs novas)

- `LiveFeed` (substitui o mock): `EventSource` no stream do evento; guarda o último `LiveHeatDto` por bateria
  (descarta `version` menor); se o `EventSource` cair 3 vezes seguidas ou não existir, passa a fazer polling a cada
  3 s e tenta o SSE de novo a cada 60 s. `stale` = sem mensagem (nem ping) há mais de 45 s **ou** offline. Mantém
  o comportamento atual de "Sem conexão. Classificação atualizada às HH:MM".
- **Página pública** `/ao-vivo/:eventId` (mobile-first):
  - Cabeçalho com marca e nome do evento; abas por categoria; em cada aba, a bateria em andamento no topo com a
    tabela POS / Nº / PILOTO / VOLTAS / MELHOR / DIF. e "Volta 7/10"; abaixo, baterias encerradas do dia
    (recolhidas) e a **geral do dia** da categoria.
  - Linha do piloto mostra `DSQ`, `NC` (não classificado) e `DNS` no lugar da posição.
  - Sem dados ao vivo ainda: "Aguardando largada" com o horário previsto (no fuso do evento).
- **Telão** `/ao-vivo/:eventId/telao` (e `/ao-vivo/:eventId/telao?bateria=<id>` para fixar):
  - Segue a bateria no ar (`on-air`); entre baterias mantém a última encerrada com "BANDEIRADA".
  - Bateria com mais de uma categoria: alterna as categorias; cada uma fica `max(15 s, páginas × 10 s)`, para
    toda página aparecer (ver §10).
  - Rodapé com logos dos patrocinadores em rodízio (some quando não há patrocinador).
  - A rota atual `/ao-vivo/telao` sem evento redireciona para o evento publicado mais próximo de hoje; sem nenhum,
    mostra "Nenhuma prova ao vivo".
- Datas/horários com `formatEvent*` (fuso do evento), nunca `DatePipe` com nome de fuso (bug da fase 5).

### 5.5 Patrocinadores

- Tabela `event_sponsors`: `id`, `eventId`, `name`, `logoUrl` (https, validada por Zod), `position` (ordem),
  timestamps. Migration nova.
- Organizador: seção "Patrocinadores" no formulário do evento — adicionar, editar, remover, reordenar. Rotas
  `ORGANIZER` com Zod e auditoria simples (log).
- Público: vem dentro do `LiveEventDto`.

### 5.6 Erros e bordas

- Bateria sem grid/sem inscritos → DTO com `categories[].rows` vazio e status; telas mostram "Aguardando grid".
- Config inválida guardada (Zod falha) → a bateria aparece "Classificação indisponível" no público e loga erro; não
  derruba o stream do evento.
- Evento de outra bateria chegando no stream de outro evento: impossível por construção (canal por evento).
- Cliente com `version` desatualizada (mensagem atrasada) é ignorada.
- Servidor reiniciado: `EventSource` reconecta sozinho e recebe o estado atual ao conectar.

## 6. Testes

- **Rules-engine:** `computeDayStandings` com config por bateria (pontos de cada bateria pela sua tabela; desempate
  pela última); os testes atuais continuam passando com a mesma config em todas. Função auxiliar pura nova (ex.:
  iniciais) ganha teste unitário.
- **API (Vitest, banco real):** `computeLiveHeat` com bateria do seed — mesma saída que `computeHeatResult` direto;
  config citada no `HEAT_START` prevalece sobre a vigente; sem largada; DSQ/penalidade; iniciais vs nome completo;
  nenhum dado pessoal no JSON; evento DRAFT → 404; ingestão de lote dispara uma notificação (e uma só para rajada);
  SSE: conecta, recebe estado inicial, recebe `heat` após lote, recebe `ping`; teto global de conexões (`503 LIVE_BUSY`).
- **Web (Vitest do Angular):** `LiveFeed` com `EventSource` falso (mensagem, versão velha ignorada, queda → polling →
  volta ao SSE, `stale`); página pública (abas, DSQ/NC/DNS, aguardando largada); telão (segue `on-air`, fixado por
  `?bateria`, rodízio de patrocinadores); patrocinadores no formulário do evento.
- **Manual (roteiro no README):** cronometrista lança voltas numa bateria do seed; celular na página pública e
  notebook no telão atualizam; derrubar e voltar a internet do celular.

## 7. Decisões já tomadas (pelo usuário)

- Fase 6 dividida em 6a (ao vivo) e 6b (oficial).
- Transporte: **SSE** com polling de reserva (ADR 0007 registra a troca em relação ao CLAUDE.md §3).

## 8. Decisões minhas (propostas; o usuário pode corrigir)

- Recalcular a cada lote aceito, com cache e coalescência, em vez de recalcular por espectador.
- Um stream SSE por evento (não por bateria).
- Página pública `/ao-vivo/:eventId` com abas por categoria, bateria em andamento + encerradas + geral do dia.
- Telão segue a bateria no ar; fixável por `?bateria=`.
- Patrocinadores por evento, com URL do logo (sem upload).
- Notificação em memória (processo único), trocável por `LISTEN/NOTIFY`.
- "Dia" = data da largada no fuso do evento; seletor de dia só em evento de vários dias.
- Geral do dia: só baterias largadas e não canceladas; provisório até todas as da categoria no dia terminarem.
- Cada bateria pontua com a config citada na sua largada (mudança pequena no motor); desempate pela última.
- Sem limite de streams por IP (rede compartilhada na pista); teto global + `trustProxy` por variável de ambiente.

## 9. Deixado para o construtor

- Formato exato das iniciais ("R. M." vs "R.M."), desde que consistente e testado.
- Tempo de rodízio das categorias e dos patrocinadores no telão.
- Valores de rate limit e do limite de conexões SSE, dentro do razoável para um evento com ~500 espectadores.
- Organização interna dos services da API e dos componentes do front.

## 10. Ajustes feitos na implementação

Decididos durante a construção e registrados na ADR 0007:

- **Ping:** `event: ping` com `data: {}` a cada 20 s, e não o comentário `: ping` (§5.3).
- **Versão da bateria:** semeada no servidor como `max(anterior + 1, relógio em ms)`. Continua crescendo depois de
  reiniciar a API, e o front não descarta as mensagens novas.
- **Cache do barramento:** validade de 2 s. Mudanças fora da pista (grid, patrocinadores, nome completo ou
  iniciais, despublicar) aparecem em até ~2 s. O `hub.close()` roda no `preClose` do Fastify, para o desligamento
  não travar nos streams abertos.
- **Fallback:** um `503 LIVE_BUSY` no stream leva o front direto ao polling (o `EventSource` fica `CLOSED`). Nos
  outros erros, 3 falhas seguidas → polling a cada 3 s, com nova tentativa de SSE a cada 60 s.
- **Baterias sem dia** (sem horário e não largadas): aparecem em qualquer dia selecionado na página pública.
- **Telão:** cada categoria fica `max(15 s, páginas × 10 s)` na tela. Bateria fixada ou carregada que falha no `GET`
  é pedida de novo depois de 5 s.
