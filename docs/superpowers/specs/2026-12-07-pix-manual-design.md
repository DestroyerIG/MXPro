# Pix manual e baixa manual de pagamento — design

## Por quê

O contratante pode não ter (ou não querer usar) o Mercado Pago conectado. Sem ele, hoje a inscrição paga pelo
link não tem como ser paga nem confirmada; a reserva vence em 30 min. Também não há como a secretaria dar baixa
em quem pagou por fora (dinheiro, Pix direto). O CLAUDE.md (§5.5) já prevê a "baixa manual da secretaria/
organizador, auditada".

## Abordagens

| Opção | Escolha |
|---|---|
| A. Só baixa manual auditada | Menor; o piloto não vê como pagar. |
| **B. Pix manual completo** (chave do organizador + QR com valor + comprovante por WhatsApp + baixa manual) | **Escolhida pelo usuário.** |

## Decisões

### 1. Configuração (Financeiro, só ORGANIZER)
- **Forma de recebimento** (`paymentMode`): `MERCADO_PAGO` (padrão atual) ou `MANUAL_PIX`. Escolha explícita do
  organizador; o sistema não troca sozinho.
- Dados do Pix manual: **chave Pix** (e-mail, telefone +55…, CPF/CNPJ só dígitos ou chave aleatória UUID; até
  77 caracteres), **nome do recebedor** (até 25 caracteres, padrão BR Code), **cidade** (até 15 caracteres) e
  **WhatsApp para comprovante** (opcional, só dígitos com DDI, ex.: 5583999990000).
- `MANUAL_PIX` só pode ser escolhido com chave, nome e cidade preenchidos (400 com mensagem pt-BR).
- Guardar em `settings` (single-tenant): colunas `payment_mode`, `manual_pix_key`, `manual_pix_name`,
  `manual_pix_city`, `manual_pix_whatsapp`. Alteração auditada (`settings.payment.update`).

### 2. Cobrança no modo Pix manual
- O MXPro gera o **BR Code estático com valor** (padrão EMV do Banco Central: Payload Format, Merchant Account
  `br.gov.bcb.pix` + chave, MCC 0000, moeda 986, valor, país BR, nome, cidade, `txid` no campo 62/05, CRC16-CCITT
  0x1021 inicial 0xFFFF). Função pura em `packages/shared` com testes contra exemplos conhecidos.
- `txid` = código curto da inscrição (até 25 caracteres alfanuméricos, ex.: os 25 primeiros hex do id sem hífens,
  em maiúsculas) — o mesmo código aparece na tela e na mensagem de WhatsApp.
- `Payment` com `provider = "manual_pix"`, `providerChargeId = registrationId` (uma cobrança por inscrição),
  `pixCopyPaste` = BR Code, `expiresAt` = fim da reserva. Sem chamada externa.
- **Reserva de 48 horas** no modo manual (`MANUAL_PIX_HOLD_HOURS = 48`) — na criação da inscrição e na
  renovação. No modo Mercado Pago continua 30 min.
- Pedir o Pix de novo enquanto vale devolve o mesmo BR Code. Se o organizador trocar a chave, as cobranças em
  aberto continuam com o código antigo (o piloto pode renovar depois do vencimento).
- O modo vale na hora de gerar a cobrança: trocar o modo não altera cobranças já criadas.
- Dados do Pix manual inválidos/incompletos: 409 `MANUAL_PIX_INVALID` antes de reservar a vaga (na inscrição e
  na renovação); nada é criado.

### 3. Tela de pagamento do piloto
- Modo manual: QR + "copia e cola" (componentes atuais), chave Pix, nome do recebedor, código da inscrição e o
  aviso **"Depois de pagar, envie o comprovante. A organização confirma sua inscrição."**
- Botão **"Enviar comprovante pelo WhatsApp"** (só com número configurado): `https://wa.me/<número>?text=` com
  "Comprovante da inscrição <código> – <nome do evento>". Sem nome/CPF/e-mail do piloto na URL.
- A tela continua consultando o status e muda sozinha para **"Inscrição confirmada!"** quando a baixa acontece.
  No modo manual não há consulta ao gateway.
- O DTO do pagamento ganha `mode: 'MERCADO_PAGO' | 'MANUAL_PIX'` e, no manual, `manual: { key, name, whatsapp | null, code }`.

### 4. Baixa manual (ORGANIZER e SECRETARY)
- `POST /api/events/:id/registrations/:registrationId/confirm-payment` `{ reason }` (motivo obrigatório,
  3–200 caracteres; o front preenche "Comprovante conferido", editável).
- Vale para inscrição **PENDING_PAYMENT** (com ou sem cobrança) e **EXPIRED**:
  - EXPIRED só confirma se ainda houver vaga e o número estiver livre (mesma checagem da renovação, sob o lock
    da categoria); senão 409 "Não há mais vaga ou o número foi ocupado nesta categoria.".
  - CONFIRMED → 409 "Esta inscrição já está confirmada."; CANCELED → 409.
- Efeito (uma transação, inscrição travada; toda mudança de cobrança é condicional ao estado lido):
  - Pix manual em aberto (`manual_pix`, o nosso BR Code) → PAID.
  - Pix do Mercado Pago em aberto → **EXPIRED** (sai de "em aberto"; não é marcado pago, porque o dinheiro
    não passou por ele) e a baixa cria um `Payment` `provider = "manual"`, PAID, `pixCopyPaste = ""`.
  - Sem cobrança → `Payment` `provider = "manual"`, PAID. Já havia pagamento recebido ("pago sem vaga") → não
    cria outro.
  - Inscrição → CONFIRMED (`confirmedAt`, `holdExpiresAt = null`). AuditLog `registration.payment.manual` com
    quem, motivo, valor, status e cobrança anteriores.
- Duplicidade e estorno (webhook do Mercado Pago):
  - MP informa PAGO numa cobrança cuja inscrição já está CONFIRMED por outro pagamento (ex.: o piloto pagou o
    QR do MP depois da baixa em dinheiro): a cobrança vira PAID, a inscrição não muda, AuditLog
    `registration.payment.duplicate` + aviso no log, para a organização ver a cobrança em dobro e estornar.
  - MP informa ESTORNO (ou chargeback) de uma cobrança e a inscrição tem OUTRO pagamento recebido: a cobrança
    vira REFUNDED, a inscrição continua como está, AuditLog `registration.payment.refund_ignored` + aviso no
    log. Sem outro pagamento, o estorno continua cancelando a inscrição.
- Corridas: renovação do Pix e geração de cobrança travam a inscrição e conferem de novo o estado dentro da
  transação; perderam a corrida para uma baixa → 409 (`ALREADY_CONFIRMED`, `PAYMENT_RECEIVED`,
  `REGISTRATION_NOT_PENDING` ou `PAYMENT_CHANGED`), nunca sobrescrevem a confirmação.
- Funciona em qualquer modo (dinheiro na secretaria com Mercado Pago ativo também).
- Inscrição de Mercado Pago com Pix em aberto: o QR do MP continua pagável até vencer — risco de cobrança dupla
  é do operador (fica registrado como duplicidade, ver acima); o diálogo avisa "Confira o comprovante antes de
  confirmar."
- Lista de inscritos da equipe: além das ativas e canceladas, mostra as **vencidas que têm cobrança de Pix
  manual** (qualquer status da cobrança): o QR é estático e continua pagável depois das 48 h, então o
  comprovante pode chegar atrasado. Vencidas do Mercado Pago sem pagamento (desistências) continuam ocultas;
  "pago sem vaga" continua aparecendo.
- Front: na lista de inscritos, botão **"Confirmar pagamento"** nas linhas "Aguardando pagamento" e
  "Vencida"; diálogo com valor, motivo e "Confirmar"; toast "Pagamento confirmado".

## Fora do escopo
- Upload de comprovante no sistema; conciliação com extrato; estorno manual.
