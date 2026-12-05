# Excluir evento (com tudo o que ele tem)

## Por quê

Hoje só um rascunho sem categorias nem baterias pode ser excluído (`DELETE /api/events/:id` → `409 EVENT_NOT_DELETABLE`); o resto só pode ser cancelado. O usuário quer poder excluir **qualquer** evento, inclusive com inscrições, pagamentos, tempos e resultados oficiais (opção B, escolhida pelo usuário ciente de que apaga histórico de cronometragem/pagamentos e muda o ranking do campeonato).

Isso abre uma exceção consciente aos princípios 2 e 3 (append-only/auditoria) **somente para a exclusão do evento inteiro**. Registrar como ADR curto `docs/decisions/0011-excluir-evento.md`.

## Regras

- **Quem:** só ORGANIZER (já é assim na rota).
- **Qualquer status** (rascunho, publicado, encerrado, cancelado) pode ser excluído.
- **Confirmação no corpo:** `DELETE /api/events/:id` passa a exigir `{ confirmName: string }` igual ao nome do evento (comparação com `trim()`, sensível a maiúsculas). Diferente → `400 EVENT_NAME_MISMATCH` "Digite o nome do evento exatamente como aparece para confirmar." (Validação Zod em `@mxpro/shared`.)
- **Prévia:** `GET /api/events/:id/deletion-summary` (ORGANIZER) → `{ eventName, categories, heats, registrations, payments, paidPayments, pendingPayments, timingEvents, enduroTimes, officialResults, championshipName: string | null }` (contagens inteiras).
- **O que é apagado, numa transação só:** tudo ligado ao evento — inscrições, pagamentos (e `PaymentWebhookEvent` ligados a esses pagamentos, se houver vínculo), grid de baterias, `TimingEvent`, tempos do enduro (`enduro_stage_times`), grid do enduro, resultados oficiais, versões de regras, baterias, categorias do evento, patrocinadores e o próprio evento. A ordem respeita os `onDelete: Restrict`.
- **Consentimentos (LGPD):** NÃO são apagados; `Consent.registrationId` vira `null` (prova do consentimento do usuário continua). Se a coluna não for anulável, a migração a torna anulável.
- **Usuários/pilotos:** não são apagados (pertencem à organização, não ao evento). Categorias globais (`Category`) e campeonato também não.
- **Tabelas append-only:** os triggers de `timing_events` e `enduro_stage_times` continuam recusando UPDATE/DELETE, **exceto** quando a transação ligar `SET LOCAL mxpro.purge_event = '<eventId>'` (ou flag equivalente) e — no caso de DELETE — a linha pertencer a esse evento. Migração `excluir_evento` recria as funções dos triggers com essa exceção (UPDATE continua sempre proibido). Teste prova que DELETE comum continua bloqueado.
- **AuditLog:** antes de apagar, grava `entityType: 'event'`, `entityId: <id>`, `action: 'event.delete'`, `before`: o resumo (mesmo objeto do deletion-summary, mais status e datas do evento), `userId`. Os AuditLogs antigos das entidades apagadas permanecem (não têm FK).
- **Depois:** o ranking do campeonato é calculado na hora a partir dos oficiais, então muda sozinho. Caches do ao vivo do evento: invalidar/ignorar se existir cache por evento (o que já existir no código).
- **Webhook do Mercado Pago** que chegar depois para um pagamento apagado: responder 200 e ignorar (não 500), com log de aviso. Verificar e cobrir com teste.
- **Concorrência:** se o evento sumir no meio (dois cliques), a segunda chamada responde 404.

## Tela

Em `event-form` (tela do evento), o botão **Excluir evento** (variante danger) aparece para o organizador em qualquer status, substituindo "Excluir rascunho". "Cancelar evento" continua onde já aparece.

Ao clicar: diálogo (o `ui-confirm-dialog` existente ou um diálogo próprio) que carrega o deletion-summary e mostra:
- "Isto apaga o evento **<nome>** e tudo o que ele tem. Não dá para desfazer."
- Lista com as contagens diferentes de zero (ex.: "128 inscrições", "112 pagamentos Pix (3 pendentes)", "1.540 tempos de cronometragem", "4 resultados oficiais").
- Se houver pagamentos pagos ou pendentes: aviso "Pagamentos já recebidos não são estornados automaticamente; faça o estorno no Mercado Pago se precisar."
- Se o evento estiver em um campeonato com resultado oficial: aviso "O ranking do campeonato <nome> vai mudar."
- Campo "Digite o nome do evento para confirmar"; botão **Excluir evento** só habilita quando o texto bate (trim). Erros da API exibidos.
- Sucesso: navega para a lista de eventos com a mensagem "Evento excluído.".

## Fora do escopo

Estorno automático de Pix; lixeira/restauração; excluir campeonato.

## Testes

- API: exclui evento vazio; exclui evento com inscrição manual + pagamento + timing events + tempos do enduro + grid do enduro + resultado oficial (tudo some; consentimento fica com registrationId nulo; usuário fica); nome errado 400; SECRETARY 403; 404 em evento inexistente; AuditLog gravado; DELETE direto em timing_events/enduro_stage_times fora do purge continua bloqueado; webhook para pagamento apagado responde 200.
- Front: botão aparece em qualquer status para organizador e não para secretaria; resumo mostrado; botão só habilita com nome certo; sucesso navega; erro mostrado.
