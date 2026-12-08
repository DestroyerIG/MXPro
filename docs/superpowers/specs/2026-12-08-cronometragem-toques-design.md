# Toques seguros na cronometragem e piloto atrasado no grid do Enduro

Data: 2026-12-08. Origem: ensaio de prova sem internet feito no build de produção (service worker, API e servidor web
derrubados). A parte offline passou: 18 lançamentos, recarga no meio, sincronização sem duplicata. Os problemas
encontrados foram de **toque**, e entram aqui junto com uma pendência do Enduro.

## Por quê

Cronometragem é a parte crítica (`docs/arquitetura.md`, princípio 1: nunca perder um lançamento). Um toque que cai no lugar errado vira volta errada na prova. No
ensaio isso aconteceu duas vezes:

1. **Avisos por cima dos cartões.** Os avisos rápidos da tela de pista ("Volta de 0:01.1 no #19, abaixo da mínima…
   Toque repetido? [Desfazer]", "Penalidade de +10 s aplicada…", "#05 desclassificado", "Bandeirada registrada",
   "Desfeito: …") usam o toast global, que flutua no rodapé por cima dos cartões dos pilotos. Quando um aviso fecha,
   os outros mudam de lugar e o toque seguinte cai no cartão errado: 2 passagens indevidas no #63, e 2 toques em
   cartão foram engolidos por um aviso. O botão "Desfazer" de um aviso também fica por cima dos cartões.
2. **Tela baixa** (notebook 1366×577, tablet deitado). Cabeçalho, faixa de avisos de altura fixa (`h-24`, quase
   sempre vazia) e o botão "Piloto fora da lista" ocupam a altura. Só cabe uma fileira de cartões. A segunda fica
   cortada rente à barra de ações, e um toque no #14 caiu em "Penalidade".

O Enduro tem uma pendência aberta desde o ADR 0010. O piloto confirmado depois do grid fica "fora do grid", e com CH
na config sai como "Não completou". Quando já há passagem de CH lançada, o grid não pode mais ser gerado de novo. A
recomendação aceita pelo usuário é **incluir no fim do grid**, o costume do enduro: quem chega atrasado larga por
último.

## Objetivos

- **A. Avisos fora dos cartões.** Na tela de pista, nenhum aviso cobre um cartão de piloto, e nada muda de lugar
  embaixo do dedo. Os avisos rápidos aparecem dentro da **faixa de avisos reservada** que a tela já tem (`data-notices`,
  altura fixa e rolagem própria). O toast global flutuante não aparece nessa tela. Os textos, as ações (Desfazer) e
  as durações continuam os mesmos.
- **B. Tela baixa.** Em 1366×577 e em 1280×720 deitado, ao abrir uma bateria com 6 pilotos, as **duas primeiras
  fileiras de cartões** aparecem inteiras sem rolar. Para isso, tira-se a altura que sobra no cabeçalho e na faixa de
  avisos nas telas baixas. A faixa continua com altura fixa: nada empurra os cartões quando chega aviso. A barra de
  ações (BANDEIRADA etc.) continua fixa. O tablet de pé (`tall:`) não muda.
- **C. Incluir no fim do grid (Enduro).** Na tela do grid do Enduro (categoria × dia), cada piloto confirmado que
  está fora do grid ganha o botão **"Incluir no fim do grid"**. Ele entra na última posição. O horário de largada
  segue a mesma regra do grid (mesmo intervalo e mesmo número de pilotos por horário, continuando a sequência). Isso
  funciona **mesmo com passagem de CH lançada**, que é justamente o caso que trava o "gerar de novo".

## Não objetivos

- Não mudar a sincronização, a fila offline nem o backoff. O "tudo enviado" em até 30 s depois que o servidor volta é
  aceitável.
- Não mudar o toast global nas outras telas (painel, inscrição etc.).
- Enduro: não tratar CH depois da meia-noite nem acumulado entre dias (ficam como estão, decisão do usuário).

## Decisões

- **A:** a tela de pista mostra a lista do `ToastService` dentro da faixa de avisos, em ordem estável: o aviso novo entra no fim da faixa, e os que já estão na tela não mudam de lugar.
  Enquanto a tela de pista estiver aberta, o `ToastOutlet` global não desenha nada. Proposta: um sinal no
  `ToastService` do tipo "há um anfitrião local", ligado pela tela de pista ao abrir e desligado ao sair. O
  implementador pode escolher outro mecanismo equivalente, desde que o outlet global volte a funcionar ao sair da
  tela. O `aria-live` continua a anunciar os avisos (a faixa ou o outlet, um dos dois, sem anunciar duas vezes). O
  `--toast-offset` e o `--toast-inset-right` deixam de ser necessários na tela de pista. Se nada mais os usar,
  saem.
- **B:** critério medido, não pixel do PDF. Em tela baixa (fora de `tall:`):
  - cabeçalho mais compacto (badges de conexão em linha, relógio menor);
  - faixa de avisos menor que `h-24`, ainda fixa e com rolagem própria;
  - nenhum cartão parcialmente coberto pela barra de ações sem possibilidade de rolar (o conteúdo da região do meio
    tem folga no fim, igual à altura de toque).
  Os alvos de toque continuam grandes (cartões e botões de pista sem diminuir).
- **C:** API `POST /api/events/:id/enduro/:eventCategoryId/:day/grid/append` com corpo `{ registrationId }`
  (organizador e secretaria, como o gerar).
  - **Validações:**
    - inscrição CONFIRMED da categoria e ainda fora do grid do dia;
    - grid já gerado, senão 409 `ENDURO_GRID_NOT_GENERATED` "Gere o grid antes de incluir pilotos.";
    - dia não oficializado e evento não encerrado nem cancelado, com as mesmas mensagens do gerar;
    - piloto já no grid: 409 `ALREADY_IN_GRID` "Este piloto já está no grid.";
    - inscrição não confirmada ou de outra categoria: 409 `REGISTRATION_NOT_CONFIRMED` "Só piloto com inscrição
      confirmada entra no grid.".
  - **Execução:**
    - roda sob o mesmo advisory lock do gerar e da gravação de tempos;
    - posição = maior + 1; `startAt` = `enduroStartTimes(firstStartAt, intervalSeconds, ridersPerSlot, n+1)[n]`;
    - devolve o `EnduroStartGridDto` atualizado;
    - auditoria `enduro_grid.append` com o id da inscrição, a posição e o horário.
  - **Efeitos derivados:**
    - o grid deixa de aparecer como "desatualizado" (`stale`) quando todos os confirmados estão nele;
    - o PDF do grid passa a trazer o piloto;
    - com o piloto no grid, a largada dele vale para o CH e para o resultado, como para os outros.
- **C, front:** na lista "fora do grid" da tela do grid do Enduro, o botão "Incluir no fim do grid" fica em cada
  linha. Ele pede confirmação curta com o horário que o piloto vai receber ("#88 Lucas Andrade larga às 10:42, no fim
  do grid."). Erros da API aparecem em toast.

## Fica para o construtor

- O desenho exato do cabeçalho compacto, desde que respeite os critérios de B.
- Onde mora o sinal de anfitrião local, desde que respeite A.
