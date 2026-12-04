# ADR 0009 — Campeonato e área do piloto

- **Status:** aceita
- **Data:** 2026-12-03
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 4, 7 e 8), §4.6, §5.1 e §5.7 (LGPD); ADR 0003 (regras do motocross) e
    ADR 0008 (resultado oficial).
  - Desenho da fase: `docs/superpowers/specs/2026-12-03-campeonato-design.md`.
  - A fase 6b congela o resultado de cada categoria no dia numa revisão oficial. A fase 7 soma esses oficiais etapa a
    etapa num ranking de campeonato, com descarte e desempate configuráveis, e dá ao piloto uma área própria com
    resumo, ranking, histórico e próxima etapa.

## Decisão 1 — Ranking calculado na hora a partir do oficial vigente

- O ranking **não é guardado**. A cada consulta, a API junta os resultados oficiais **vigentes** das etapas do
  campeonato e chama a função pura `computeChampionshipStandings(rules, stages)` do `rules-engine`.
- **Oficial vigente:** a maior `revision` de cada (`eventCategoryId`, `day`) com `reopenedAt = null`. Etapa reaberta
  sai do ranking na consulta seguinte e volta quando é oficializada de novo.
- **Etapa que conta:** evento com `championshipId` do campeonato, `stageNumber` preenchido e status diferente de
  `DRAFT` e `CANCELED`. Evento avulso (sem `stageNumber`), rascunho ou cancelado não entra no ranking nem na contagem
  "atualizado após a Etapa N", mesmo que tenha oficial.
- **Etapa realizada** (na categoria): tem pelo menos um dia oficial vigente nela. As colunas de etapa listam **todas**
  as etapas que contam, em ordem, com `held` dizendo se já foi realizada naquela categoria; a tela mostra "–" nas
  não realizadas. Só as realizadas entram no motor.
- **Abordagens descartadas:**
  - **B — tabela de pontos atualizada a cada oficialização:** é uma cópia que pode divergir do oficial (reabrir,
    oficializar de novo, mudar regra) e exigiria recalcular tudo a cada mudança de regra;
  - **C — ranking congelado por etapa, com revisões:** acrescenta mais um passo de oficialização e contraria o
    escopo, que pede que o ranking "atualize automaticamente ao encerrar cada etapa". O que C dava de bom (saber a que
    momento um ranking publicado se refere) fica no cabeçalho dos arquivos exportados: "Atualizado após a Etapa N —
    gerado em DD/MM/AAAA HH:MM", no fuso `America/Sao_Paulo`.
- O volume é pequeno (dezenas de snapshots por campeonato). Cache só se for medida lentidão.

## Decisão 2 — Soma das baterias, com os pontos do snapshot

- Os pontos de um piloto numa etapa são a soma do `totalPoints` das linhas dele em `snapshot.dayStandings` de
  **todos os dias oficiais** daquela categoria no evento. Evento de vários dias soma os dias.
- **Não existe tabela de pontos do campeonato.** Os pontos já foram dados pela tabela da categoria em cada bateria
  (ADR 0003) e estão congelados no oficial; nenhum código recalcula pontos. A opção "pontos pela colocação na etapa,
  com tabela própria do campeonato" foi descartada: duplicaria a configuração e afastaria o ranking do oficial.
- As posições de bateria usadas no desempate vêm de `dayStandings[].heats[].position` (`null` = sem posição).
- **Identidade:** o ranking é por **categoria do catálogo** (`categoryId`) e por **conta do piloto**
  (`Registration.pilotId`). A API traduz `registrationId → pilotId` numa consulta. O mesmo piloto com nº de largada
  diferente em cada etapa tem uma linha só, com o nº, o nome e a equipe da etapa mais recente em que aparece. Piloto
  em duas categorias tem uma linha em cada ranking.
- Só aparece quem tem linha num oficial vigente da categoria. Desclassificado entra com os pontos que o snapshot
  registrou (normalmente 0).

## Decisão 3 — Descarte e desempate

- O campeonato ganha `discardCount` (inteiro de **0 a 20**, padrão 0) e `tiebreak` (`COUNTBACK` ou `LAST_STAGE`,
  padrão `COUNTBACK`). Migração reversível.
- **Descarte:**
  - descartam-se as **min(discardCount, etapas realizadas − 1)** etapas de menor pontuação: sempre sobra uma etapa;
  - etapa realizada em que o piloto não correu vale **0** e é candidata ao descarte;
  - empate entre candidatas: sai a de **menor `stageNumber`**. Só muda qual coluna fica marcada, não o total;
  - total = soma das etapas não descartadas. A tela mostra a etapa descartada entre parênteses.
- **Desempate:**
  - `COUNTBACK`: mais vitórias de bateria, depois mais 2º lugares, depois 3º, e assim por diante, contando **todas** as
    baterias oficiais, inclusive as de etapas descartadas. Persistindo, pontos na última etapa realizada, depois na
    anterior, e assim por diante (pontos brutos da etapa, descartada ou não);
  - `LAST_STAGE`: direto os pontos da última etapa realizada, depois da anterior, e assim por diante.
- **Empate persistente divide a posição** (dois 4º, sem 5º). Entre empatados, a ordem de exibição é pelo nº de
  largada mais recente e depois pelo nome; a posição não muda.
- `computeChampionshipStandings` é pura: sem banco, rede ou relógio, determinística, e a ordem da entrada não muda a
  saída. Os casos da spec (vários dias, etapa faltada, descarte maior que as etapas, empates, DSQ, ranking vazio,
  determinismo) têm teste no motor.
- **Mudança de regras:** só o organizador (`PATCH /api/championships/:id`, Zod). Como o cálculo é na hora, o ranking
  muda na consulta seguinte. Cada mudança grava `AuditLog` (`entityType: 'championship'`, `action: 'rules.change'`,
  antes/depois `{ discardCount, tiebreak }`, usuário da sessão). Motivo não é exigido: não é correção de tempo.

## Decisão 4 — Um só cálculo para tela, área do piloto, PDF e planilha

- Painel, área do piloto, PDF e planilha chamam o mesmo service (`championshipStandings` na API), que chama o mesmo
  motor. Exportar bate número a número com a tela.
- **Rotas da equipe** (`ORGANIZER` e `SECRETARY`): `GET /championships/:id`, `GET /championships/:id/standings`
  (`?categoryId=` opcional) e os arquivos `.pdf` (uma categoria, ou todas, uma por página) e `.xlsx` (uma aba por
  categoria). Categoria que não é do campeonato: `404 STANDINGS_CATEGORY_NOT_FOUND`.
- **Arquivos:** `pdfmake` e `exceljs`, com logo e cor da marca, como no ADR 0008. Nome
  `campeonato-<slug>-<temporada>-etapa-<N>.<pdf|xlsx>` (`...-sem-etapas` sem etapa realizada), no
  `content-disposition` exposto pelo CORS. São calculados na hora, então saem com `Cache-Control: private, no-store`
  e sem cache no servidor.

## Decisão 5 — Área do piloto privada e nomes públicos nos arquivos

- **A área do piloto é privada** (`/piloto`, só `PILOT`, com login). Página pública de campeonato ou de perfil fica
  fora desta fase. As rotas da API (`/me/pilot/summary`, `/me/pilot/history`, `/me/championships/:id/standings`)
  usam sempre o usuário da sessão; nenhuma aceita id de piloto na URL.
- **Ranking visto pelo piloto:** só das categorias que ele disputa. Tem acesso quem tem linha no ranking ou inscrição
  ativa (confirmada, ou com Pix dentro do prazo de reserva) na categoria em alguma etapa que conta. A checagem vem
  **antes** do cálculo e responde o mesmo `404 NOT_IN_CHAMPIONSHIP` para categoria alheia, categoria inexistente ou
  campeonato que ele não disputa, sem revelar o que existe.
- **Nomes:**
  - painel do organizador e da secretaria: nome completo;
  - ranking visto pelo piloto, PDF e planilha: `publicDisplayName(nome, Settings.publicNameDisplay)` (completo ou
    iniciais), porque outra pessoa está vendo ou o arquivo é feito para publicar;
  - a resposta do piloto não traz o `pilotId` de ninguém; a linha dele vem marcada com `isMe` e aparece destacada.
- Nenhuma resposta desta fase traz CPF, telefone, e-mail ou nascimento.
- **Histórico:** só as inscrições do próprio piloto com oficial vigente, por evento, categoria e dia, com a posição
  no dia, os pontos, cada bateria em que ele correu (posição ou situação e pontos) e o link do **PDF oficial público**
  (rota da 6b, com o `categoryId` do catálogo). Bateria em que ele não correu não aparece.
- **Próxima etapa:** o evento publicado com a menor data de início que não passou, comparando com o "hoje" **no fuso
  de cada evento** (no próprio dia ainda conta). Primeiro nos campeonatos em que o piloto tem resultado ou inscrição;
  se não houver, o próximo evento com inscrições abertas. Mostra "Inscrever-se" (leva a `/inscricao/:eventId`) ou
  "Inscrito", com o link da inscrição.
- O piloto passa a cair em `/piloto` depois do login. `/minhas-inscricoes` continua existindo (é para onde levam os
  links de pagamento) e virou a aba "Minhas inscrições" da área.

## Consequências

- O ranking nunca mostra ponto não oficializado nem mantém pontos de etapa reaberta, sem nenhum código de
  sincronização: é consequência de ler sempre o oficial vigente.
- Mudar descarte ou desempate vale na hora, inclusive para etapas passadas. Um PDF já baixado não muda; o cabeçalho
  diz a que etapa e a que momento ele se refere.
- Corrigir um resultado de etapa exige reabrir e oficializar de novo (ADR 0008); o ranking acompanha sozinho.
- O custo é recalcular a cada consulta. Se crescer, o caminho é cache invalidado por oficializar, reabrir e mudar
  regra, sem mudar o modelo.
- Ficam para depois: página pública do campeonato, ranking geral entre categorias, campeonato das demais modalidades
  (fase 8) e exportação e anonimização de dados do piloto (LGPD, fase 10).
