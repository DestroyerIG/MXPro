# ADR 0010 — Enduro com tempo digitado e inscrição manual

- **Status:** aceita
- **Data:** 2026-12-04
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 2, 3 e 4), §4.5 e §5.1; ADR 0003 (regras do motocross), ADR 0008 (resultado
    oficial) e ADR 0009 (campeonato).
  - Desenho da fase: `docs/superpowers/specs/2026-12-04-enduro-tempo-manual-design.md`.
  - O contratante cronometra o enduro com um equipamento próprio, fora do sistema. Ele quer usar o MXPro para cadastrar
    os pilotos, digitar o tempo de cada piloto em cada especial e tirar o resultado oficial e o ranking do campeonato.
    Até aqui o motor só aceitava Motocross, o piloto só entrava pela inscrição pública (conta, Pix e webhook) e o
    resultado só nascia dos toques da cronometragem. Esta entrega antecipa parte da fase 8: as especiais (ES). Os
    controles de horário (CH) ficam para depois.

## Abordagens consideradas

- **A — Enduro como modalidade de verdade, com tempos digitados (escolhida).** O motor ganha a config `ENDURO` e uma
  função pura que calcula o dia a partir dos tempos. Os tempos ficam numa tabela própria, append-only. Resultado
  oficial, PDF, planilha e ranking são reaproveitados. Na fase 8 falta só acrescentar o CH.
- **B — Digitar o resultado final pronto (ordem e tempo total).** Mais rápido, mas não confere a soma das especiais,
  contraria a regra de que o resultado é sempre calculado e seria refeito na fase 8. Rejeitada.
- **C — Reusar `TimingEvent` com um tipo `STAGE_TIME`.** O `TimingEvent` exige bateria e o enduro não tem. Forçar uma
  "bateria falsa" por especial misturaria os conceitos e poluiria a cronometragem e o ao vivo. Descartada; a tabela
  própria mantém a mesma disciplina append-only.

## Decisão 1 — Config e cálculo do Enduro

- `raceConfigSchema` vira uma união discriminada por `modality`. A config `ENDURO` tem de 1 a 30 especiais
  `{ key, name }`, a tabela de pontos (mesmas regras do motocross) e o desempate `BEST_SPECIAL` (padrão) ou
  `LAST_SPECIAL`.
- A `key` da especial (`es_` mais 8 caracteres) é estável: gerada ao criar e nunca reaproveitada. O nome tem de 1 a 20
  caracteres, único sem diferenciar maiúsculas; o padrão é ES1, ES2… Os tempos se ligam à especial pela `key`, nunca
  pela posição. Remover ou reordenar especiais não move tempo de uma especial para outra, e o tempo de uma `key` que
  saiu da config fica guardado, mas é ignorado no cálculo.
- `computeEnduroDay` é pura e determinística. Completou quem tem tempo em todas as especiais; o total é a soma em
  milissegundos inteiros, a diferença é para o líder e os pontos vêm da tabela. Quem não tem tempo em alguma especial
  fica **"Não completou"**: abaixo dos que completaram, sem posição e sem pontos, ordenado por especiais feitas, soma
  parcial e nº de largada. Empate persistente divide a posição, como no campeonato.
- **Congelamento:** a config do Enduro fica congelada quando existe **qualquer** tempo digitado na categoria, em
  qualquer dia (no motocross, quando a bateria largou). Daí em diante, mudar gera nova versão com motivo.

## Decisão 2 — Tempos digitados, append-only e auditados

- Tabela `enduro_stage_times` com trigger que recusa `UPDATE` e `DELETE`. O valor vigente é o último registro de cada
  (inscrição, dia, especial). Apagar um tempo é um novo registro com `timeMs` nulo.
- Um tempo vale de 1 s a 24 h. A entrada aceita `ss.mmm`, `m:ss.mmm` e `h:mm:ss.mmm`, com 0 a 3 casas decimais. O
  parser exige segundos com dois dígitos quando há minutos e recusa o que não entende, em vez de gravar um valor
  errado em silêncio.
- Substituir ou apagar um valor existente exige motivo (de 5 a 500 caracteres) e grava `AuditLog`
  (`time.correct`, valor antes e depois). A primeira digitação não é uma correção: fica no próprio registro, com quem
  digitou. Duas pessoas na mesma célula: o último registro vence, os dois ficam guardados, e a segunda gravação conta
  como correção.
- Com o dia oficializado, gravar responde `409 RESULT_OFFICIAL`; é preciso reabrir antes.
- Erros de validação seguem o formato já usado na API (`400` com `details`), e não `422`.
- Rotas (organizador e secretaria): `GET /events/:id/enduro/:eventCategoryId/:day` (grade) e
  `POST …/times` (lote). Oficializar e reabrir continuam só do organizador.

## Decisão 3 — Inscrição manual

- `POST /events/:id/registrations/manual` (organizador e secretaria) cria a inscrição já **confirmada**, sem Pix e sem
  `Payment`, com a nova coluna `source = MANUAL`. Escolhe-se um piloto existente ou cria-se um novo. A busca é
  `GET /pilots?search=`: só para a equipe, com pelo menos 2 caracteres, no máximo 20 itens
  `{ id, name, emailMasked, lastRaceNumber }`, e o e-mail aparece mascarado (`r***@gmail.com`). Nenhuma rota pública
  expõe e-mail.
- O ranking identifica o piloto por `Registration.pilotId`; por isso o cadastro obriga a procurar antes de criar. Criar
  "novo" com e-mail que já existe responde `409 PILOT_EMAIL_EXISTS` com o id do piloto, para a tela oferecer "usar
  este piloto". A busca por nome ignora acentos do Latin-1 com `translate()`, sem criar extensão no banco.
- Piloto novo é um usuário `PILOT` **sem acesso**: `passwordHash` e `email` passam a aceitar nulo, e o login recusa
  usuário sem senha com a mesma resposta de senha errada. Ele **não** ganha a área do piloto nesta entrega: dar acesso
  só por digitar um e-mail, sem verificação, abriria um furo de segurança, e o sistema ainda não envia e-mail.
- O termo de responsabilidade (e, para piloto novo, a política de privacidade) é gravado como consentimento
  `method = PAPER`, com a versão vigente e quem registrou. A inscrição grava `AuditLog` (`registration.manual_create`).
- Vale o limite de vagas (o nº de largada pode repetir na categoria desde 09/12/2026). A janela pública de inscrição não vale: a equipe
  cadastra no dia da prova. Quem tenta se inscrever pelo site com e-mail de piloto cadastrado à mão vê "Este e-mail já
  foi cadastrado pela organização. Procure a secretaria.".

## Decisão 4 — Resultado oficial, ranking e telas

- **Snapshot:** `OfficialSnapshot` vira uma união. O snapshot antigo, sem `kind`, continua lido como motocross; o novo
  tem `schemaVersion: 1, kind: 'ENDURO'`, com especiais, linhas e correções. O `dayStandings` guarda uma entrada
  sintética em `heats` (`enduro-day`), então o ranking do campeonato conta vitória, pódio e desempate pela posição do
  dia **sem mudar a regra da fase 7**. O snapshot inclui todos os inscritos confirmados; quem não tem tempo sai como
  "Não completou" com 0 ponto, igual à grade.
- **PDF e planilha:** layout próprio do enduro (Pos, Nº, Piloto, Equipe, uma coluna por especial, Total e Dif.), com a
  marca e a "Revisão N". O histórico do piloto mostra posição, pontos e o PDF, com a lista de baterias vazia.
- **Público:** não há classificação ao vivo do enduro. A página pública do evento mostra, na categoria Enduro, só o
  link "Resultado oficial (PDF)" depois de oficializada, pela mesma rota pública de PDF do motocross. A modalidade vai
  explícita nos DTOs da lista de resultados e do ao vivo, e não deduzida de "não tem bateria". A rota pública do dia
  da categoria continua devolvendo as linhas oficiais do enduro (nº, nome público, equipe e pontos, sem dado pessoal),
  mas a página pública só mostra o link do PDF.
- **Telas:** grade piloto × especial em `/painel/resultados/:eventId/enduro/:eventCategoryId/:day`, com Tab e Enter
  entre células, salvamento em lote com indicação por célula, pedido de motivo ao corrigir e leitura apenas no dia
  oficializado. A classificação vem da API; o front não recalcula. A lista de inscritos ganha "Nova inscrição" e a
  coluna Pagamento mostra "Manual". A secretaria acessa a lista de resultados e a grade, onde só o enduro tem link;
  oficializar e reabrir seguem do organizador.
- A migração é aditiva e única (`enduro_tempo_manual`), aplicada pelo `prisma migrate deploy` sem passo manual.

## Decisões tomadas durante a implementação

- O cálculo recebe os tempos por `specialKey` e devolve as especiais na ordem da config.
- A inscrição manual fica com `entryFeeCents = 0`: nenhum dinheiro passa pelo sistema. Ela conta como paga no rodapé da
  lista e aparece como "Manual" na coluna Pagamento; a tela Financeiro não muda, porque hoje não tem totais nem
  conciliação. Quando houver, entra uma linha "Pago por fora".
- Só há `AuditLog` de correção quando já existia um valor; a primeira digitação fica no próprio registro.
- A lista de correções do PDF vem dos registros de substituição de `enduro_stage_times`, a mesma fonte dos fatos.
- O resumo e o histórico do piloto contam o dia de enduro como uma bateria (a sintética) para vitórias e pódios,
  coerente com o ranking.
- Ao restaurar o modelo de Enduro numa categoria congelada, as chaves das especiais são preservadas, para os tempos
  digitados não se soltarem de suas especiais.
- Na grade, desfazer uma célula para o valor salvo tira a edição da fila, e fechar a tela com salvamento em andamento
  não descarta o que está na fila: nenhum tempo digitado se perde.
- O modelo de Enduro usa as chaves fixas `es_tmpl0001` a `es_tmpl0003`: elas só precisam ser únicas dentro de uma config.
- Há um import circular entre os módulos de tempos e de dia da categoria (só declarações de função), aceito por ora.

## Grid de largada do Enduro

Primeira entrega do CH: o horário de largada de cada piloto (spec `docs/superpowers/specs/2026-12-04-enduro-grid-largada-design.md`).

- Lista própria por categoria e dia (`enduro_start_lists` e `enduro_start_positions`), sem bateria, coerente com a decisão
  de não ter bateria no enduro. A ordem vem do `buildGrid` do motor (sorteio com semente gravada, ordem de inscrição) ou de
  `orderByRaceNumber` (nº de largada); os horários vêm de `enduroStartTimes`. A ordem e os parâmetros são escolhidos a cada
  geração, não ficam na config da prova (horário e intervalo mudam por dia; a config congela no primeiro tempo).
- Regerar substitui a lista (não é evento de tempo) e grava `AuditLog` com antes e depois. É permitido só enquanto não há
  passagem de CH vigente naquela categoria e dia (ver a seção dos CH; até os CH, qualquer tempo digitado travava), o dia
  não está oficializado e o evento não está encerrado ou cancelado (`409 ENDURO_GRID_LOCKED`). Gerar e digitar tempos
  usam o mesmo lock de aviso do banco.
- Entram os inscritos confirmados; quem confirma depois aparece em "fora do grid" e o grid fica "desatualizado".
- Horário gravado em UTC e exibido no fuso do evento (08:00 em America/Sao_Paulo = 11:00Z).
- Migração aditiva `enduro_grid_largada`. O CH (atraso e adiantamento a partir desse horário) é a próxima entrega.

## Controles de horário (CH) do Enduro

Segunda entrega do CH (spec `docs/superpowers/specs/2026-12-05-enduro-ch-design.md`). A config ganha `controls`
(nome e tempo ideal desde a largada, em minutos) e `chPenalty` (por minuto de atraso e de adiantamento, tolerância e
atraso máximo), opcionais com padrão: config salva antes continua válida e calcula como antes.

- **Armazenamento:** a passagem no CH reusa `enduro_stage_times`, com `specialKey` = chave `ch_…` do CH e `timeMs` =
  minuto do dia (fuso do evento) × 60 000 (00:00 a 23:59). Sem migração: append-only, correção com motivo, auditoria,
  bloqueio do grid, `409 RESULT_OFFICIAL` e oficialização valem igual. O corpo de gravação valida pelo prefixo: `ch_`
  exige minuto inteiro ("Horário inválido."); `es_` (e qualquer outra chave) segue de 1 s a 24 h. Chave de CH fora da
  config é recusada ("CH não existe nas regras atuais da categoria.").
- **Largada:** vem de `enduro_start_positions.startAt`, convertida para minuto do dia no fuso do evento e **truncada**
  (o grid usa intervalos de 30 s; quem larga 08:00:30 conta como 08:00). A API só aceita passagem de CH com grid
  gerado (`409 ENDURO_GRID_REQUIRED`) e de piloto que está nele (`409 ENDURO_NOT_IN_GRID`); sem largada o CH não conta.
  Apagar uma passagem (null) continua permitido. *(Substituído em 09/12/2026; ver "Grid opcional" no fim.)*
- **Trava do grid:** o grid do dia só trava quando há ao menos uma passagem de CH **vigente** (o último registro de
  alguma célula inscrição × CH tem horário). Tempo de especial não depende da largada e não trava: assim, digitar as ES
  antes de gerar o grid (largada no papel) ou acrescentar CH às regras depois não cria um beco sem saída. Apagar todas
  as passagens destrava; dia oficializado continua travado. Gravar tempos e gerar o grid usam o mesmo lock de aviso.
- **Piloto que confirma depois do grid** fica "fora do grid": com passagem de CH já lançada o grid não pode ser regerado,
  e com CH na config ele fica "Não completou". Incluir uma posição num grid existente é trabalho futuro.
- **Snapshot oficial:** ganha `controls`, `chPenalty` e por linha `startAt`, `passages`, `controls` (detalhe do motor) e
  `chPenaltyMs`, todos opcionais na leitura; snapshot antigo é lido como "sem CH". Correção de passagem entra na seção de
  correções com `kind: 'CONTROL'` e o valor em `HH:mm`.
- **PDF e planilha:** com CH na config, coluna Penal. CH (`+m:ss`, "-" quando zero) antes de Total; a planilha traz
  ainda uma coluna `HH:mm` por CH. "Fora do tempo máximo" (status `OUT_OF_TIME`) no lugar da posição e na situação.
- Passagem depois da meia-noite não é tratada (prova no mesmo dia). O ranking do campeonato não muda (usa posição e
  pontos).

## Pendências com o contratante

- **Mais de um dia por prova e acumulado entre dias.** Até a resposta, cada dia é um resultado separado e o campeonato
  soma os dias oficiais da etapa, como no motocross. Se quiser o acumulado, entra como opção da config
  (`aggregate: 'PER_DAY' | 'ACCUMULATED'`) sem mudar a tabela de tempos.
- **Critério de desempate preferido.** O padrão é `BEST_SPECIAL`.
- **Regras exatas dos CH** (penalidade por minuto, tolerância, atraso máximo): configuráveis, com os padrões acima até
  a resposta. O equipamento de cronometragem segue em aberto.

## Consequências

- Enduro tem resultado oficial, PDF, planilha e ranking do campeonato sem tocar no ranking da fase 7. Um tempo
  corrigido chega ao ranking reabrindo e oficializando de novo (ADR 0008); a revisão anterior fica no histórico.
- Nenhum tempo digitado se perde nem se apaga sem rastro. O custo é uma tabela que só cresce.
- Piloto cadastrado à mão não entra no sistema sozinho. Dar acesso a ele depende de verificação de e-mail, que ainda
  não existe.
- Ficam para depois: CH com penalidade, importação do arquivo do cronômetro, ao vivo e telão do enduro, e o acumulado
  entre dias.

## Atualização (09/12/2026) — Grid opcional e largada digitada

- O grid de largada deixou de ser obrigatório: não há hora certa de largar, e o organizador decide. A API não recusa
  mais passagem de CH sem grid (`ENDURO_GRID_REQUIRED`) nem de piloto fora dele (`ENDURO_NOT_IN_GRID`).
- **Largada digitada:** a secretaria digita a hora em que cada piloto largou, na coluna "Largada" da grade. Ela é
  gravada na mesma tabela append-only, com a chave reservada `largada` e o formato do CH (minuto do dia × 60 000). Por
  isso tem a mesma correção com motivo, auditoria e oficialização.
- A largada que vale é a digitada; sem ela, vale a do grid. Sem nenhuma das duas, a passagem no CH fica gravada e só
  passa a contar quando houver largada. A grade mostra "Sem largada" no CH e "Grid hh:mm" embaixo da largada vinda do
  grid. O snapshot oficial guarda a largada que valeu.
- A trava do grid não mudou: só passagem de CH vigente trava o regerar. Largada digitada não trava.
