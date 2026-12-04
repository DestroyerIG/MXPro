# Enduro: tempo em campos separados e downloads na grade

Mudança pequena, só no front (`apps/web/src/app/features/organizer/results/enduro-times/`). API e banco não mudam.

## Por quê

Na grade de tempos do Enduro, a pessoa digita o tempo do cronômetro externo numa caixa de texto única e precisa acertar os separadores (`4:05.300`). Isso gera erros de formato na hora de lançar. Além disso, depois de oficializar, o PDF e a planilha só podem ser baixados em outra tela.

## O que muda

### 1. Cada célula vira três caixinhas: minutos, segundos e milésimos

```
[ 4 ]:[ 05 ].[ 300 ]
 min   seg    mil
```

- Cada caixinha aceita só dígitos. Qualquer outro caractere é descartado ao digitar. Os separadores `:` e `.` são texto fixo entre as caixas.
- Limites de tamanho: minutos até 4 dígitos (o máximo de 24 h é 1440 min), segundos 2 dígitos, milésimos 3 dígitos.
- Pulo automático:
  - com 2 dígitos nos segundos, o foco vai para os milésimos;
  - com 3 dígitos nos milésimos, o foco vai para os minutos da próxima especial do mesmo piloto e, se for a última, para a primeira especial do piloto seguinte, como na navegação que já existe.
  - O Tab continua funcionando normalmente.
- Caixa vazia conta como zero quando pelo menos uma das três está preenchida:
  - minutos vazios = 0;
  - milésimos vazios = `000`.
- Milésimos com menos de 3 dígitos completam à direita, como na notação decimal: `3` = 300 e `30` = 300. Ao sair da célula, mostrar os milésimos com 3 dígitos.
- As três caixas vazias equivalem à caixa vazia de hoje: o mesmo comportamento atual para limpar o tempo.
- Converter as três caixas para a string `m:ss.mmm` e passar por `parseTimeInput` (`packages/shared/src/time-input.ts`), que é a mesma validação e as mesmas mensagens de hoje.
  - Segundos ≥ 60 dão erro na própria célula.
  - Nada de segunda regra de validação.
- A gravação acontece quando o foco sai da célula, ou seja, do grupo das três caixas, e não ao passar de uma caixa para outra dentro dela. Debounce, fila, novas tentativas, correção com motivo e oficialização ficam iguais.
- Valor já salvo aparece distribuído nas três caixas. Tempo de 1 h ou mais aparece em minutos: 1:02:05.300 vira `62`:`05`.`300`.
- Acessibilidade:
  - cada caixa tem `aria-label` próprio, por exemplo "ES1 do nº 12, minutos", "…, segundos" e "…, milésimos";
  - o grupo tem `role="group"`;
  - a mensagem de erro continua ligada à célula.
- Em modo somente leitura (oficial), as três caixas ficam `readonly`.

### 2. Baixar PDF e planilha na própria grade

- Quando a grade estiver **oficial** (`officialResultId` presente) e o usuário for ORGANIZER, mostrar os botões **"Baixar PDF"** e **"Baixar planilha"** perto do status oficial e do botão Reabrir.
- Isso inclui o momento logo depois de clicar em Oficializar, quando a grade recarrega e passa a oficial.
- Usar o `ResultsApi.downloadOfficial(eventId, officialResultId, 'pdf' | 'xlsx')` que já existe.
- Enquanto um download estiver em andamento, os dois botões ficam desabilitados, como em `result-review.ts`.
- SECRETARY não vê os botões, porque a rota é só do organizador.

## Fora do escopo

- Caixa de horas.
- Mudanças na API.
- Motocross.
