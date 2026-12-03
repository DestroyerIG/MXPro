# Fase 6b — Resultado oficial (design)

- **Data:** 2026-12-02
- **Status:** aguardando aprovação
- **Base:**
  - CLAUDE.md §2 (princípios 2, 3, 4, 6 e 7), §4.4, §5.1, §5.2 (`ResultSnapshot`) e §5.7 (LGPD);
  - ADR 0001 (correções na pista), ADR 0003 (regras do motocross), ADR 0006 (cronometragem offline) e ADR 0007 (ao vivo por SSE);
  - spec da fase 5, §5.3 ("piloto fora da lista": a vinculação manual auditada fica para a fase 6);
  - spec da 6a, §2 (não objetivos que passam para a 6b).
- **Decisões do usuário nesta conversa:**
  - oficializar **por categoria no dia**;
  - oficial pode ser **reaberto com motivo**, gerando nova revisão;
  - não há prazo de recurso;
  - **PDF público** na página ao vivo e **planilha só no painel**;
  - os **motivos das penalidades aparecem no PDF público**;
  - o PDF é gerado com **`pdfmake`**.

## 1. Intenção

A 6a mostra a classificação ao vivo, sempre "Provisório". Falta o passo que encerra a prova de verdade. O organizador
revisa o resultado de uma categoria no dia, resolve o que ficou pendente na pista e **oficializa**. A partir daí:
- o resultado fica **congelado**;
- o público vê "Oficial" e baixa o PDF;
- o organizador baixa a planilha.

Pendências que precisam ser resolvidas antes de oficializar:
- passagens de piloto "fora da lista" que o servidor não identificou;
- penalidades e desclassificações decididas depois da bateria.

**Por quê:** o resultado oficial é o documento que pilotos, equipes e a federação usam. Ele não pode mudar sozinho, e
toda mudança depois dele precisa ficar registrada. Também é a base da fase 7, em que o campeonato soma os oficiais de
cada etapa.

**Sucesso:** numa etapa do seed, o organizador corre as baterias da MX2 no sábado e depois:
1. vincula uma passagem "fora da lista" ao piloto certo;
2. aplica +10 s a um piloto, com motivo;
3. oficializa.

O resultado da oficialização:
- o celular do público passa a mostrar "Oficial · Revisão 1" em segundos;
- o PDF baixado mostra as mesmas posições da tela;
- uma passagem que chega depois, de um aparelho que estava offline, **não** muda o oficial. O painel avisa do evento
  novo.

Se o organizador reabre com motivo, corrige e oficializa de novo, surge a "Revisão 2". A revisão 1 continua guardada.

## 2. Objetivos, não objetivos e antiobjetivos

**Objetivos**
1. **Vincular passagens não identificadas:**
   - uma passagem "fora da lista" sem inscrição pode ser ligada a uma inscrição da bateria ou descartada;
   - as duas ações exigem motivo, são auditadas e são feitas por um evento compensatório, nunca por edição.
2. **Correções do organizador depois da bateria:** penalidade em tempo, desclassificação e desfazer um evento
   específico, sempre com motivo obrigatório e feitas no painel.
3. **Oficializar categoria no dia:**
   - grava um registro congelado do resultado: as baterias da categoria naquele dia mais a geral do dia;
   - o registro tem número de revisão, quem oficializou, quando e as versões de regras usadas.
4. **Reabrir com motivo:** a categoria no dia volta a ser provisória; oficializar de novo cria a revisão seguinte.
5. **PDF** (público) e **planilha `.xlsx`** (organizador), gerados no servidor a partir do registro congelado, com a
   identidade visual configurada.
6. **Ao vivo reflete o oficial:**
   - a página pública mostra "Oficial · Revisão N" e o link do PDF;
   - quando a categoria no dia está oficial, a página exibe os **dados congelados**, não o cálculo ao vivo, para que a
     tela e o PDF nunca divirjam.
7. **Pendências da 6a que encostam nesta fase** (§8).

**Não objetivos (fases seguintes)**
- Pontuação de campeonato, descarte e ranking (fase 7). A 6b só deixa o oficial pronto para ser somado.
- Prazo de recurso, protesto formal dentro do sistema, assinatura digital do PDF e envio por e-mail.
- Resultado oficial de Enduro, Cross Country e Supercross (fase 8). A 6b cobre o motocross, que é o que o motor calcula
  hoje.
- Corrigir o **horário** de uma passagem (mover um tempo). As correções desta fase são penalidade, desclassificação,
  desfazer e vincular.
- Telão com selo "Oficial". O telão segue a bateria no ar e continua ao vivo.

**Antiobjetivos (seria um fracasso mesmo funcionando)**
- O oficial mudar sem uma nova revisão. Isso inclui o caso de um evento atrasado alterar o que já foi oficializado.
- Uma passagem sumir do resultado oficial sem que alguém tenha decidido isso com motivo, por exemplo uma passagem
  não identificada ignorada sem aviso.
- PDF e tela mostrarem posições diferentes para a mesma revisão.
- Dado pessoal (CPF, telefone, e-mail, data de nascimento) no PDF, na rota pública ou no payload do stream.
- Apagar ou editar um `TimingEvent`, ou um registro oficial antigo.

## 3. Restrições

- **Eventos imutáveis:**
  - vincular, descartar, penalizar, desclassificar e desfazer são **novos** `TimingEvent`;
  - registros oficiais nunca são atualizados no conteúdo; reabrir só marca a revisão como reaberta, com quem, quando
    e o motivo.
- **Cálculo único:**
  - o oficial é calculado pelas **mesmas funções** do ao vivo (`computeLiveHeat`/`computeLiveDay` e o motor de
    regras), com as versões de regras citadas no `HEAT_START`;
  - nada de cálculo paralelo para o PDF.
- **Motor de regras puro:**
  - a resolução de vínculos (qual inscrição vale para cada passagem) é uma função pura no `rules-engine`, testada;
  - a API só busca os dados e chama o motor.
- **Inteiros:** tempos em ms inteiros; a formatação (`1:12.431`) só na geração do PDF, da planilha e da tela.
- **Permissão:** só o `ORGANIZER` vincula, descarta, corrige, oficializa e reabre, conferido no backend. A
  `SECRETARY` e o `TIMEKEEPER` não veem a área de Resultados nesta fase.
- **LGPD:**
  - o PDF e as rotas públicas mostram só número, nome conforme `Settings.publicNameDisplay`, equipe e os dados de prova;
  - a planilha (só para o organizador) mostra o nome completo e a moto, sem CPF, telefone ou e-mail.
- **Bundle público:** a página ao vivo continua com `import type` apenas de `@mxpro/shared`, sem zod.
- **Máquina e servidor modestos:**
  - `pdfmake` e `exceljs` só na API, nada de Chrome invisível;
  - a geração é sob demanda, com cache em memória por revisão.

## 4. Abordagens consideradas

**Geração do PDF** (escolha do usuário: A)
- **A. `pdfmake`:**
  - documento descrito como dados, com tabelas que quebram de página e repetem o cabeçalho;
  - JavaScript puro e leve.
- **B. Puppeteer:**
  - HTML/CSS "impresso" por um Chrome invisível;
  - dá liberdade de layout, mas custa 300 MB ou mais no servidor e é frágil de instalar.
- **C. `pdfkit`:** leve, mas exige desenhar tabelas e quebras de página à mão.

**O que se congela** (proposta aceita na conversa)
- **Escolhido:** gravar o **resultado calculado completo** (JSON) por revisão e gerar o PDF e a planilha na hora a
  partir dele. O mesmo registro sempre gera o mesmo conteúdo, sem armazenamento de arquivos.
- **Descartado:**
  - guardar só o "corte" de eventos e recalcular: o oficial passaria a depender do código do motor no dia do
    download;
  - guardar os bytes do PDF: exige armazenamento de arquivos e não serve à tela.

**Granularidade** (escolha do usuário: B)
- **Escolhido:** categoria no dia.
- **Descartado:**
  - por bateria: muitos cliques;
  - o evento inteiro de uma vez: o resultado da manhã só sairia à noite.

## 5. Desenho

### 5.1 "Categoria no dia"

A chave é `(eventCategoryId, day)`.
- `day` é a data `YYYY-MM-DD` no fuso do evento, pelo mesmo `eventDayKey` da 6a.
- As baterias de uma categoria no dia são as que incluem a categoria (`HeatCategory`) e cujo dia, derivado como na
  `computeLiveDay`, é aquele.
- Bateria mista (várias categorias): cada categoria oficializa **a sua parte**, e o resultado por categoria já é
  calculado separado desde a 6a.

O estado é derivado, não é coluna:
- `PENDING`:
  - alguma bateria da categoria no dia não está `FINISHED` nem `CANCELED`; ou
  - não há nenhuma bateria `FINISHED`.
- `READY`: todas as baterias estão encerradas ou canceladas, com pelo menos uma encerrada, e a revisão atual não
  existe ou foi reaberta.
- `OFFICIAL`: a última revisão existe e não foi reaberta.

Para oficializar, a categoria precisa estar em `READY` e **sem passagens não identificadas pendentes** nas baterias.
São consideradas as passagens "fora da lista" cujo `raceNumber` não foi vinculado nem descartado. Se houver alguma,
a API responde 409 `UNRESOLVED_PASSES`, com a lista.

**Minha decisão:** a passagem não identificada bloqueia todas as categorias da bateria mista, porque não se sabe a
qual categoria ela pertence.

### 5.2 Vincular e descartar passagens "fora da lista"

**Novo tipo `LINK`** em `TimingEventType`:
- campos: `registrationId` = inscrição escolhida; `payload` = `{ linkedEventIds: uuid[], reason }`;
- `source = MANUAL`, `deviceId = "painel"`, `createdById` = organizador;
- `deviceTimestamp` = agora (só para ordenar a auditoria, não entra no tempo de volta).

**A ação na tela** é por número:
- "Vincular #NN desta bateria a [inscrição]" liga **todos** os eventos não identificados com aquele `raceNumber`
  naquela bateria, sejam passagens, penalidades ou desclassificações, num único `LINK`.
- A inscrição precisa ser de uma categoria da bateria. Caso contrário, 422.

**Descartar #NN:** um `UNDO` com motivo para cada evento do grupo, ou um único `UNDO` com `undoneEventIds`. O
construtor escolhe; o motor já entende `UNDO`.

**Motor (`rules-engine`):**
- nova função pura `resolveTimingEvents(events)`;
- para cada `LINK` válido (que não foi desfeito), atribui o `registrationId` aos eventos referenciados;
- ela roda antes de `computeHeatResult`;
- `LINK` desfeito por `UNDO` volta a deixar a passagem não identificada;
- dois `LINK`s para o mesmo evento: vale o último por `deviceTimestamp` e depois pelo `id`;
- testes cobrem vínculo, vínculo desfeito, vínculo duplicado e passagem vinculada abaixo da volta mínima (a regra
  continua valendo).

**Bloqueio (minha decisão):**
- vincular a uma inscrição cuja categoria já está `OFFICIAL` naquele dia responde 409 `CATEGORY_DAY_OFFICIAL`; é
  preciso reabrir antes;
- descartar é sempre permitido, porque não muda nenhum resultado oficial; só tira a pendência.

**Auditoria:** `AuditLog` com `entityType = "timing_event"`, `action = "unidentified.link"` ou
`"unidentified.discard"`, `before`/`after` e o motivo.

### 5.3 Correções do organizador depois da bateria

Na tela de revisão (§6), cada piloto tem as ações:
- **"+ Penalidade":** pede o tempo em `m:ss` ou em segundos, convertido para ms, e o motivo;
- **"Desclassificar":** pede o motivo;
- **"Desfazer…":** lista os eventos do piloto naquela bateria e pede o motivo.

Viram `PENALTY`, `DSQ` e `UNDO` normais, com `payload.reason` obrigatório (mínimo de 5 caracteres),
`deviceId = "painel"` e `source = MANUAL`.

**Bloqueio:** se a categoria do piloto já está `OFFICIAL` naquele dia, a API responde 409 `CATEGORY_DAY_OFFICIAL`. É
preciso reabrir antes.

O formulário avisa, abaixo do campo de motivo: "Este motivo aparece no PDF público." (minha decisão; os motivos no PDF
são decisão do usuário).

O motor já trata `PENALTY` e `DSQ` sem olhar o horário: só `LAP_PASS` é filtrada por largada e bandeirada. Por isso,
uma correção feita dias depois, com `deviceTimestamp` = agora, funciona sem mudar o motor.

Esses eventos entram pelo **mesmo serviço** de eventos da pista (idempotente por `id` gerado no cliente). Assim
publicam no barramento da 6a, e o ao vivo atualiza.

Auditoria: `AuditLog` com `action = "correction.penalty"`, `"correction.dsq"` ou `"correction.undo"`, motivo e
resultado antes/depois do piloto (posição e tempo total).

### 5.4 Oficializar e reabrir

**Nova tabela `OfficialResult`:**

| campo | tipo | nota |
|---|---|---|
| `id` | uuid | |
| `eventId` | uuid FK | |
| `eventCategoryId` | uuid FK | |
| `day` | text `YYYY-MM-DD` | fuso do evento |
| `revision` | int | 1, 2, 3… por `(eventCategoryId, day)` |
| `officializedAt`, `officializedById` | | |
| `reopenedAt`, `reopenedById`, `reopenReason` | nulos | preenchidos só ao reabrir |
| `lastEventReceivedAt`, `eventCount` | | o "corte": até onde os eventos daquelas baterias foram considerados |
| `snapshot` | jsonb | versionado: `schemaVersion: 1` |

Índices: unique em `(eventCategoryId, day, revision)` e índice em `(eventId, day)`.

**`snapshot` (dados de prova congelados):**
- evento (nome, data), categoria (nome) e dia;
- baterias em ordem, cada uma com o resultado da categoria: linhas com posição, nº, **nome completo**, equipe,
  voltas, tempo total, melhor volta, diferença, pontos e status (os mesmos do motor: `CLASSIFIED`, `NOT_CLASSIFIED`, `DNS`, `DSQ`);
- geral do dia: linhas com pontos por bateria e total, já com o desempate;
- lista de penalidades, desclassificações e descartes **com motivo**, de que bateria, de que piloto e de quanto;
- `configVersionIds` por bateria.

O nome completo é congelado, e a forma pública (iniciais) é aplicada **na saída**, pela configuração vigente.

**Oficializar** (`POST`), numa transação:
1. confere `READY` e a ausência de não identificadas;
2. calcula com as funções da 6a;
3. grava a revisão `max + 1`;
4. grava o `AuditLog` `official.publish`;
5. publica no barramento uma mensagem `official` `{ eventCategoryId, day }`.

Duas oficializações ao mesmo tempo: o unique de revisão garante que só uma vence; a outra recebe 409.

**Reabrir** (`POST` com motivo de pelo menos 10 caracteres):
- preenche `reopenedAt`, `reopenedById` e `reopenReason` da revisão atual;
- grava o `AuditLog` `official.reopen`;
- publica `official`.

A categoria volta a `READY` (ou `PENDING`), e o ao vivo volta a "Provisório".

**O corte (minha decisão):** conta os `TimingEvent`s das baterias da categoria no dia que **afetam esta categoria**:
- os da bateria toda (`HEAT_START`, `FINISH_FLAG`);
- os de inscrições desta categoria, incluindo os que passaram a valer por `LINK`;
- os não identificados.

Eventos de pilotos de outra categoria numa bateria mista não entram, para não gerar aviso falso.

**Evento que chega depois de oficializado:**
- a pista nunca perde, então o evento é gravado e o ao vivo calcula, mas o oficial **não muda**;
- o painel compara o `lastEventReceivedAt`/`eventCount` da revisão com os eventos atuais das baterias e mostra "N
  eventos chegaram depois da oficialização", com o botão Reabrir;
- a rota pública continua servindo o congelado;
- vale para qualquer evento que entre no corte: volta atrasada, nova passagem não identificada ou correção.

**Baterias mudadas depois de oficializado (minha decisão):** não bloqueio a edição de baterias. O painel compara as
baterias do `snapshot` com as baterias atuais da categoria no dia e mostra o aviso "As baterias deste dia mudaram
depois da oficialização" com o botão Reabrir. Isso cobre bateria criada, cancelada ou com status alterado.

### 5.5 Ao vivo com o oficial

- O DTO da geral do dia (`LiveDayDto`) ganha `official: { revision, officializedAt } | null`.
- Quando `OFFICIAL`, a rota do dia **serve o congelado** com o nome aplicado conforme `publicNameDisplay`, e
  `provisional` fica `false`.
- O resumo do evento ganha, por categoria e dia, o status oficial (`revision`), para a página saber exibir o selo e o
  link do PDF.
- Na página pública, na aba da categoria:
  - o selo "Oficial · Revisão N" substitui "Provisório";
  - um link "Baixar resultado oficial (PDF)" aparece;
  - as baterias daquele dia mostram o resultado congelado da categoria.
- **Minha decisão:** a tabela de uma bateria mista mostra o congelado só na aba da categoria oficial.
- Stream: novo tipo de mensagem `official` `{ eventCategoryId, day }`. Os clientes recarregam o resumo e a geral do
  dia. No modo reserva, o resumo periódico de 60 s da 6a já cobre.

### 5.6 PDF e planilha

**Rotas:**
- **Pública:**
  - `GET /api/public/live/events/:eventId/official/:eventCategoryId/:day.pdf`;
  - serve só a revisão **vigente** (não reaberta), com 404 se não houver;
  - nome do arquivo: `resultado-<evento>-<categoria>-<dia>-rev<N>.pdf`;
  - `Cache-Control` curto, porque a revisão vigente pode mudar.
- **Organizador:**
  - `GET /api/events/:id/official-results/:officialResultId.pdf` e `.xlsx`, para qualquer revisão, inclusive as
    reabertas;
  - o PDF de uma revisão reaberta traz a marca d'água "SUBSTITUÍDO PELA REVISÃO N+1", ou "REABERTO" enquanto não há
    a seguinte.

**PDF (`pdfmake`, A4):**
- **Página:** retrato; paisagem quando a geral do dia tiver mais de 5 baterias (minha decisão).
- **Cabeçalho:**
  - faixa na `primaryColor`;
  - logo (`logoUrl`) ou `brandName`;
  - nome do evento e "RESULTADO OFICIAL";
  - categoria, dia, "Revisão N" e "Oficializado em dd/mm/aaaa hh:mm" no fuso do evento.
- **Corpo:**
  - uma seção por bateria: POS, Nº, PILOTO, EQUIPE, VOLTAS, TOTAL, MELHOR, DIF., PTS;
  - a seção "Geral do dia": POS, Nº, PILOTO, EQUIPE, B1…Bn, TOTAL;
  - a seção "Penalidades e desclassificações", com os motivos.
- **Rodapé:** página X de Y e "Gerado por <brandName>".
- **Logo:**
  - buscado pela API com timeout de 3 s, limite de 1 MB e apenas PNG/JPEG/SVG;
  - se falhar, sai só o texto, e o PDF não falha.
- **Fonte:** embutida (Roboto, que vem com o pdfmake), com acentos do pt-BR.

**Planilha (`exceljs`):**
- uma aba por bateria e uma aba "Geral do dia", mais uma aba "Penalidades";
- números como números: tempos em ms numa coluna oculta e a coluna formatada ao lado, pontos como inteiros;
- nome completo e moto.

**Cache:** o arquivo gerado fica em memória (LRU pequeno) pela chave `(officialResultId, formato, versão de
branding)`. É sempre recalculável.

### 5.7 RBAC e validação

- Todas as rotas novas usam Zod e checam `ORGANIZER`.
- As rotas públicas só leem, valida-se o `day` e `eventCategoryId` precisa pertencer ao evento.
- Os erros seguem o formato `{ code, message }` em pt-BR: `UNRESOLVED_PASSES`, `CATEGORY_DAY_NOT_READY`,
  `CATEGORY_DAY_OFFICIAL`, `NOT_OFFICIAL`, `REASON_REQUIRED`.

## 6. Telas do organizador

`/painel/resultados` (o item do menu já existe e ainda é um espaço reservado):
- **Lista:**
  - escolhe evento e dia;
  - uma linha por categoria com o estado, quantas baterias estão encerradas, o selo de "não identificadas: N" e os
    botões **Revisar**, **PDF**, **Planilha** e **Reabrir**, conforme o estado.
- **Revisão de uma categoria no dia:**
  - `/painel/resultados/:eventId/:eventCategoryId/:day`;
  - resultado de cada bateria, calculado ao vivo, com as ações por piloto (§5.3);
  - um quadro "Passagens não identificadas" (nº, bateria, quantos eventos, horários) com **Vincular a…** (busca por
    nº ou nome entre as inscrições da bateria) e **Descartar**;
  - a geral do dia;
  - um aviso de eventos depois da oficialização;
  - o histórico de revisões, com quem, quando, o motivo da reabertura e os downloads;
  - o botão **Oficializar**, com uma confirmação que resume as posições do pódio e as pendências. Aqui confirmação é
    adequada, porque não é a tela de pista.
- Visual seguindo o PDF de escopo e os componentes de `shared/` já usados no painel.

## 7. Testes

- **rules-engine:** `resolveTimingEvents`, com vínculo, desfeito, duplicado, misto com penalidade e passagem
  vinculada abaixo da volta mínima.
- **API (integração com Postgres):**
  - vincular e descartar, incluindo inscrição de outra categoria (422) e `ORGANIZER` contra outros perfis (403);
  - correções com e sem motivo;
  - oficializar `PENDING` (409), com não identificadas (409), duas vezes ao mesmo tempo (uma vence) e o conteúdo do
    snapshot igual ao `computeLiveDay`;
  - reabrir sem motivo (422) e reabrir/oficializar gerando a revisão 2;
  - evento atrasado não muda o oficial e aparece na contagem;
  - rota pública serve só a vigente, com 404 depois de reabrir;
  - nenhuma rota pública ou PDF com CPF, e-mail ou telefone;
  - `publicNameDisplay = INITIALS` aplicado ao PDF e à rota do dia.
- **PDF:**
  - gera um buffer válido (`%PDF-`);
  - o texto extraído contém as posições e os motivos;
  - logo inacessível não quebra.
- **Planilha:** reaberta com `exceljs`, tem as abas e os valores esperados.
- **Web:**
  - tela de revisão (ações, bloqueios e pendências);
  - lista;
  - página pública com selo, link do PDF e troca por `official` no stream.
- **Evento atrasado nos testes automatizados:** basta enviar os eventos direto à API pela rota de lotes da pista; a
  fila offline já é testada na fase 5.
- **Manual (Chrome real, como na 6a):** o roteiro do "Sucesso" do §1, no README.

## 8. Pendências da 6a incluídas (decisão minha)

| Pendência | Por que entra agora | O que fazer |
|---|---|---|
| **N4:** no modo reserva, correção em bateria encerrada e fora do ar não é buscada | a 6b cria justamente correções em baterias encerradas | o resumo do evento passa a trazer uma versão por bateria; o polling busca de novo as baterias cuja versão mudou |
| **N2:** a foto inicial do stream falha depois do 200 e o cliente reconecta a cada 3 s para sempre | robustez barata | o servidor manda `event: error` e fecha; o cliente conta isso como erro e cai para o polling pela regra dos 3 erros |
| **N3:** limite de 300/min por IP com o público no mesmo Wi-Fi | precisa estar resolvido antes de uma prova real | limite das rotas públicas configurável por variável de ambiente (`PUBLIC_RATE_LIMIT_PER_MIN`, padrão 300), documentado no README |
| Textos da página pública | pequenos, e a página está sendo mexida | falha no `/current` mostra erro de conexão; erro da geral do dia mostra aviso e tenta de novo em 5 s; mostrar "Carregando…" em vez de "Aguarde a próxima bateria" enquanto carrega |

Ficam fora: edição de patrocinador perdida ao trocar de aba, `JSON.parse` sem try e polling sem timeout HTTP. São
pequenos e sem relação com o oficial.

## 9. O que fica para quem constrói

- A forma exata do `snapshot` (respeitando §5.4) e os tipos em `@mxpro/shared`.
- `UNDO` de descarte, um por evento ou um com lista (§5.2).
- O layout fino do PDF dentro do §5.6 e a escolha de componentes do painel.
- Se `resolveTimingEvents` fica num módulo novo do `rules-engine` ou junto da preparação de eventos existente.
- O tamanho do LRU de arquivos.

## 10. Decisões

**Do usuário:**
- categoria no dia;
- reabrir com motivo gera revisão;
- sem prazo de recurso;
- PDF público e planilha só no painel;
- motivos no PDF público;
- `pdfmake`.

**Minhas, aceitas na conversa:**
- congelar o resultado calculado em JSON e gerar os arquivos na hora;
- `LINK` como evento compensatório;
- correções reaproveitam `PENALTY`, `DSQ` e `UNDO` com motivo obrigatório.

**Minhas, sem confirmação (marcadas no texto):**
- não identificada bloqueia todas as categorias da bateria mista;
- congelado só na aba da categoria oficial;
- paisagem acima de 5 baterias;
- telão sem selo oficial;
- pendências da 6a incluídas (§8);
- só `ORGANIZER` na área de Resultados;
- vínculo bloqueado em categoria oficial, descarte sempre permitido;
- o corte conta só os eventos que afetam a categoria;
- baterias mudadas depois de oficializar geram aviso, não bloqueio;
- aviso "Este motivo aparece no PDF público" no formulário.
