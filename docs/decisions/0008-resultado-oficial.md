# ADR 0008 — Resultado oficial

- **Status:** aceita
- **Data:** 2026-12-03
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 2, 3, 4, 6 e 7), §4.4, §5.1, §5.2 (`ResultSnapshot`) e §5.7 (LGPD); ADR 0001
    (correções na pista), ADR 0003 (regras do motocross), ADR 0006 (cronometragem offline) e ADR 0007 (ao vivo por
    SSE).
  - Desenho da fase: `docs/superpowers/specs/2026-12-02-resultado-oficial-design.md`.
  - A fase 6a mostra a classificação ao vivo, sempre "Provisório". A 6b encerra a prova: o organizador resolve as
    passagens "fora da lista", aplica as correções decididas depois da bateria e **oficializa**. O oficial fica
    congelado, o público vê "Oficial · Revisão N" e baixa o PDF, e o organizador baixa a planilha.

## Decisão 1 — `LINK` como evento compensatório

- Passagem "fora da lista" que o servidor não identificou é ligada a uma inscrição por um **novo** `TimingEvent` do
  tipo `LINK`, nunca por edição do evento original (append-only):
  - `registrationId` = inscrição escolhida; `payload` = `{ linkedEventIds, reason }`;
  - `source = MANUAL`, `deviceId = "painel"`, `createdById` = organizador; `deviceTimestamp` = agora (só ordena a
    auditoria, não entra no tempo de volta).
- A ação é por número: "Vincular #NN" liga **todos** os eventos não identificados daquele número na bateria
  (passagens, penalidades e desclassificações) num único `LINK`. A inscrição precisa ser de uma categoria da bateria
  (senão `422 REGISTRATION_NOT_IN_HEAT`).
- **Descartar #NN** grava um `UNDO` por evento do grupo, com o mesmo motivo. O motor já entende `UNDO`.
- **Quem resolve é o motor:** `resolveTimingEvents(events)`, função pura no `rules-engine`, roda antes de
  `computeHeatResult` no ao vivo, na revisão e no oficial:
  - cada `LINK` efetivo atribui o seu `registrationId` aos eventos citados; a saída não tem os `LINK`;
  - `LINK` desfeito por `UNDO` volta a deixar a passagem não identificada;
  - dois `LINK`s para o mesmo evento: vale o último por `deviceTimestamp` e depois por `id`;
  - a passagem vinculada continua sujeita às regras (volta mínima etc.).
- O piloto vinculado que **não está no grid** entra no resultado, no ao vivo e no oficial: esse é o caso normal do
  "fora da lista".
- Só o `ORGANIZER` grava `LINK`, e só pelo painel. A rota de lotes da pista recusa `LINK` (`INVALID`), venha de quem
  vier; o tablet que recebe um `LINK` pelo `GET .../events` não o conta como volta.
- **Correções depois da bateria** reaproveitam `PENALTY`, `DSQ` e `UNDO`, com `payload.reason` obrigatório (5 a 200
  caracteres; sem motivo, `422 REASON_REQUIRED`) e `deviceId = "painel"`. Entram pelo **mesmo serviço** de ingestão
  da pista, então o ao vivo recalcula como num lote vindo do tablet.
- Toda ação vai para o `AuditLog` (`unidentified.link`, `unidentified.discard`, `correction.penalty`,
  `correction.dsq`, `correction.undo`), com motivo e antes/depois do piloto.

## Decisão 2 — Oficial por categoria no dia, com snapshot por revisão

- A chave é `(eventCategoryId, day)`, com `day` = `AAAA-MM-DD` no fuso do evento, pela mesma regra do dia da 6a
  (ADR 0007, Decisão 8). Bateria mista: cada categoria oficializa a sua parte.
- **O que se congela:** o **resultado calculado completo**, em JSON (`snapshot`, com `schemaVersion: 1`), numa linha
  nova da tabela `official_results` por revisão (1, 2, 3… por categoria no dia; unique em
  `(eventCategoryId, day, revision)`). O snapshot tem as baterias com as linhas da categoria (nome completo
  congelado), a geral do dia já com o desempate, as correções com motivo e as versões de regras de cada bateria.
- **Por quê:**
  - guardar só o "corte" e recalcular faria o oficial depender do código do motor no dia do download;
  - guardar os bytes do PDF exigiria armazenamento de arquivos e não serviria à tela;
  - com o JSON, tela, PDF e planilha saem dos **mesmos dados**. O snapshot é montado por `resolveHeat` e
    `computeLiveDay`, as mesmas funções do ao vivo, e nenhum código recalcula posição, pontos ou diferença.
- **Oficializar** numa transação:
  - trava as baterias da categoria no dia com `FOR UPDATE` (a mesma trava da ingestão da pista);
  - confere o estado `READY` e a ausência de passagens não identificadas (`409 UNRESOLVED_PASSES`, com a lista);
  - grava a revisão `max + 1` e o `AuditLog` `official.publish`.

  Dois cliques ao mesmo tempo, ou duas abas: uma revisão é criada e a outra chamada recebe 409, sem revisão duplicada.
- **Reabrir** exige motivo de 10 a 500 caracteres. Só preenche `reopenedAt`, `reopenedById` e `reopenReason` da
  revisão vigente, uma única vez, e grava o `AuditLog` `official.reopen`. Oficializar de novo cria a revisão seguinte;
  a anterior continua guardada.
- **O corte:** cada revisão guarda `lastEventReceivedAt` e `eventCount` dos eventos das baterias que **afetam a
  categoria** (os da bateria toda, os das inscrições dela, inclusive os que passaram a valer por `LINK`, e os não
  identificados). Eventos de outra categoria numa bateria mista ficam fora, para não gerar aviso falso.
  - Evento que chega depois (volta atrasada de um tablet que estava offline, nova não identificada ou correção) é
    gravado e o ao vivo o calcula, mas o oficial **não muda**. O painel compara o corte com os eventos atuais e mostra
    "N eventos chegaram depois da oficialização", com o botão Reabrir.
  - Baterias criadas, canceladas ou com status alterado depois de oficializado geram o aviso "As baterias deste dia
    mudaram depois da oficialização". Não há bloqueio.
- Vincular ou corrigir piloto de categoria oficial responde `409 CATEGORY_DAY_OFFICIAL`: é preciso reabrir antes.
  Descartar é sempre permitido, porque não muda resultado de ninguém.

## Decisão 3 — Estado derivado: `OFFICIAL` > `PENDING` > `READY`

- O estado da categoria no dia não é coluna; é derivado nesta ordem:
  1. `OFFICIAL`: a última revisão existe e não foi reaberta;
  2. `PENDING`: alguma bateria não está `FINISHED` nem `CANCELED`, ou nenhuma está `FINISHED`;
  3. `READY`: o resto.
- **Por que `OFFICIAL` vem primeiro:** depois de oficializado, uma mudança nas baterias não derruba o oficial. Ele
  continua de pé e o painel mostra o aviso de baterias mudadas, com o botão Reabrir. Com `PENDING` primeiro, a tela
  diria "Em andamento" enquanto a rota pública ainda serve o oficial.

## Decisão 4 — O ao vivo reflete o oficial

- `LiveDayDto.official` traz `{ revision, officializedAt }` ou `null`. Com a categoria `OFFICIAL`, a rota do dia serve
  o **congelado**, com o nome aplicado na saída por `Settings.publicNameDisplay` (completo ou iniciais), e
  `provisional` fica `false`.
- As baterias daquele dia mostram o resultado congelado **na aba da categoria oficial** (`LiveCategoryDto.official`).
  Numa bateria mista, as outras categorias continuam ao vivo.
- O stream ganha a mensagem `official`, e o cliente recarrega o resumo e a geral do dia. No polling de reserva, o
  resumo traz uma versão por bateria, e a página busca de novo as baterias cuja versão mudou.
- **Identificador público:** a rota do PDF público
  (`GET /api/public/live/events/:eventId/official/:categoryId/:day.pdf`) e o payload da mensagem `official`
  (`{ categoryId, day }`) usam o `categoryId` do **catálogo**, e não o `eventCategoryId` que a spec citava. É o mesmo
  identificador de todas as rotas públicas da 6a (aba da página, geral do dia). Só as rotas do organizador usam o
  `eventCategoryId`.
- `LiveRowDto` ganhou `totalTimeMs`, calculado pelo **motor**. São dados de prova, sem dado pessoal; a tela de
  revisão mostra o total sem recalculá-lo no front.
- O telão não ganha selo "Oficial": segue a bateria no ar e continua ao vivo.

## Decisão 5 — Tela de revisão em bateria mista

- A linha da classificação (`LiveRowDto`) não leva o `registrationId`, que fica fora da rota pública. Para ligar a
  linha às ações do piloto (penalidade, desclassificar, desfazer), a tela de revisão procura a pessoa por
  **(`categoryId`, `raceNumber`)**: `ReviewPersonDto` traz o `categoryId` do catálogo, o mesmo da `LiveCategoryDto`,
  e o número de largada é único por categoria (índice no banco).
- **Atualização (09/12/2026):** o nº pode repetir na mesma categoria. A revisão passou a receber o `registrationId`
  em cada linha (`LiveRowDto.registrationId`, só na rota do painel; o ao vivo público continua sem ele) e acha a
  pessoa por ele. O par (`categoryId`, `raceNumber`) fica só como reserva, e só quando aponta um piloto.
- Só pelo número, uma bateria mista com o mesmo número em duas categorias mandaria a correção para o piloto errado.
  Linha sem pessoa correspondente fica sem ações.

## Decisão 6 — PDF com `pdfmake`, planilha com `exceljs`

- **PDF (`pdfmake`):** o documento é descrito como dados, as tabelas quebram de página e repetem o cabeçalho, e a
  fonte Roboto embutida tem os acentos do pt-BR. JavaScript puro, sem Chrome invisível: o Puppeteer custaria 300 MB
  ou mais no servidor e seria frágil de instalar, e o `pdfkit` exigiria desenhar tabelas à mão.
  - A4 em retrato; em paisagem quando a geral do dia tiver **mais de 5** baterias.
  - Cabeçalho na `primaryColor` da marca, com o logo ou o `brandName`; rodapé com "página X de Y" e "Gerado por
    <marca>".
  - Revisão reaberta sai com a marca d'água "SUBSTITUÍDO PELA REVISÃO N+1", ou "REABERTO" enquanto não há a seguinte.
- **Planilha (`exceljs`), só para o organizador:** uma aba por bateria, a "Geral do dia" e a "Penalidades". Tempos em
  ms numa coluna oculta, com a coluna formatada ao lado, e pontos como inteiros. Tem nome completo e moto, nunca CPF,
  telefone, e-mail ou nascimento.
- **O que cada arquivo lista de correções:**
  - o **PDF público**, na seção "Penalidades e desclassificações", lista só `PENALTY`, `DSQ` e `DISCARD`, com os
    motivos;
  - a **planilha** do organizador, na aba "Penalidades", lista todos os tipos, inclusive `UNDO` e `LINK`. Quem quer o
    histórico de desfazer e vínculo usa a planilha.
- O formulário de correção avisa: "Este motivo aparece no PDF público."
- **Logo:** buscado pela API com timeout de **3 s**, no máximo **1 MB** e só PNG, JPEG ou SVG. Se falhar, sai o texto
  da marca e o PDF não falha.
  - O logo é lembrado por (`logoUrl`, versão da marca): com sucesso, até a marca mudar; com falha, por **5 min**.
    Assim um servidor de logo fora do ar não segura cada pedido do PDF por 3 s.
  - Logo que baixa mas não desenha (imagem corrompida, SVG inválido) gera o PDF de novo, só com o texto.
- **Cache dos arquivos:** em memória, LRU de **50** entradas, pela chave (revisão, formato, versão da marca, estado da
  revisão). Pedidos simultâneos do mesmo arquivo dividem uma só geração. Tudo é recalculável a partir do snapshot.
- **Rotas:**
  - pública: só a revisão **vigente** (404 depois de reabrir), só de evento publicado ou encerrado,
    `Cache-Control: public, max-age=30`;
  - organizador: qualquer revisão, inclusive as reabertas, `Cache-Control: private, no-store`.

## Decisão 7 — `PUBLIC_RATE_LIMIT_PER_MIN`

- O limite de 300 requisições/min por IP da 6a ficou apertado: na pista, o público sai pelo mesmo Wi‑Fi ou CGNAT.
- A variável de ambiente `PUBLIC_RATE_LIMIT_PER_MIN` (inteiro ≥ 1, padrão **300**) ajusta o limite de todas as rotas
  públicas do ao vivo, inclusive o PDF oficial. O stream continua sem limite por IP, só com o teto global de conexões
  (ADR 0007, Decisão 5).

## Consequências

- O oficial nunca muda sem uma nova revisão. Evento atrasado aparece como aviso no painel, e a correção exige reabrir
  com motivo. Todas as revisões ficam guardadas, com quem, quando e por quê.
- Tela, PDF e planilha da mesma revisão saem do mesmo snapshot e não divergem.
- O snapshot congela o resultado calculado. Uma correção futura no motor não reescreve oficiais antigos; para
  aplicá-la, é preciso reabrir e oficializar de novo.
- A API continua em processo único: o cache de arquivos, o logo lembrado e a mensagem `official` vivem em memória,
  como o barramento da 6a.
- Corrigir o **horário** de uma passagem, prazo de recurso, assinatura digital do PDF e o oficial das demais
  modalidades ficam para as fases seguintes. A fase 7 soma os oficiais no campeonato.
