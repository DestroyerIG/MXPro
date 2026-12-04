# Enduro com tempo digitado e inscrição manual — design

Data: 2026-12-04 · Status: aguardando aprovação

## 1. Intenção

O contratante cronometra o enduro com um equipamento próprio, fora do sistema. Ele quer usar o MXPro para três coisas:

- cadastrar os pilotos;
- digitar o tempo de cada piloto em cada especial;
- tirar o resultado oficial e o ranking do campeonato.

Hoje isso não é possível:

1. O motor de regras só aceita **Motocross**. Enduro aparece na lista de modalidades, mas a configuração é recusada.
2. Piloto só entra pela inscrição pública, com conta, Pix e webhook.
3. O resultado só nasce dos toques na tela de cronometragem, volta a volta.

Esta entrega antecipa parte da fase 8 do roadmap (Enduro). Ela cobre as especiais cronometradas (ES) e deixa de fora os controles de horário (CH).

## 2. Objetivos

- **G1. Configurar o Enduro.** O organizador configura uma categoria de evento como Enduro:
  - lista de especiais (ES1, ES2, …, com nome editável);
  - tabela de pontos por posição;
  - critério de desempate.
- **G2. Cadastro manual de inscrição.** A secretaria ou o organizador cadastra uma inscrição já **confirmada**, sem Pix:
  - escolhe um piloto existente ou cria um novo;
  - informa categoria, nº de largada, moto e equipe;
  - confirma o termo de responsabilidade assinado em papel.
- **G3. Digitar os tempos.** Uma tela em grade (piloto × especial) recebe os tempos digitados à mão, por categoria e dia de prova.
- **G4. Calcular o resultado.** O sistema soma as especiais, ordena, calcula a diferença para o líder e os pontos. Piloto sem tempo em alguma especial fica como **"Não completou"**: entra abaixo dos que completaram, sem posição e sem pontos.
- **G5. Oficializar pelo caminho que já existe.** O resultado do dia é oficializado como os outros, gerando snapshot, PDF, planilha e revisões, e reaberto quando preciso. O ranking do campeonato (fase 7) passa a considerar as etapas de enduro sem mudança de regra.

## 3. Não objetivos

- Controles de horário (CH) com penalidade por atraso ou adiantamento. Ficam para a fase 8.
- Importar arquivo do cronômetro. Por ora a entrada é só digitada.
- Classificação ao vivo e telão do enduro. O público vê só o PDF oficial; ver §6.5.
- Acesso do piloto cadastrado à mão à área do piloto. Ver §6.4.
- Acumulado entre dias. Isso **está pendente com o contratante**; ver §8.
- Penalidade em tempo ou desclassificação digitadas na grade. Se o equipamento externo já entrega o tempo final da especial, não há onde aplicar.

## 4. Anti-objetivos

- Tempo digitado que se perde ou é sobrescrito sem rastro. Tempos são registros **append-only** e toda correção é auditada, como manda o princípio 2/3 do CLAUDE.md.
- Um mesmo piloto virar duas pessoas no ranking por ter sido cadastrado duas vezes. O ranking identifica o piloto por `Registration.pilotId`, por isso o cadastro manual **obriga** a procurar o piloto antes de criar um novo.
- Atalho que grave a classificação pronta e contorne o motor de regras.

## 5. Abordagens consideradas

1. **Enduro como modalidade de verdade, com tempos digitados (escolhida).**
   - O motor de regras ganha a config `ENDURO` e uma função pura que calcula o dia a partir dos tempos.
   - Os tempos ficam numa tabela append-only.
   - O resultado oficial, o PDF/planilha e o ranking são reaproveitados.
   - Na fase 8, falta só acrescentar o CH.
2. **Digitar o resultado final pronto** (ordem e tempo total).
   - É mais rápido de fazer, mas não confere a soma das especiais.
   - Contraria a regra de que o resultado é sempre calculado.
   - Seria refeito na fase 8.
   - Rejeitada pelo usuário em favor da 1.
3. **Reusar `TimingEvent` com um tipo `STAGE_TIME`.**
   - Hoje `TimingEvent` exige `heatId`, e o enduro não tem bateria.
   - Forçar uma "bateria falsa" por especial misturaria os conceitos e poluiria a cronometragem e o ao vivo.
   - Descartada; a tabela própria fica com a mesma disciplina append-only.

## 6. Design

### 6.1 Configuração (rules-engine)

`raceConfigSchema` vira uma união discriminada por `modality`:

```ts
interface EnduroConfigV1 {
  schemaVersion: 1;
  modality: 'ENDURO';
  specials: { key: string; name: string }[]; // 1..30; `key` estável (gerada ao criar, nunca reaproveitada); nome padrão "ES1"…; nomes únicos
  points: number[];               // mesmas regras do motocross (não crescente, 1..100 posições)
  tiebreak: 'BEST_SPECIAL' | 'LAST_SPECIAL';
}
```

- **`BEST_SPECIAL`** (padrão): no empate de total, vence quem tem o melhor tempo numa especial. Se persistir, compara-se o segundo melhor, e assim por diante.
- **`LAST_SPECIAL`**: vence quem foi melhor na última especial. Se persistir, olha-se a penúltima, e assim por diante.
- Empate que persiste divide a posição, mesma regra do campeonato.

A versão da config continua versionada em `RaceConfigVersion`. A config passa a contar como **congelada** quando existe qualquer tempo digitado na categoria, em qualquer dia; o equivalente no motocross é a bateria ter largado. A partir daí, mudar a config gera nova versão com motivo. Os tempos são ligados à especial pela `key`, nunca pela posição na lista. Assim, remover ou reordenar especiais não move tempo de uma especial para outra. Tempos de uma `key` que saiu da config ficam guardados, mas são ignorados no cálculo.

O wizard de evento e categoria passa a aceitar Enduro e mostra o formulário de especiais, pontos e desempate. Os campos de bateria e volta não aparecem.

### 6.2 Cálculo (rules-engine, puro)

```ts
computeEnduroDay(config: EnduroConfigV1, entries: { registrationId: string; times: (number | null)[] }[]): EnduroDayRow[]
// EnduroDayRow: { registrationId, position: number | null, specials: (number|null)[], totalMs: number | null,
//                 gapMs: number | null, status: 'FINISHED' | 'INCOMPLETE', points: number }
```

- **Completou:** tem tempo em todas as especiais da config. `totalMs` é a soma.
- **Ordem:** por `totalMs`, desempatando conforme `tiebreak`.
- **`gapMs`:** diferença para o líder.
- **Pontos:** `points[pos-1] ?? 0`.
- **`INCOMPLETE`:**
  - posição nula, 0 pontos e `totalMs` nulo;
  - mostra as especiais que tem;
  - ordenados por quantidade de especiais feitas (desc), depois pela soma parcial, depois pelo nº de largada.
- Tempos em **ms inteiros**.

### 6.3 Tempos digitados (dados + API)

Nova tabela append-only `enduro_stage_times`:

- **Campos:** `id`, `eventCategoryId`, `day` (`YYYY-MM-DD`), `registrationId`, `specialKey`, `timeMs` (int; **nulo = tempo apagado**), `reason` (obrigatório quando já existia valor), `createdById`, `createdAt`.
- **Append-only:** um trigger recusa `UPDATE` e `DELETE`, como em `timing_events`.
- **Valor vigente:** é o último registro por (inscrição, dia, especial).
- **Auditoria:** toda correção, isto é, todo registro que substitui um valor existente, também grava `AuditLog` com `entityType 'enduro_time'`, `action 'time.correct'`, valor antes/depois, motivo e usuário.

API (ORGANIZER e SECRETARY digitam; o cálculo e a oficialização seguem só para ORGANIZER, como hoje):

| Rota | Função |
|---|---|
| `GET /events/:id/enduro/:eventCategoryId/:day` | Grade: especiais da config vigente, inscritos confirmados, tempos vigentes, resultado calculado e estado (pendente, pronto ou oficial). |
| `POST /events/:id/enduro/:eventCategoryId/:day/times` | Lote de `{ registrationId, specialKey, timeMs \| null, reason? }`. Valida que a inscrição é da categoria, a especial existe na config vigente e o tempo está entre 1 s e 24 h. Grava só o que mudou. Falha com 409 `RESULT_OFFICIAL` se o dia está oficializado (é preciso reabrir antes). |

- **Dia de prova:** é escolhido entre `startDate..endDate` do evento. Evento de um dia só não mostra o seletor.

### 6.4 Inscrição manual

`POST /events/:id/registrations/manual` (ORGANIZER, SECRETARY):

```
{ pilot: { existingPilotId } | { name, email? },
  eventCategoryId, raceNumber, bike, team?, waiverSignedOnPaper: true }
```

- **Piloto existente:** é encontrado por busca. `GET /pilots?search=` procura por nome, devolve no máximo 20, e só para a equipe.
- **Piloto novo:** é um `User` com perfil PILOT, **sem acesso**.
  - `passwordHash` passa a ser opcional, e o login recusa usuário sem senha.
  - O e-mail é opcional. Para isso, `email` passa a ser `String? @unique`.
  - Se o e-mail informado já pertence a um piloto, a API recusa com 409 e sugere escolher o piloto existente.
- **Inscrição criada já confirmada:**
  - `status CONFIRMED`, `confirmedAt` agora;
  - `entryFeeCents` copiado da categoria;
  - nenhum `Payment`;
  - nova coluna `source` com `PUBLIC | MANUAL`, para o Financeiro e a lista distinguirem.
- **Regras de sempre:** valem a unicidade do nº de largada na categoria e o limite de vagas, com as mesmas mensagens da inscrição pública.
- **Consentimento:** `Consent` ganha `method` (`ONLINE | PAPER`, default `ONLINE`) e `recordedById` (nulo no online).
  - O cadastro manual grava o termo de responsabilidade com `method PAPER`, a `documentVersion` vigente e quem registrou.
  - Para piloto novo, grava também a política de privacidade com `method PAPER`.
  - A caixa de confirmação diz "Termo de responsabilidade e política de privacidade assinados em papel".
- **Auditoria:** `AuditLog` com `registration.manual_create`.
- **Telas:** a lista de inscritos ganha o botão "Nova inscrição" e a coluna Pagamento mostra "Manual".

- **Financeiro:** a inscrição manual conta como **paga**. Ela entra no rodapé "N pagos" da lista, mas no Financeiro aparece separada, como "Pago por fora (manual)", fora da conciliação do Pix.
- **Colisão com a inscrição pública:** se alguém tenta criar conta na inscrição pública com o e-mail de um piloto cadastrado à mão, recebe a mensagem "Este e-mail já foi cadastrado pela organização. Procure a secretaria.", e não um erro genérico.

**Chamada minha:** o piloto cadastrado à mão **não** ganha acesso à área do piloto nesta entrega. A equipe pode completar o e-mail depois, mas o acesso só será liberado quando houver verificação de e-mail. Deixar alguém "assumir" uma conta só por digitar o e-mail no cadastro, sem confirmação, abre um furo de segurança, e o sistema ainda não tem envio de e-mail. Fica para quando houver verificação de e-mail.

### 6.5 Resultado oficial e o que é reaproveitado

- **Lista de categorias e dias** (`listCategoryDays`): passa a incluir as categorias Enduro. O dia vem da grade, não de bateria. O estado fica **pronto** quando há ao menos um tempo digitado no dia.
- **Snapshot oficial:** `OfficialSnapshot` vira uma união.
  - O snapshot antigo, sem `kind`, continua valendo como motocross.
  - O novo tem `kind: 'ENDURO'`, com:
    - `specials: { key, name }[]`;
    - `enduroRows`: linhas com nº, nome, equipe, moto, `specials[]`, `totalMs`, `gapMs`, status, posição e pontos;
    - `corrections`: as correções de tempo do dia, tiradas do `AuditLog` e mostradas no PDF como no motocross.
  - `dayStandings` mantém o formato completo de `OfficialDayRow`, com **uma única entrada sintética em `heats`** (nome "Dia", posição e pontos do dia).
  - Assim o ranking do campeonato conta vitória, pódio e desempate por contagem com a posição do dia, e o código e os testes da fase 7 não mudam.
  - Leitores que precisam tratar a união: o PDF, a planilha, `pilot.service.ts` (histórico) e a página pública.
- **PDF e planilha:** ganham o layout enduro com as colunas Pos, Nº, Piloto, Equipe, ES1…ESn, Total e Dif. Mantêm o cabeçalho, o branding e o "Revisão N" de hoje.
- **Área do piloto:** o histórico mostra o enduro com a posição, os pontos e o link do PDF. A lista de baterias fica vazia.
- **Página pública e ao vivo:** não há classificação ao vivo do enduro. Na página pública do evento, a categoria Enduro aparece só com o link "Resultado oficial (PDF)" depois de oficializada. A rota pública de PDF que já existe passa a servir o enduro; é o mesmo link que o histórico do piloto usa.

### 6.6 Telas

```
Resultados › Copa Verão – Etapa 3 › Enduro Pró · Sáb 14/03          [Oficializar]
┌────┬──────────────────┬──────────┬──────────┬──────────┬───────────┬────────┐
│ Nº │ Piloto           │ ES1      │ ES2      │ ES3      │ Total     │ Dif.   │
├────┼──────────────────┼──────────┼──────────┼──────────┼───────────┼────────┤
│ 12 │ Rafael Souza     │ 4:12.310 │ 3:58.004 │ 4:20.100 │ 12:30.414 │ —      │
│ 7  │ Bruno Lima       │ 4:15.000 │ 4:01.220 │ 4:19.870 │ 12:36.090 │ +5.676 │
│ 33 │ Caio Mendes      │ 4:30.500 │ [      ] │          │ Não compl.│        │
└────┴──────────────────┴──────────┴──────────┴──────────┴───────────┴────────┘
```

- **Entrada de tempo:**
  - aceita `m:ss.mmm`, `ss.mmm` ou `h:mm:ss.mmm` e converte para ms com as funções de tempo de `shared`;
  - Tab ou Enter vai para a próxima célula;
  - o salvamento é em lote, com indicação de "salvo" ou "erro" por célula.
- **Correção:** alterar ou apagar um tempo já salvo abre o pedido de motivo, em uma linha.
- **Dia oficializado:** a grade fica só leitura, com o aviso "Reabra o resultado para corrigir".
- **Classificação:** é a que vem da API. O front não recalcula.

## 7. Restrições

- TypeScript strict; Zod em toda entrada; RBAC no backend.
- Erros da API no formato `{ code, message, details? }` em pt-BR.
- Migração aditiva: `email` e `passwordHash` passam a aceitar nulo, entram `registration.source` (default `PUBLIC`), `consent.method` (default `ONLINE`), `consent.recordedById` e a tabela nova. Ela roda no `prisma migrate deploy` do Railway sem passo manual.
- Angular standalone + OnPush + Signals; rotas lazy; textos pt-BR.
- Commits pt-BR sem Co-Authored-By.
- Máquina com pouca memória: testes rodados um arquivo ou uma pasta por vez.

## 8. Pendências com o contratante

- **Mais de um dia por prova e acumulado entre dias.** Até a resposta, cada dia é um resultado separado e o campeonato soma todos os dias oficiais da etapa, como no motocross. Se o contratante quiser o acumulado, ele entra como opção da config Enduro, por exemplo `aggregate: 'PER_DAY' | 'ACCUMULATED'`, sem mudar a tabela de tempos.
- **Critério de desempate preferido.** O padrão é `BEST_SPECIAL`.

## 9. Fica a critério de quem implementa

- O nome exato dos componentes e services do front.
- Como reaproveitar `official-pdf.ts` e `official-xlsx.ts`: extrair partes comuns ou criar arquivos irmãos.
- A paginação da busca de pilotos, desde que limitada e só para a equipe.
- O debounce do salvamento em lote da grade.
