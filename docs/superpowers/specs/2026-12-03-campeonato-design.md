# Fase 7 — Campeonato e área do piloto (desenho)

Data: 2026-12-03 · Branch: `feat/fase-7-campeonato` · Roadmap: CLAUDE.md §7, item 7 · Escopo: CLAUDE.md §4.6

## 1. Intenção

O organizador precisa de um ranking de campeonato que some os pontos etapa a etapa sem conta manual. Ele também precisa publicar esse ranking no grupo dos pilotos e nas redes. O piloto quer acompanhar a própria temporada: posição no campeonato, histórico de provas, vitórias e pódios, e a próxima etapa para se inscrever.

O ranking é **derivado** dos resultados oficiais da fase 6b, assim como o ao vivo e o oficial derivam dos eventos de tempo. Nada é digitado à mão.

## 2. Metas, não-metas e anti-metas

**Metas**
- Ranking por campeonato e por categoria do catálogo, somando os pontos de **cada bateria** de todas as etapas oficializadas.
- Regras do campeonato configuráveis pelo organizador: **descarte** (N piores etapas) e **desempate**.
- Tela de campeonato no painel, com regras e ranking, e **exportação em PDF e planilha**.
- **Área do piloto (privada, logada):** resumo, campeonatos, histórico, próxima etapa e as inscrições que já existem.
- Pilotos logados veem o ranking completo das categorias que disputam.

**Não-metas (fora desta fase)**
- Página **pública** (sem login) de campeonato ou de perfil do piloto.
- Ranking "oficial" congelado ou publicado com revisões (abordagem C, descartada).
- Pontuação por colocação na etapa com tabela própria do campeonato (opção B, descartada).
- Outras modalidades (fase 8), exportação e anonimização LGPD (fase 10).
- Pendências da 6b (memória do projeto), salvo se a fase tocar exatamente o mesmo código.

**Anti-metas (seria falha mesmo funcionando)**
- O ranking mostrar ponto **não oficializado**, ou continuar mostrando pontos de uma etapa reaberta.
- Divergência entre a tela, a área do piloto, o PDF e a planilha (todos saem do mesmo cálculo).
- Expor CPF, telefone ou e-mail no ranking, no PDF ou na planilha.
- Um piloto conseguir ver, pela API, o ranking de uma categoria que não disputa ou o histórico de outro piloto.

## 3. Restrições

Valem as regras da CLAUDE.md: motor de regras puro e determinístico, com testes; Zod e checagem de perfil em toda rota; tempo em ms inteiros; UI em pt-BR; Angular standalone/OnPush/Signals; rotas lazy. O visual segue o PDF de escopo, na página do "Perfil do piloto" e no estilo do painel.

PDF com `pdfmake` e planilha com `exceljs`, como no resultado oficial (ADR 0008), aplicando a identidade visual configurada (logo e cores, nada fixo no código).

## 4. Abordagens consideradas

| | Abordagem | Prós | Contras |
|---|---|---|---|
| **A (escolhida)** | **Calcular na hora.** Função pura no motor + a API junta os resultados oficiais vigentes. | Sempre coerente com oficializar, reabrir e mudar regra; sem estado duplicado; fácil de testar. | Recalcula a cada consulta (volume irrisório; cache depois, se precisar). |
| B | Tabela de pontos atualizada a cada oficialização. | Leitura direta. | Cópia que pode divergir; mudar regra exige recalcular tudo. |
| C | Ranking congelado por etapa, com revisões. | O ranking publicado não muda sozinho. | Mais um passo de oficialização; contraria "atualiza automaticamente". |

**Por que A:** o usuário escolheu A. O ponto forte de C fica coberto pelo cabeçalho dos arquivos exportados: "Atualizado após a Etapa N — gerado em DD/MM/AAAA HH:MM".

**Pontuação:** o usuário escolheu **soma das baterias** (opção A) em vez de pontos pela colocação na etapa.

## 5. Regras de pontuação

### 5.1 Fonte dos pontos
- **Fonte:** só entram **resultados oficiais vigentes**: a revisão mais recente de cada (categoria do evento, dia) que **não foi reaberta**. Etapa reaberta sai do ranking até ser oficializada de novo.
- **Etapa:** é um **evento** com `championshipId` e `stageNumber`, em status que não seja rascunho nem cancelado.
- **Pontos da etapa:** os pontos de um piloto numa etapa são a soma do `totalPoints` das linhas dele no `dayStandings` de **todos os dias oficiais** daquela categoria no evento. Evento de vários dias soma os dias.
- **Categoria:** o ranking é por **categoria do catálogo** (`categoryId`), a mesma em todas as etapas.
- **Identidade do piloto:** é a **conta** (`Registration.pilotId`). As linhas do snapshot trazem `registrationId`, e a API traduz para `pilotId`. Número de largada diferente entre etapas não importa.
  - **Piloto em duas categorias:** tem uma linha em cada ranking.
- **Quem entra no ranking:** só aparece quem tem pelo menos uma linha num resultado oficial vigente da categoria. Desclassificado ou não classificado entra com os pontos que o snapshot registrou (normalmente 0).

### 5.2 Descarte
- O campeonato define `discardCount` (inteiro ≥ 0; padrão 0).
- **Etapas consideradas:** as **etapas realizadas** da categoria, ou seja, as que têm pelo menos um dia oficial vigente nela.
- **Etapa sem participação:** se o piloto não correu uma etapa realizada, ela vale **0** para ele e pode ser descartada.
- Descartam-se as **min(discardCount, etapas realizadas − 1)** etapas de menor pontuação do piloto. Sempre sobra pelo menos uma etapa contando.
- **Empate entre etapas candidatas ao descarte:** sai a de menor `stageNumber` (a mais antiga). A regra é determinística e só altera qual coluna aparece marcada, não o total.
- **Total:** soma das etapas não descartadas.

### 5.3 Desempate
Opções guardadas no campeonato (`tiebreak`):
- **`COUNTBACK` (padrão):** compara o número de vitórias de bateria (1º lugares), depois o de 2º lugares, depois o de 3º, e assim por diante. Usa todas as baterias oficiais, **inclusive as de etapas descartadas**. Persistindo o empate, compara os pontos na **última etapa realizada**, depois na anterior, e assim por diante.
- **`LAST_STAGE`:** compara direto os pontos na última etapa realizada, depois na anterior, e assim por diante.

Empate que persiste depois do critério escolhido: os pilotos **dividem a posição** (ex.: dois 4º, sem 5º). A ordem de exibição entre eles segue o número de largada mais recente e depois o nome.

### 5.4 Mudança de regras
- **Edição:** só o organizador edita `discardCount` e `tiebreak`. Como o cálculo é feito na hora, o ranking muda na próxima consulta.
- **Auditoria:** cada mudança grava um `AuditLog` com quem, quando e os valores antes e depois. O motivo é opcional, porque não é correção de tempo.

## 6. Motor de regras (`packages/rules-engine`)

Função pura nova: `computeChampionshipStandings(rules, stages) → ChampionshipStandings`.

**Entrada:**
- `rules`: `{ discardCount, tiebreak }`.
- `stages`: por etapa realizada, `{ stageNumber, eventId, pilots: [{ pilotId, points, heatPositions: (number|null)[] }] }`.
  - `points` já é a soma dos dias.
  - `heatPositions` são as posições de bateria usadas no desempate.

**Saída:** por piloto:
- `position` (pode repetir em caso de empate);
- `pilotId`;
- `total`;
- `stages: [{ stageNumber, points, discarded }]`, com 0 para etapa realizada sem participação;
- `wins` e `podiums` (por bateria).

**Testes obrigatórios:**
- soma simples;
- evento de vários dias;
- descarte de etapa faltada;
- descarte com `discardCount` ≥ etapas realizadas (sobra uma);
- empate entre etapas candidatas ao descarte;
- desempate por vitórias, por 2º lugares e por última etapa;
- empate persistente dividindo a posição;
- `LAST_STAGE`;
- piloto só com DSQ (0 ponto) aparece;
- nenhuma etapa realizada (ranking vazio);
- determinismo: a mesma entrada em outra ordem dá o mesmo resultado.

## 7. API

### 7.1 Regras do campeonato
- **Migração:** `Championship` ganha `discardCount Int @default(0)` e `tiebreak` (enum `ChampionshipTiebreak { COUNTBACK, LAST_STAGE }`, padrão `COUNTBACK`). A migração é reversível.
- **Rotas que mudam:**
  - A listagem `GET /championships` e o `PATCH /championships/:id` passam a ler e gravar essas regras. O PATCH continua só para ORGANIZER e é validado por Zod (`discardCount` de 0 a 20).
  - **Rota nova:** `GET /championships/:id` (ORGANIZER, SECRETARY), que hoje não existe, devolve um campeonato com as regras.

### 7.2 Ranking (equipe)
- **`GET /championships/:id/standings`** (ORGANIZER, SECRETARY): todas as categorias do campeonato.
  - **Por categoria:** colunas de etapa com `stageNumber`, nome do evento e se está realizada; linhas com nome completo, equipe e nº de largada mais recente.
  - **Cabeçalho:** "atualizado após a Etapa N" (maior etapa realizada) e o instante do cálculo.
- **`GET /championships/:id/standings.pdf?categoryId=`** e **`GET /championships/:id/standings.xlsx`** (ORGANIZER, SECRETARY):
  - **PDF:** uma categoria por arquivo, ou todas, uma por página, se `categoryId` for omitido.
  - **Planilha:** uma aba por categoria.
  - **Nome do arquivo:** `campeonato-<slug>-<temporada>-etapa-<N>.<ext>` no `content-disposition`, exposto via CORS como na 6b.
  - **Nome do piloto:** os arquivos aplicam a regra de nome público das configurações (`publicNameDisplay`), porque são feitos para publicar.

### 7.3 Piloto (PILOT, sempre o próprio usuário da sessão)
- **`GET /me/pilot/summary`:**
  - etapas disputadas, vitórias de bateria, pódios e melhor posição num dia;
  - campeonatos e categorias que ele disputa, com posição e total atuais;
  - próxima etapa.
- **`GET /me/pilot/history`:** cada inscrição dele que tenha resultado oficial vigente, com:
  - evento, categoria e dia;
  - posição no dia, pontos e resultado de cada bateria (posição/status e pontos);
  - link para o PDF público do oficial (rota pública existente, com `categoryId` do catálogo).
- **`GET /me/championships/:id/standings?categoryId=`:** ranking completo da categoria.
  - Responde **404** se o piloto não tiver linha nesse ranking nem inscrição ativa nessa categoria em alguma etapa do campeonato.
  - Nomes conforme `publicNameDisplay`, porque outro piloto está vendo.
  - Sem e-mail, CPF ou telefone.
- **Próxima etapa:** o evento PUBLICADO com a menor `startDate` ≥ hoje (no fuso do evento), escolhido assim:
  - de um campeonato em que o piloto tem resultado ou inscrição;
  - se não houver, o próximo evento publicado com inscrições abertas;
  - sem nenhum dos dois: `null`.

  Traz nome, data, local, se as inscrições estão abertas e se o piloto já está inscrito.

**Padrões gerais:**
- **Cálculo:** a API reúne os snapshots vigentes, traduz `registrationId → pilotId` numa consulta e chama o motor. Nenhuma tabela nova de pontos.
- **Erros:** no formato `{ code, message }` em pt-BR. Códigos novos: `CHAMPIONSHIP_NOT_FOUND` (já existe), `STANDINGS_CATEGORY_NOT_FOUND` e `NOT_IN_CHAMPIONSHIP`.

## 8. Front (Angular)

### 8.1 Painel do organizador → Campeonato (`/painel/campeonato`)
Substitui a tela provisória que existe hoje.

```
Campeonato: [Copa Verão 2026 ▾]                       [Exportar PDF ▾] [Planilha]
Regras: descarte de 1 etapa · desempate: mais vitórias      [Editar regras]
Atualizado após a Etapa 3 · 03/12/2026 14:30
[ MX1 | MX2 | Feminino | Master 35+ ]                      ← abas por categoria
POS  Nº  PILOTO          EQUIPE      ET1  ET2  ET3  ET4   TOTAL
 1   27  João Silva      Equipe X     47   50  (22)   –    97
 2   14  Pedro Souza     —            44   (0)  43   –     87
( ) = etapa descartada · – = etapa ainda não realizada
```

- **Editar regras:** abre um diálogo com o descarte (número) e o desempate (opções com rótulo pt-BR). Salvar recalcula a tela.
- **Exportar:** o PDF sai da categoria da aba ou de todas; a planilha leva todas. Os botões ficam desabilitados durante o download.
- **SECRETARY:** vê e exporta, mas não edita regras (o botão não aparece, e a API recusa).
- **Estado vazio:** "Nenhuma etapa oficializada ainda neste campeonato."

### 8.2 Área do piloto (`/piloto`, só PILOT)
É a nova casa do piloto. `/minhas-inscricoes` continua funcionando e passa a ser uma aba dela.

```
Olá, Rafael
[ Resumo ] [ Campeonatos ] [ Histórico ] [ Minhas inscrições ]

Resumo:   3 etapas · 2 vitórias · 5 pódios · melhor dia: 1º
          Copa Verão 2026 — MX1: 2º · 87 pts            [Ver ranking]
          Próxima etapa: Etapa 4 — 14/12 — Pista Terra Vermelha  [Inscrever-se]
Campeonatos: ranking completo da categoria (mesma tabela do painel, sem exportar; o piloto destacado)
Histórico: lista por prova → categoria, dia, posição, pontos, baterias (B1 2º 22 pts · B2 1º 25 pts) [PDF oficial]
```

- **Inscrever-se:** leva para `/inscricao/:eventId`, a inscrição que já existe. Se o piloto já está inscrito, mostra "Inscrito" e o link da inscrição.
- **Rotas e menu:** a área é lazy-loaded, com guarda `requireRoles('PILOT')`. O login do piloto passa a cair em `/piloto` em vez de `/minhas-inscricoes`.

## 9. Casos que precisam funcionar (foco de revisão)
1. **Reabrir uma etapa** tira os pontos dela do ranking na próxima consulta. Oficializar de novo os devolve.
2. **Piloto que faltou** a uma etapa: a etapa vale 0 e é a primeira candidata ao descarte.
3. **Campeonato com evento avulso** (sem `stageNumber`) ou evento cancelado: o evento não entra no ranking.
4. **Piloto A pedindo o histórico ou o ranking** de uma categoria em que não corre: a API responde 404. O front nunca recebe e-mail, CPF ou telefone.
5. **Exportar** tem que bater número a número com a tela (mesma função de cálculo).

## 10. Decisões deixadas ao construtor
Layout fino das tabelas, dentro do estilo do PDF de escopo; nomes internos de services e componentes; paginação do histórico (provavelmente desnecessária); cache do cálculo (só se medir lentidão).

## 11. Documentação
ADR `docs/decisions/0009-campeonato.md`: cálculo na hora a partir do oficial, soma das baterias, regras de descarte e desempate, e área do piloto privada. Atualizar o README com as rotas novas e a marca "Fase 7 concluída".
