# ADR 0011 — Excluir evento com tudo o que ele tem

- **Status:** aceita
- **Data:** 2026-12-05
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 2 e 3: eventos de tempo append-only e correções auditadas) e §2.8 (LGPD).
  - Desenho: `docs/superpowers/specs/2026-12-05-excluir-evento-design.md`.
  - Até aqui só um rascunho sem categorias nem baterias podia ser excluído (`409 EVENT_NOT_DELETABLE`); o resto era
    cancelado. O contratante quer poder excluir **qualquer** evento (evento de teste, evento cadastrado errado),
    ciente de que isso apaga inscrições, pagamentos, tempos e resultados oficiais e muda o ranking do campeonato.

## Decisão

- **Exceção consciente aos princípios 2 e 3, só para o evento inteiro.** `DELETE /api/events/:id` (somente
  organizador, qualquer status) apaga numa transação só: passagens (`timing_events`), tempos do enduro
  (`enduro_stage_times`), grids (baterias e enduro), resultados oficiais, pagamentos, inscrições, baterias e o evento
  (categorias do evento, versões de regras e patrocinadores saem em cascata). Correção de tempo continua sendo só por
  evento compensatório.
- **Confirmação forte.** O corpo exige `{ confirmName }` igual ao nome do evento (`trim()`, diferenciando maiúsculas);
  diferente → `400 EVENT_NAME_MISMATCH`. A tela mostra antes a prévia de `GET /api/events/:id/deletion-summary`.
- **Triggers append-only com chave de purga.** A transação liga `set_config('mxpro.purge_event', <eventId>, true)`
  (vale só até o fim dela; o id vai como parâmetro). Os triggers de `timing_events` e `enduro_stage_times` deixam
  passar o DELETE apenas das linhas **desse** evento (pela bateria / pela categoria do evento). UPDATE continua sempre
  proibido, e DELETE fora dessa transação continua recusado (migração `excluir_evento`, com testes).
- **Auditoria.** Antes de apagar, grava `AuditLog` `event.delete` com o resumo (as mesmas contagens da prévia), status,
  datas e quem excluiu. Os `AuditLog` antigos das entidades apagadas ficam (não têm FK).
- **LGPD.** Consentimentos não são apagados: o termo de responsabilidade perde o vínculo (`registration_id = NULL`) e a
  prova do aceite continua. A regra "termo sempre de uma inscrição" passa a valer só na gravação (trigger de INSERT);
  a CHECK continua impedindo inscrição na política de privacidade. Um trigger de UPDATE só deixa soltar o vínculo
  dentro da transação de purga do evento daquela inscrição. Antes de soltar, a auditoria `event.delete` guarda
  `consents: [{ id, userId, registrationId, raceNumber, eventCategoryId, categoryName }]`, com o nome do evento: a
  prova continua dizendo para qual prova o termo foi aceito. A chave de purga é comparada sem diferenciar maiúsculas. Usuários/pilotos, categorias do catálogo e
  campeonato ficam.
- **Pix.** Não há estorno automático (fora do escopo): a tela avisa para estornar no Mercado Pago. `PaymentWebhookEvent`
  não tem vínculo com o pagamento e fica como chegou. Aviso do Mercado Pago para pagamento que não existe mais (ou que
  some no meio do processamento) responde 200, é marcado como processado e gera log de aviso.
- **Concorrência.** A transação trava a linha do evento (`FOR UPDATE`): dois cliques → um exclui, o outro recebe 404.
  Timeout da transação de 60 s para eventos grandes.
- **Depois.** O ranking do campeonato é calculado na hora a partir dos oficiais e muda sozinho. O ao vivo esquece o
  evento (cache, versões das baterias) e encerra os streams abertos; a reconexão recebe 404.

## Consequências

- Excluir é irreversível: não há lixeira nem restauração (fora do escopo). O que resta do evento é a linha de auditoria
  com as contagens e o rastro dos termos, e os consentimentos sem inscrição. A migração não tem volta prática: depois
  da primeira exclusão com termo, a CHECK antiga não cabe mais.
- Um evento oficializado de um campeonato some do ranking; a tela avisa antes.
- "Cancelar evento" continua existindo para quem quer guardar o histórico.
