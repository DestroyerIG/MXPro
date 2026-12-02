# Fase 5 — Cronometragem PWA offline (design)

- **Data:** 2026-12-01
- **Status:** aguardando aprovação
- **Base:** CLAUDE.md §2 (princípios 1, 2, 3 e 5), §4.3, §5.2, §5.3; ADR 0001 (correções na pista e toque repetido);
  ADR 0003 (regras do motocross).

## 1. Intenção

A tela de pista já existe, mas trabalha com dados fictícios e em memória: a fila de envio só finge que envia
(`TimingOutbox`), e fechar a aba perde tudo. Esta fase torna a cronometragem **real e à prova de queda de internet**:

- o que o cronometrista toca é gravado **no aparelho primeiro** (IndexedDB) e só depois aparece na tela;
- os eventos sobem para a API em lotes, **sem duplicar** e sem perder nada, quando houver conexão;
- a tela **abre e opera com internet zerada**, com pilotos e regras baixados antes;
- a largada passa a ser registrada na própria tela de pista.

**Por quê:** a cronometragem é a parte crítica do produto (§2.1). Na pista é comum ficar sem sinal. Perder uma
passagem estraga o resultado da bateria e a confiança do organizador no sistema.

**Sucesso:** numa bateria do seed, com a internet cortada do início ao fim, o cronometrista larga, lança voltas,
penalidade, desclassificação, desfaz e dá a bandeirada. Ele recarrega a página no meio da prova, reconecta, e a API
termina com exatamente os mesmos eventos, uma vez cada.

## 2. Objetivos, não objetivos e antiobjetivos

**Objetivos**
1. Tabela `timing_events` append-only no banco + endpoints de envio (idempotente) e leitura.
2. Evento novo `HEAT_START` (largada) lançado na tela de pista, offline como os demais.
3. Tela de escolha de bateria para o cronometrista, que deixa as baterias prontas para uso offline.
4. Fila local no IndexedDB (Dexie) com sincronização em lotes, contador de pendentes e estado online/offline reais.
5. Relógio do aparelho ancorado ao do servidor.
6. Dois cronometristas na mesma bateria veem as passagens um do outro; duplicata provável é sinalizada.
7. App instalável e que abre offline (`@angular/service-worker`).
8. Auditoria: quem, quando, em que aparelho, para todo evento, inclusive `UNDO` e `DSQ` (ADR 0001).

**Não objetivos (ficam para depois)**
- Resultado ao vivo por WebSocket, telão com dados reais, recálculo da classificação ao aceitar eventos (fase 6).
- Correções depois da bateria, com motivo escrito pelo organizador, e oficializar/fechar resultado (fase 6).
- Transponder (fase 9). O campo `source` já existe e fica `MANUAL`.
- Testes E2E com Playwright (fase 10). Nesta fase: testes unitários/integrados + roteiro de teste manual offline.

**Antiobjetivos (seria um fracasso mesmo funcionando)**
- Qualquer caminho em que um toque **não** chegue ao IndexedDB antes de aparecer na tela.
- Servidor descartando evento por estar atrasado, fora de ordem ou repetido de outra forma que não pelo `id`.
- `UPDATE`/`DELETE` em evento de tempo, em qualquer camada.
- Diálogo de confirmação na tela de pista (usar desfazer).
- Fila apagada por logout, sessão expirada ou recarga enquanto há pendentes.

## 3. Restrições

- Angular 22 zoneless, standalone, OnPush, Signals; bundle de `timekeeping` enxuto (só Dexie a mais).
- Sem Background Sync API: o laço de sincronização roda no app (eventos `online`/`offline` + tentativa periódica).
- Tempo em ms inteiros. Ordem dos eventos pelo `deviceTimestamp`; `serverReceivedAt` só para auditoria.
- Autorização no backend: lançar eventos = `TIMEKEEPER` ou `ORGANIZER`.
- O motor de regras continua puro; a regra da largada (qual `HEAT_START` vale) mora nele, com testes.

## 4. Abordagens consideradas

| Abordagem | Troca | Decisão |
|---|---|---|
| **A. Outbox no IndexedDB (Dexie) + `POST` de lotes + `GET` incremental** | Simples, testável, encaixa no modelo append-only e no `TimingOutbox` existente | **Escolhida** |
| B. Sincronizar pela conexão WebSocket | Reaproveitaria a fase 6, mas ainda não existe; reconexão e confirmação por mensagem são mais frágeis que um `POST` com resposta | Descartada |
| C. Banco com sincronização pronta (PouchDB/RxDB) | Troca o modelo append-only por documentos replicados; pesado para o bundle de pista | Descartada |

Largada: o desenvolvedor escolheu **toque na tela de pista** (evento `HEAT_START`, offline) em vez de marcar no
painel do organizador, que exigiria internet e alguém no painel na hora.

## 5. Desenho

### 5.1 Modelo de dados (migration nova)

`TimingEvent` (`timing_events`), append-only:

| Campo | Tipo | Observação |
|---|---|---|
| `id` | uuid PK | gerado no aparelho |
| `heatId` | uuid FK → heats | |
| `registrationId` | uuid FK → registrations, nulo | nulo em `HEAT_START` e `FINISH_FLAG`, e em passagem de piloto fora da lista não identificado (§5.7) |
| `type` | enum `LAP_PASS, PENALTY, DSQ, UNDO, FINISH_FLAG, HEAT_START` | |
| `deviceTimestamp` | timestamptz(3) | horário do toque já corrigido pelo offset (§5.4) |
| `serverReceivedAt` | timestamptz(3) default now() | |
| `source` | enum `MANUAL, TRANSPONDER` | |
| `deviceId` | text | id do aparelho |
| `createdById` | uuid FK → users | capturado **no toque** (usuário logado no aparelho); o servidor só aceita se for igual ao da sessão que envia (§5.6) |
| `payload` | jsonb | `penaltyMs`, `undoneEventId`, `reason`, `raceNumber` (piloto fora da lista), `configVersionIds` (em `HEAT_START`) |

- Índices: `(heat_id, device_timestamp)`, `(heat_id, server_received_at)` para a leitura incremental.
- **Trava no banco:** trigger que rejeita `UPDATE` e `DELETE` em `timing_events` (cascata de exclusão da bateria
  também fica bloqueada quando houver eventos: excluir bateria com cronometragem retorna 409 na API).
- `CHECK`s no estilo das migrations existentes: `registration_id` nulo só em tipo de bateria ou com
  `payload.raceNumber`; `penaltyMs > 0` em `PENALTY`; `undoneEventId` presente em `UNDO`.

### 5.2 Motor de regras (`packages/rules-engine`)

- `TimingEventType` ganha `HEAT_START`. `computeHeatResult` ignora esse tipo na contagem de voltas.
- Função pura nova `heatStart(events): { startedAt: number; startEventId: string; extraStarts: string[] } | null`:
  entre os `HEAT_START` **não desfeitos**, vale o de menor `deviceTimestamp` (empate: menor `id`); os demais vêm em
  `extraStarts` para a tela avisar. Testes: nenhum, um, dois aparelhos, largada desfeita, empate.
- Passagens com `deviceTimestamp` anterior à largada efetiva são ignoradas (teste).
- Os tipos `TimingEvent*` e o schema Zod de entrada migram para `packages/shared` (o comentário em `timing.model.ts`
  já previa isso); o motor continua sem depender de Zod.

### 5.3 API

| Rota | Perfil | O que faz |
|---|---|---|
| `GET /timekeeping/heats` | TIMEKEEPER, ORGANIZER | Baterias de eventos publicados (não encerrados/cancelados) a partir de hoje, com evento, categorias, horário e status |
| `GET /timekeeping/heats/:heatId` | idem | **Pacote offline** da bateria: dados da bateria, pilotos do **grid gerado** (nº, nome, `registrationId`, `categoryId`; sem dados pessoais além do nome), config da prova de cada categoria (id e conteúdo da versão vigente), `serverNow`. Bateria sem grid → 409 `GRID_PENDING` |
| `POST /timekeeping/heats/:heatId/events` | idem | Recebe lote (máx. 200), valida com Zod, `INSERT … ON CONFLICT (id) DO NOTHING`. Responde `{ accepted: id[], rejected: {id, code}[], serverNow }` |
| `GET /timekeeping/heats/:heatId/events?since=<cursor>` | idem | Eventos da bateria recebidos depois do cursor (por `serverReceivedAt`, desempate por `id`), para mesclar aparelhos. Devolve `nextCursor` e `serverNow` |

Regras do `POST`:
- `id` já existente → conta como **aceito** (idempotência), mesmo que venha de novo.
- Evento cujo `heatId` não bate com a rota, piloto fora da bateria ou payload inválido → `rejected` com código. O
  aparelho mantém esses eventos marcados como "recusados" e visíveis (nunca apaga em silêncio).
- `createdById` do evento diferente do usuário da sessão → **não grava** e responde `rejected` com
  `WRONG_USER`; o aparelho mantém o evento **pendente** (não recusado) até aquele usuário entrar de novo (§5.6).
- **Status da bateria derivado dos eventos**, na mesma transação do insert, sempre com linha no `AuditLog`:
  `HEAT_START` efetivo → `IN_PROGRESS` (isso já congela as regras pelo `rules.service`); `FINISH_FLAG` efetivo →
  `FINISHED`; desfazer volta o status anterior (largada desfeita sem passagens → `SCHEDULED`). Bateria `FINISHED`
  **continua aceitando eventos** (pilotos completando a última volta, aparelho que sincroniza depois).
- **Versão das regras na largada:** o `HEAT_START` leva `configVersionIds` (as versões que o aparelho baixou). Se
  alguma for diferente da versão vigente no servidor, a API registra aviso no `AuditLog` e responde com aviso;
  a fase 6 calcula o resultado com a versão citada no `HEAT_START`.
- **Piloto fora da lista** (`registrationId` nulo + `payload.raceNumber`): o servidor procura a inscrição com esse
  número nas categorias da bateria. Achou → grava já com `registrationId` preenchido. Não achou → grava sem
  `registrationId` e o evento aparece como **"passagem não identificada"** (a vinculação manual, auditada, fica para
  a fase 6). Nunca recusa por isso.
- Bateria `CANCELED` ou evento cancelado: o servidor **ainda grava** os eventos (nunca perder) e responde com aviso.
- Quem pode lançar: qualquer `TIMEKEEPER` ou `ORGANIZER` em qualquer bateria (single-tenant, equipe pequena; sem
  escala de cronometristas por bateria nesta fase).
- Rate limit generoso por sessão; tamanho máximo do corpo.

### 5.4 Relógio do aparelho

- Em cada resposta da API de cronometragem vem `serverNow`. O aparelho calcula
  `offset = serverNow − (envio + recebimento) / 2` e guarda o offset da resposta com **menor ida e volta** das
  últimas medições (persistido no IndexedDB).
- Horário do toque = `performance.timeOrigin + performance.now() + offset`, arredondado para ms inteiro.
  Offline usa o último offset conhecido (ou 0, sinalizado como "relógio não sincronizado" no cabeçalho).

### 5.5 Front: escolha da bateria e preparo offline

- `/cronometragem` vira a **lista de baterias** (`GET /timekeeping/heats`). Ao abrir online, o app **baixa o pacote
  offline de todas as baterias listadas** e guarda no IndexedDB, com o horário do último download. Cada bateria mostra
  "Pronta para offline" ou "Sem dados offline".
- `/cronometragem/:heatId` abre a tela de pista a partir do IndexedDB (não espera a rede). Se online, atualiza o
  pacote em segundo plano.
- Offline, a lista mostra só as baterias já baixadas.

### 5.6 Front: fila local e sincronização

Banco Dexie `mxpro-timing` (service em `features/timekeeping`, não `root`, para o Dexie ficar no bundle da pista):

- `events` (chave `id`): o evento + `syncState: 'PENDING' | 'SYNCED' | 'REJECTED'` + `origin: 'LOCAL' | 'REMOTE'`.
- `heats` (chave `heatId`): pacote offline.
- `meta`: `deviceId` (gerado uma vez), offset do relógio, cursor de leitura por bateria.

Fluxo do toque (`TimingSession.append`): monta o evento → **`await` gravação no Dexie** → atualiza o signal.
Se a gravação falhar (cota, modo privado), a tela mostra erro vermelho fixo "Não foi possível salvar no aparelho" e
**não** finge que registrou. A gravação no IndexedDB leva poucos ms; não há confirmação extra para o usuário.

Laço de sincronização (`TimingOutbox`, mantendo `pendingCount` e `online` que a tela já lê):
- dispara ao gravar evento, ao voltar `online`, e a cada 5 s enquanto houver pendentes ou a tela estiver aberta;
- envia pendentes em ordem de `deviceTimestamp`, lotes de até 50, um lote por vez;
- marca `SYNCED`/`REJECTED` conforme a resposta; falha de rede/5xx = considera offline e tenta de novo com espera
  crescente (máx. 30 s);
- depois do envio, faz o `GET ?since=` e grava os eventos de outros aparelhos com `origin: 'REMOTE'`;
- `ConnectivityService.online` passa a combinar o navegador com o resultado da última chamada (falha = offline).

Identidade offline: o `SessionService` já guarda o último usuário confirmado no aparelho e abre com ele sem
internet; esta fase garante (com teste) que **recarregar a tela de pista offline não manda para o login**. Cada
evento grava o `createdById` de quem tocou. Se outro usuário entrar no aparelho, eventos pendentes de outra pessoa
ficam na fila com o aviso "N lançamentos aguardando <nome> entrar para sincronizar"; nunca sobem em nome de outro.
A sessão (12 h, renovada a cada sincronização) não muda nesta fase.

Sessão expirada (401) com pendentes: a fila **fica intacta**; o cabeçalho mostra "Entre de novo para sincronizar"
com link para o login, que volta para a bateria. O logout é bloqueado (com aviso) enquanto houver pendentes.

Persistência: `navigator.storage.persist()` ao abrir a primeira bateria; aviso `beforeunload` só se houver pendentes.

### 5.7 Front: tela de pista

- **Lista de pilotos:** os do grid gerado (pagos). Bateria sem grid aparece como "grid pendente" e não abre.
- **Largada:** antes do `HEAT_START`, o lugar do relógio mostra um botão grande **LARGADA**; os cartões ficam
  desabilitados. Tocar grava `HEAT_START` e o relógio começa. "Desfazer última" desfaz a largada enquanto não houver
  passagens. Se chegar `HEAT_START` de outro aparelho, vale a regra do motor (§5.2) e, se houver divergência, aviso
  âmbar "Largada também registrada em outro aparelho (diferença de X s)".
- **Mescla de aparelhos:** passagens remotas entram nos cartões e em "Últimas passagens". "Desfazer última" só
  desfaz ações **deste** aparelho; ações remotas podem ser desfeitas pelo "Desfazer" do aviso de duplicata.
- **Duplicata provável:** duas passagens do mesmo piloto vindas de aparelhos diferentes com menos de `minLapMs` entre
  elas → mesmo aviso âmbar do ADR 0001 ("REPETIDO?"), com Desfazer. Nada é apagado automaticamente.
- **Piloto fora da lista:** botão no rodapé de ações. Abre um teclado numérico grande; o cronometrista digita o nº
  e o app cria um cartão provisório "#NN (fora da lista)" que funciona como os outros (passagem, penalidade,
  desclassificar, desfazer). Se o nº existir na lista, o app abre o cartão existente em vez de criar outro. Os
  eventos vão com `registrationId` nulo e `payload.raceNumber`; quando o servidor identifica o piloto, a mescla
  (§5.6) traz o nome no próximo `GET`. Volta mínima e penalidade usam a primeira categoria da bateria.
- **Multicategoria:** cada piloto usa `minLapMs` e `defaultPenaltyMs` da sua categoria. O relógio e "restantes + N
  voltas" usam a regra de término da primeira categoria da bateria; se as categorias tiverem regras de término
  diferentes, o cabeçalho avisa.
- Eventos `REJECTED` aparecem num contador vermelho no cabeçalho, com a lista e o motivo.

### 5.8 PWA

`ng add @angular/pwa`: manifest com nome e cores do branding padrão, precache do shell e dos bundles lazy da
cronometragem (`installMode: prefetch`), API **fora** do cache do service worker (os dados offline vêm do Dexie,
não do cache HTTP). Ícones provisórios até o contratante enviar a identidade visual. Aviso discreto quando houver
versão nova do app, **sem** recarregar sozinho durante uma bateria.

### 5.9 Auditoria

- Todo evento já carrega quem (`createdById` da sessão), quando (`deviceTimestamp`, `serverReceivedAt`) e onde
  (`deviceId`). `UNDO` e `DSQ` levam o motivo automático do ADR 0001.
- Mudanças de status da bateria provocadas pela largada vão para o `AuditLog` existente.
- Um ADR novo (0006) registra: `HEAT_START` na tela de pista, regra da largada mais cedo, mescla de aparelhos e o
  comportamento da API com bateria encerrada.

## 6. Testes

- **rules-engine (Vitest):** `heatStart` e passagens antes da largada (casos do §5.2).
- **API (Vitest + banco de teste):** idempotência (mesmo lote 2×), lote fora de ordem, perfis (piloto e secretaria
  recebem 403), rejeições, `WRONG_USER`, piloto fora da lista (identificado e não identificado), transições de
  status (largada, bandeirada, desfazer) com auditoria, aviso de versão de regras diferente, leitura incremental com cursor, trigger que
  bloqueia `UPDATE`/`DELETE`.
- **Web (Vitest + `fake-indexeddb`):** recarregar offline não vai para o login, eventos de outro usuário ficam
  pendentes, piloto fora da lista, gravar antes de exibir, recarregar mantém eventos e pendentes, lote enviado e
  marcado, 401 preserva a fila, mescla remota e aviso de duplicata, largada.
- **Roteiro manual** (no README): bateria inteira em modo avião no tablet, com recarga no meio.

## 7. Ordem de entrega (fatias verticais)

1. Motor: `HEAT_START` + `heatStart` + tipos em `shared`.
2. Banco + API de envio/leitura + pacote offline + lista de baterias.
3. Dexie + `TimingSession` gravando antes de exibir + `TimingOutbox` real + `deviceId` + relógio.
4. Tela de escolha de bateria + largada na tela de pista + mescla e duplicatas.
5. PWA (service worker, manifest), roteiro manual, ADR 0006, README.

## 8. Decisões tomadas no design (podem ser revistas)

Decididas pelo desenvolvedor: largada na tela de pista; botão "Piloto fora da lista"; mescla de aparelhos com
duplicata sinalizada; correções pós-bateria na fase 6.

Decididas pelo assistente (confira): bandeirada põe a bateria em `FINISHED` automaticamente; `HEAT_START` leva a
versão das regras usada; autor do evento é quem tocou e nunca sobe em nome de outro; qualquer cronometrista lança em
qualquer bateria; bateria sem grid não abre na pista; sessão de 12 h mantida.

## 9. Deixado para quem implementa

Nomes internos, formato exato dos códigos de erro (seguindo `{ code, message, details? }`), layout da lista de
baterias (seguindo o visual do PDF de escopo), intervalo exato dos timers, como o mock atual é aposentado (pode
virar seed de testes).
