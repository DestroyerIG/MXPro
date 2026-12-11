# ADR 0013 — Telões conectados por código de pareamento

- **Status:** aceita
- **Data:** 2026-12-10 (a página `/telao` mudou na ADR 0014; o pareamento continua igual)
- **Contexto:** o contratante usa uma TV como telão. Digitar `/ao-vivo/<id do evento>/telao` com o controle remoto é
  inviável. O link curto `/telao` (PR #25) abria sempre o evento publicado mais próximo de hoje, e errava com vários
  eventos e categorias ao mesmo tempo.

## Decisão

- **A TV abre `/telao`** (público, sem login) e pede um código: `POST /api/public/screens` cria a TV com um **token de
  32 bytes** (só o SHA-256 vai para o banco, como a sessão) e um **código de 4 números** que vale **10 minutos**.
  - O token fica no `localStorage` da TV.
  - Sem `localStorage`, ele fica só na memória e vale até fechar a página.
- **A equipe conecta no painel** (`/painel/teloes`, organizador e secretaria): `POST /api/screens/pair` com
  `{ code, name, eventId, categoryId|null }`.
  - Código errado ou vencido dá a mesma mensagem, no campo.
  - O código sai de uso ao conectar (update condicional: duas pessoas com o mesmo código, só uma conecta).
- **A TV pergunta o que mostrar** (`GET /api/public/screens/me`, token no cabeçalho `x-screen-token`, fora da URL e dos
  logs):
  - a cada **2 s** enquanto aguarda (vira telão logo depois de conectar);
  - a cada **10 s** depois de conectada (troca à distância e "Conectada / Sem sinal" no painel: 45 s sem perguntar).
  - 404 (código vencido ou TV desconectada): a TV apaga o token e pede um código novo.
- **Polling, não SSE:** poucas TVs, mudança rara e já há o stream do ao vivo dentro do telão. Um `setTimeout`
  encadeado não acumula pedidos em rede lenta.
- **Só evento PUBLISHED/FINISHED** pode ir para uma TV (o ao vivo dá 404 nos outros), e a categoria precisa estar no
  evento. Evento apagado: a TV fica "conectada, mas sem evento" (`ON DELETE SET NULL`).
- **Auditoria:** `screen.pair`, `screen.update` (antes/depois) e `screen.unpair` guardam nome, evento e categoria,
  nunca o token.
- **Limites:**
  - pedir código: 20/min por IP;
  - conectar: 10/min (o código tem só 10 mil valores, mas exige login da equipe);
  - perguntar: o mesmo limite folgado do ao vivo.
- O link curto `/telao/<categoria>` saiu. `/ao-vivo/telao` e `/ao-vivo/<id>/telao?categoria=` continuam.

## Alternativas descartadas

- **Tela de escolha na própria TV:** mais simples, mas troca de evento exige ir até a TV com o controle.
- **Código curto por evento** (`/telao/copa2/mx2`): ainda é um link para digitar e não troca à distância.

## Consequências

- Tabela `screens` com CHECK de estado: aguardando (código + validade, sem nome) ou conectada (nome, sem código).
  Os códigos vencidos são apagados quando outra TV pede código.
- Quem tiver acesso físico à TV vê só o que já é público. O token não dá acesso a nada além do telão.
