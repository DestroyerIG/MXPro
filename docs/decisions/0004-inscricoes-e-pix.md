# ADR 0004 — Inscrições, número de largada e reserva de vaga com Pix

- **Status:** aceita
- **Data:** 2026-11-21
- **Contexto:** `docs/arquitetura.md` §4.2 (inscrição e check-in), §5.5 (pagamentos) e §5.7 (LGPD). O escopo não
  define conta do piloto, quem escolhe o número, inscrição em mais de uma categoria nem reserva de vaga. Essas
  regras foram decididas com o responsável pelo projeto antes da implementação.

## Decisões confirmadas

| Tema | Regra |
|---|---|
| Conta do piloto | A **primeira inscrição cria a conta** (e-mail e senha, perfil Piloto). Nas próximas, o piloto só entra. A conta é a base da área do piloto (histórico, "Ver meus resultados"). |
| Número de largada | O **piloto informa** o número que usa na moto. O sistema recusa número já usado na mesma categoria do evento. A **secretaria pode trocar** depois, com registro de quem trocou e quando. |
| Mais de uma categoria | Permitido: **uma inscrição por categoria**, cada uma com seu pagamento e seu número. |
| Reserva de vaga | O Pix vale **30 minutos** e **segura a vaga** (e o número) nesse tempo. Se vencer, vaga e número ficam livres e o piloto pode gerar um Pix novo. |

## Modelo de dados (migration `inscricoes_pagamentos`)

- **`Registration`** (piloto × categoria do evento). Status:
  - `PENDING_PAYMENT`: aguardando o Pix; tem `holdExpiresAt`.
  - `CONFIRMED`: pagamento confirmado.
  - `EXPIRED`: o Pix venceu sem pagamento.
  - `CANCELED`: cancelada.

  A vistoria (`PENDING`, `APPROVED`, `REJECTED`) é separada do pagamento. O valor é **copiado** da categoria na hora
  da inscrição: mudar o preço depois não altera inscrições já feitas.
- **`Payment`**: cobrança Pix, com gateway, id no gateway, valor em centavos, "copia e cola" e vencimento. Uma
  inscrição pode ter várias, porque o piloto gera outro Pix quando o anterior vence.
- **`PaymentWebhookEvent`**: cada notificação do gateway é guardada como chegou.
- **`Consent`**: registra o que o piloto aceitou, qual versão do texto, quando e de onde:
  - a **política de privacidade**, aceita na conta;
  - o **termo de responsabilidade**, aceito em cada inscrição.

## Regras garantidas pelo próprio banco

Mesmo que um service erre, o PostgreSQL recusa:

- **Número de largada:**
  - é texto de 1 a 3 dígitos, porque **"05" e "5" são placas diferentes** (a tela de pista já usa texto);
  - é único por categoria do evento entre as inscrições **ativas** (aguardando pagamento ou confirmadas). Esse é um
    índice único **parcial**: inscrições vencidas ou canceladas ficam no histórico sem prender o número.
  - **Atualização (09/12/2026):** o número **pode repetir** na categoria para pilotos diferentes (pedido do
    contratante). O índice saiu (migration `20261209200000_numero_largada_repetido`); a pista mostra o primeiro nome
    junto do nº repetido, o nº digitado "fora da lista" que bate com mais de um piloto fica para vincular à mão, e
    a revisão do resultado acha o piloto pelo `registrationId` da linha.
- **Um piloto, uma inscrição ativa por categoria:** também por índice parcial. Depois de vencida, ele pode se
  inscrever de novo.
- **Prazo de reserva:** só existe em `PENDING_PAYMENT`, e é obrigatório nesse status. `CONFIRMED` exige data de
  confirmação.
- **Categoria do mesmo evento:** a inscrição aponta para uma categoria do próprio evento, por FK composta, como nas
  baterias.
- **Uma cobrança Pix em aberto por inscrição.**
- **Webhook idempotente:** a mesma notificação (mesmo id de evento do gateway) não é gravada duas vezes.
- **Consentimento:** o termo de responsabilidade sempre aponta para uma inscrição; a política de privacidade nunca
  aponta.
- **Histórico protegido:** inscrição, pagamento e consentimento não são apagados em cascata. Uma categoria com
  inscrições, mesmo vencidas, **não sai do evento** (`409 CATEGORY_HAS_REGISTRATIONS`).

## Vencimento da reserva

O índice único não pode depender do relógio, porque `now()` não é permitido em índice. Por isso, uma inscrição
`PENDING_PAYMENT` com o prazo vencido continua prendendo o número **até ser marcada `EXPIRED`**. A API faz essa
marcação **antes** de checar vagas e números, dentro da mesma transação da nova inscrição: o piloto nunca é
recusado por uma reserva que já venceu. Uma rotina periódica de limpeza pode vir depois; ela não é necessária para
a regra funcionar.

## API de inscrição (passo 6.4)

- **Conta e sessão:**
  - a inscrição pelo link público cria a conta do piloto (nome completo, e-mail, senha de 8 caracteres ou mais e
    aceite da política de privacidade) e **já abre a sessão**;
  - quem já tem conta entra antes;
  - e-mail já cadastrado é recusado no campo, com o pedido de entrar com ele. O sistema não junta contas sozinho;
  - a equipe logada não se inscreve (precisa da conta de piloto).
- **Tudo ou nada:** conta, consentimentos e inscrição são gravados numa única transação. Número ocupado ou vaga
  esgotada não deixam conta criada pela metade.
- **Trava por categoria** (`pg_advisory_xact_lock`): as checagens de inscrições abertas, reservas vencidas, número
  livre e vaga rodam com a categoria travada, então a última vaga disputada ao mesmo tempo vai para uma pessoa só.
  Os índices únicos parciais continuam como última barreira.
- **Inscrição gratuita** (valor 0): é confirmada na hora, sem Pix.
- **Mercado Pago fora do ar na hora da inscrição:** a inscrição fica reservada por 30 minutos, a resposta traz o
  motivo e o piloto pede o Pix de novo pela tela.
- **"Gerar novo Pix" depois de vencida:** volta a reservar por 30 minutos, se as inscrições ainda estiverem abertas,
  o número estiver livre e houver vaga.
- **Quem vê uma inscrição:** o próprio piloto e a equipe (organizador e secretaria). Para outro piloto, a resposta é
  404, sem revelar que a inscrição existe.

## Lista de inscritos, vistoria e troca de número (passo 6.6)

- **A lista da equipe:**
  - não mostra reservas vencidas sem pagamento, porque são só tentativas;
  - mostra **"pago sem vaga"**, com destaque, e as inscrições canceladas.
- **Vistoria:** só em inscrição **confirmada** (paga). Registra quem e quando, e pode voltar para pendente.
- **Troca do nº de largada pela equipe:**
  - motivo obrigatório;
  - mesma trava e mesmas checagens da inscrição;
  - cada troca vai para a tabela **`audit_logs`** (antes, depois, motivo, quem e quando). A tabela só cresce: o
    sistema nunca altera nem apaga um registro.
- **Painel do evento:**
  - inscritos = confirmadas + reservas no prazo;
  - pagos = confirmadas;
  - bateria com pilotos aparece como "grid pendente" até o grid existir.
- **Resolver um "pago sem vaga"** (confirmar como exceção ou estornar) pelo sistema chega com o Financeiro. Até lá,
  a secretaria fala com o piloto.

## Troca de categoria e diferença de valor (pedido do contratante, 09/12/2026)

O piloto se inscreveu na categoria errada e o **organizador** troca (migration `troca_categoria`).

- **Quem e quando:** só o organizador, com motivo (auditoria `registration.category.change` com categoria e valor
  antes/depois). Só inscrição ativa (confirmada ou aguardando pagamento), em evento não encerrado, para outra
  categoria do mesmo evento, com vaga e sem outra inscrição ativa do piloto nela. Piloto que **já tem tempo lançado**
  (passagem ou tempo de enduro) não troca: mudaria resultado registrado.
- **Valor:** a inscrição passa a valer o preço da categoria nova (`entryFeeCents`). A posição no grid antigo sai (o
  grid da nova fica desatualizado até gerar de novo). Cobrança em aberto, com o valor antigo, vence.
  - **Aguardando pagamento:** o piloto gera outro Pix, já no preço novo. Categoria nova gratuita: confirma na hora.
  - **Confirmada:** continua confirmada. A diferença é um **saldo derivado**, nunca guardado:
    `saldo = valor − pagamentos recebidos + devolvido`. Positivo: falta pagar; negativo: devolver.
- **Diferença a pagar:** o organizador gera o **Pix da diferença** (`payments.purpose = CATEGORY_DIFFERENCE`), que vale
  48 h, na forma de recebimento atual (Mercado Pago ou Pix manual), e manda ao piloto por **WhatsApp** ou **e-mail**
  com a mensagem pronta. O link do WhatsApp abre a conversa com o número do cadastro do piloto (sem número, o
  organizador escolhe o contato). Pago (webhook ou
  consulta), só o pagamento muda: a inscrição não é confirmada de novo nem cancelada no estorno. A equipe também pode
  dar baixa no que recebeu por fora, com motivo: Pix manual em aberto vira pago; Pix do Mercado Pago em aberto vence
  e a baixa vira um pagamento `manual`.
- **Diferença a devolver:** o organizador devolve **fora do sistema** e registra a devolução, com motivo
  (`registrations.refunded_cents`, só cresce, nunca negativo).

## Grid de largada (passo 6.7)

- **Quem entra:** **todos os inscritos pagos** (confirmados) das categorias da bateria. Decisão do responsável pelo
  projeto: a vistoria é conferida na largada. No grid, quem não tem vistoria aprovada aparece sinalizado e continua
  na lista.
- **Ordem:** segue a **regra de largada** das regras da prova da categoria, calculada pelo motor de regras
  (`buildGrid`, função pura):
  - **Sorteio:** embaralhamento Fisher-Yates com gerador pseudoaleatório semeado. A **semente** (31 bits, gerada
    com `crypto.randomInt`) fica gravada na bateria. Com ela e os mesmos inscritos, o motor refaz **exatamente** o
    mesmo grid (auditoria). A ordem em que o banco devolve os inscritos não influencia o resultado.
  - **Ordem de inscrição:** quem fez a inscrição primeiro larga na frente.
- **Bateria com categorias de regras diferentes** (uma por sorteio, outra por ordem de inscrição): o sistema
  **recusa** e pede para alinhar as regras, em vez de adivinhar.
- **Gerar de novo:** substitui o grid enquanto a bateria não largou. Cada geração vai para a auditoria (antes e
  depois: método, semente e números).
- **Grid desatualizado:** quando os pagos de agora não batem com o grid (alguém pagou depois ou uma inscrição saiu).
  A tela lista quem ficou de fora; o painel só mostra a bateria como **"Pronta"** com o grid em dia.

## Fica para os próximos passos

- **Gateway:** definido depois deste ADR: **Mercado Pago**, na conta do contratante conectada por OAuth (ver
  [ADR 0005](0005-mercado-pago-oauth.md)). Não haverá gateway falso em produção. Os testes automáticos usam uma
  versão simulada da API do Mercado Pago, sem rede.
- **Pagamento depois do vencimento:** quando o Pix é pago depois de a reserva vencer, a inscrição é confirmada se
  ainda houver vaga e o número estiver livre. Se não houver, o caso vai para a secretaria, como "pago sem vaga",
  para estorno ou exceção. Essa regra será detalhada no passo da cobrança Pix.
- **Dados do piloto:** os do escopo (nome, número, categoria, moto, equipe e aceite do termo) e, desde 10/12/2026,
  o **WhatsApp**, pedido pelo contratante para avisar o piloto de diferença de valor (troca de categoria). Fica no
  **cadastro do piloto** (`users.whatsapp`, só dígitos com DDI, ex.: `5583999990000`; o banco confere o formato): um
  número por pessoa, que o piloto muda em **Meu perfil** e que vale para todas as inscrições dele. É obrigatório no
  formulário público (vem preenchido para quem já tem; o número digitado vira o do cadastro) e opcional na inscrição
  manual (em branco, mantém o que o piloto tinha); só a equipe e o próprio piloto veem. A primeira versão gravava na
  inscrição; a migration `20261210150000_whatsapp_no_perfil` levou o número mais recente de cada piloto. A política
  de privacidade passou a citá-lo (versão `2026-12`). **CPF e data de nascimento** entram somente quando houver
  motivo concreto, como uma exigência do gateway, documento do seguro ou idade mínima de categoria (LGPD: coletar o
  mínimo).
