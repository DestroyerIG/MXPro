# Enduro: controles de horário (CH)

Segunda entrega do CH do Enduro (fase 8). A primeira (grid de largada, PR #8) deu a cada piloto um horário de largada por categoria e dia. Agora a equipe digita o **horário real de passagem** em cada CH, e o sistema calcula atraso/adiantamento e soma a penalidade ao total (escopo §4.5: "aplica automaticamente penalidade por atraso/adiantamento nos CH (ex.: atraso de 1 min = +00:30, configurável)"; colunas ES1, ES2…, Penal. CH, Total, Dif.).

As regras exatas são ponto em aberto com o contratante (CLAUDE.md §9): ficam **na config**, com padrões que o usuário aprovou em 2026-12-05.

## Config (`EnduroConfigV1`, sem trocar `schemaVersion`)

Campos novos, opcionais no schema com `default` (configs salvas antes continuam válidas e se comportam como hoje):

- `controls: { key: string; name: string; idealOffsetMinutes: number }[]` — padrão `[]`; 0 a 30 itens.
  - `key`: `ch_` + 8 caracteres `[a-z0-9]` (`newControlKey`, como `newSpecialKey`), estável, nunca reaproveitada.
  - `name`: 1 a 20 caracteres, único sem diferenciar maiúsculas **entre especiais e controles juntos**; padrão CH1, CH2…
  - `idealOffsetMinutes`: inteiro 0 a 1440 — tempo ideal **desde a largada do piloto** até o CH (acumulado). Na tela é digitado como `h:mm`.
  - Ordem da lista = ordem do percurso; offsets devem ser não decrescentes (erro "Os tempos ideais dos CH precisam estar em ordem crescente.").
- `chPenalty` — padrão `{ latePerMinuteMs: 30000, earlyPerMinuteMs: 30000, toleranceMinutes: 0, maxLateMinutes: null }`.
  - `latePerMinuteMs`, `earlyPerMinuteMs`: inteiros 0 a 600000 (até 10 min por minuto).
  - `toleranceMinutes`: inteiro 0 a 60.
  - `maxLateMinutes`: inteiro 1 a 1440 ou `null` (sem limite).
- O modelo pronto `ENDURO_TEMPLATE` continua sem CH (`controls: []`) e com o `chPenalty` padrão.
- Congelamento e versões: iguais ao ADR 0010 (qualquer tempo digitado congela; mudar depois gera versão com motivo).

## Cálculo (motor, função pura)

Entradas novas em `EnduroEntry`: `startMinute: number | null` (minuto do dia, no fuso do evento, da largada do piloto no grid; `null` = sem grid/fora do grid) e `controls: Record<string, number>` (horário de passagem como **minuto do dia** 0–1439 no fuso do evento, por `controlKey`).

Por CH, para piloto com `startMinute` e passagem digitada:
- `ideal = startMinute + idealOffsetMinutes`; `deviation = passage - ideal` (minutos inteiros; positivo = atraso, negativo = adiantamento). Passagem que "vira o dia" não é tratada (prova acontece no mesmo dia; documentar).
- `late = max(0, deviation - toleranceMinutes)`, `early = max(0, -deviation - toleranceMinutes)`.
- `penaltyMs = late * latePerMinuteMs + early * earlyPerMinuteMs`.
- Se `maxLateMinutes !== null` e `deviation > maxLateMinutes` → piloto **fora do tempo máximo** em algum CH.

Por piloto:
- `chPenaltyMs` = soma das penalidades dos CH.
- **Completou** = tem tempo em todas as especiais **e** passagem em todos os CH **e** `startMinute !== null` (quando há CH) **e** não estourou o atraso máximo.
- `totalMs = soma das ES + chPenaltyMs`; diferença para o líder e pontos como hoje; desempate inalterado (compara só especiais).
- Status novo `'OUT_OF_TIME'` (estourou o atraso máximo): sem posição e sem pontos, listado **depois** dos `INCOMPLETE`. Ordenação dos não classificados como hoje.
- Saída por linha ganha `controls: ({ passage: number; deviation: number; penaltyMs: number } | null)[]` (na ordem da config; `null` = sem passagem ou sem largada) e `chPenaltyMs: number`.
- Sem CH na config, o resultado é idêntico ao de hoje (testes existentes continuam passando sem alteração).

## Armazenamento (API)

Reusar `enduro_stage_times` (append-only, auditoria, oficialização, lock do grid e fila do front já existem): a passagem do CH é gravada com `specialKey = <controlKey>` e `timeMs = minuto do dia * 60000` (0 a 86 340 000). O schema de gravação passa a aceitar: chave `es_…` com `timeMs` 1 000 a 86 400 000 (como hoje) **ou** chave `ch_…` com `timeMs` múltiplo de 60 000 entre 0 e 86 340 000 (mensagem "Horário inválido."). Correção com motivo, 409 com dia oficial e demais regras: iguais.

- O minuto de largada vem de `enduro_start_positions.startAt` convertido para minuto do dia no fuso do evento (o grid usa intervalos múltiplos de 30 s: **truncar** para o minuto; documentar).
- Grade (`EnduroGridDto`): ganha `controls: { key; name; idealOffsetMinutes }[]`, `chPenalty`, `startGridGenerated: boolean`, e por linha `startAt: string | null` (ISO), `controls: Record<string, number>` (minuto do dia digitado) e no `result`: `chPenaltyMs`, `controls` (detalhe do motor) e `status` incluindo `'OUT_OF_TIME'`.
- Snapshot oficial ENDURO: acrescenta `controls`, `chPenalty` e por linha `startAt`, passagens, `chPenaltyMs` (campos opcionais na leitura, para snapshots antigos).
- PDF e planilha oficiais do Enduro: coluna **Penal. CH** antes de **Total** quando a config tiver CH (formato `+m:ss`); status "Fora do tempo máximo" para `OUT_OF_TIME`. A planilha também traz uma coluna por CH com o horário de passagem (`HH:mm`).
- Ranking do campeonato: inalterado (usa posição/pontos).

## Telas

### Regras da categoria Enduro (`category-rules`)
- Seção **Controles de horário (CH)**: lista com Nome e "Tempo ideal desde a largada" (`h:mm`), botões adicionar/remover/subir/descer, como a lista de especiais.
- Seção **Penalidade nos CH**: "Por minuto de atraso" e "Por minuto de adiantamento" (`m:ss`), "Tolerância (min)", "Atraso máximo (min)" com opção "Sem limite".
- Validação pelo schema do motor; mesmas mensagens.

### Grade de tempos do Enduro (`enduro-times`)
- Depois das colunas das especiais: uma coluna por CH (cabeçalho com nome e "ideal +h:mm"), coluna **Largada** (horário do grid, só leitura) no início, e coluna **Penal. CH** antes de **Total**.
- Célula de CH: duas caixas `[hh]:[mm]` (só dígitos, 2 cada, pulo automático hh→mm→próxima célula), mesmo comportamento das caixas de tempo (gravação ao sair da célula, correção com motivo, colar `09:47` distribui, somente leitura no oficial, `aria-label` "CH1 do nº 12, hora/minuto").
- Abaixo da célula preenchida, em texto pequeno, o desvio: "+2 min" / "−1 min" / "no horário".
- Sem grid gerado e com CH na config: as células de CH ficam desabilitadas e aparece o aviso "Gere o grid de largada para lançar os CH." com link para a tela do grid do dia. Piloto fora do grid: células de CH desabilitadas com "Fora do grid".
- Status "Fora do tempo máximo" na coluna de posição.

## Fora do escopo

Intercalar CH e ES numa ordem única de percurso (as listas são separadas); passagem após a meia-noite; CH com segundos; adiantamento permitido em CH final; resultado acumulado entre dias.

## Testes

- Motor: sem CH = igual a hoje; atraso/adiantamento/tolerância; atraso máximo → OUT_OF_TIME; CH faltando → INCOMPLETE; sem largada → INCOMPLETE; desempate não considera CH; schema (defaults, offsets crescentes, nomes únicos entre ES e CH, limites).
- API: gravar CH (chave `ch_`, validações), grade com largada/penalidade, oficializar com CH (snapshot, PDF, planilha), config antiga sem CH continua válida.
- Front: regras (adicionar CH, penalidade), grade (caixas hh:mm, desvio, sem grid desabilita, fora do grid, coluna Penal. CH).
