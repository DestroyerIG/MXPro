# Tela de Equipe — design

## Por quê

Hoje secretaria e cronometristas só entram por script. O organizador precisa cadastrar a equipe, definir o
perfil, desativar quem saiu e resolver "esqueci a senha" sem depender de e-mail (o sistema não envia e-mail).

## Abordagens (acesso inicial)

| Opção | Escolha |
|---|---|
| **A. Link de acesso de uso único (48 h)** — a pessoa cria a própria senha; o mesmo link serve para trocar a senha | **Escolhida pelo usuário.** O organizador nunca vê senha. |
| B. Senha provisória + troca obrigatória no 1º login | Organizador conhece a senha inicial. |

## Decisões

### Dados
- Tabela `user_access_tokens`: `id`, `user_id` (FK → users, cascade), `token_hash` (sha256 hex, único),
  `expires_at` (criação + **48 h**), `used_at`, `created_by` (FK → users), `created_at`.
- O token é aleatório de 32 bytes (base64url), devolvido **uma única vez** na resposta que o gera; no banco só o
  hash. Gerar um link novo invalida os anteriores ainda não usados daquele usuário.

### API (ORGANIZER, exceto as públicas)
- `GET /api/users`: lista só ORGANIZER/SECRETARY/TIMEKEEPER (pilotos fora), com `id, name, email, role, active,
  createdAt, hasPassword`, ordenada por nome.
- `POST /api/users` `{ name, email, role }`: cria usuário **sem senha** e já devolve `{ user, accessToken,
  expiresAt }`. E-mail normalizado (minúsculas). E-mail já usado → 409 `EMAIL_TAKEN` "Este e-mail já está em uso."
  (inclui pilotos; não converte piloto em equipe).
- `PATCH /api/users/:id` `{ name?, role? }`.
- `POST /api/users/:id/deactivate` (encerra **todas as sessões** e invalida links abertos) e
  `POST /api/users/:id/reactivate`.
- `POST /api/users/:id/access-link` → `{ accessToken, expiresAt }` (só para usuário ativo da equipe).
- **Travas:** o organizador não pode desativar nem mudar o perfil de si mesmo (409 `SELF_CHANGE`); nenhuma ação
  pode deixar o sistema **sem organizador ativo** (409 `LAST_ORGANIZER`). Rotas de equipe recusam ids de piloto (404).
- **Públicas** (sem login, rate limit por IP ~10/min):
  - `GET /api/access/:token` → `{ name, email }` se válido; senão 404 `ACCESS_LINK_INVALID`
    "Este link é inválido, já foi usado ou venceu. Peça um novo ao organizador." (mesma resposta para todos os
    casos: inexistente, usado, vencido, usuário desativado).
  - `POST /api/access/:token` `{ password }` (8–200, mesma regra da senha do piloto) → grava o hash argon2, marca o
    token usado, **encerra as sessões abertas** do usuário e responde 204. Uso concorrente do mesmo token: só um vale.
- Auditoria: `user.create`, `user.update` (antes/depois), `user.deactivate`, `user.reactivate`,
  `user.access_link` (sem o token), `user.password_set` (sem a senha).

### Telas
- **`/painel/equipe`** (só ORGANIZER; o item do menu some para os outros perfis, como em Configurações):
  - Tabela (cartões no celular): Nome, E-mail, Perfil, Situação ("Ativo"/"Desativado"/"Aguardando senha" quando
    `hasPassword` é falso).
  - **"Novo membro"**: diálogo com nome, e-mail e perfil (Organizador, Secretaria, Cronometrista). Ao salvar, abre
    o diálogo do link.
  - Por linha: trocar perfil (select), **"Gerar link de acesso"**, **"Desativar"** (com confirmação: "A pessoa sai
    de todas as sessões e não consegue mais entrar.") ou **"Reativar"**. Ações sobre si mesmo ficam desabilitadas
    com explicação.
  - **Diálogo do link**: endereço `<origem do site>/acesso/<token>`, botão **"Copiar"**, aviso "Vale por 48 horas e
    só pode ser usado uma vez. Envie só para essa pessoa." O link não é mostrado de novo depois de fechar.
- **`/acesso/:token`** (pública, lazy): "Olá, <nome>" + e-mail, campos **Senha** e **Confirmar senha**, botão
  **"Criar senha"**. Sucesso: "Senha criada. Agora é só entrar." com botão para `/entrar`. Link inválido: a mensagem
  da API e nada de formulário.

## Fora do escopo
- Envio por e-mail; troca de senha logado (o próprio usuário pede um link ao organizador); perfis de equipe
  esportiva (do roadmap 9) — esta tela é a equipe da organização.
