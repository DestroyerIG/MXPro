# Logo do evento e link de inscrição na tela do evento — design

## Por quê

- O organizador procura o link de inscrição na tela do evento (`/painel/eventos/:id`), não só no Painel.
- O contratante quer a logo de cada evento na página de inscrição, **enviando o arquivo** (não uma URL).

## Abordagens consideradas (logo)

| Opção | Escolha |
|---|---|
| **A. Imagem no próprio Postgres** (tabela separada, bytes + tipo) | **Escolhida pelo usuário.** Nada novo para configurar; backup junto do banco; some com o evento. |
| B. Supabase Storage | Bucket + chave nova no Railway e nova dependência. |
| C. Cloudflare R2 | Conta/credenciais novas. |

## O que muda

### 1. Botão "Link de inscrição" na tela do evento
- Na fileira de ações do cabeçalho (junto de "Encerrar inscrições agora", "Cancelar evento", "Excluir evento"),
  um botão **"Link de inscrição"** abre uma janela (dialog) com o mesmo conteúdo do cartão do Painel
  (reaproveitar `registration-link-card`): endereço, selo de situação, QR, Copiar, Abrir, Baixar QR Code.
- Aparece para evento **publicado** e **rascunho** (rascunho mostra "Publique o evento para abrir as
  inscrições."); não aparece em encerrado/cancelado. Fecha com Esc e botão "Fechar"; foco volta ao botão.

### 2. Logo do evento
- **Banco:** tabela `event_logos` (`event_id` PK/FK → events, `ON DELETE CASCADE`; `content_type`;
  `data` bytea; `size_bytes`; `sha256` hex; `updated_at`; `updated_by` → users). Tabela separada para listas de
  eventos não carregarem os bytes. Uma logo por evento.
- **Formatos:** PNG, JPEG ou WebP; **máx. 1 MB** depois de decodificado. **SVG recusado** (risco de script).
  O servidor confere os bytes mágicos (não confia no tipo declarado). Erros 400 `INVALID_LOGO` com mensagem
  pt-BR ("Envie uma imagem PNG, JPG ou WebP de até 1 MB.").
- **API:**
  - `PUT /api/events/:id/logo` (ORGANIZER): corpo JSON `{ contentType, dataBase64 }`, `bodyLimit` ~1,5 MB.
    Substitui a anterior. Auditoria `event.logo.update` (tamanho, tipo, sha256 — sem os bytes).
  - `DELETE /api/events/:id/logo` (ORGANIZER): remove; auditoria `event.logo.remove`. 204 mesmo sem logo.
  - `GET /api/events/:id/logo` (ORGANIZER/SECRETARY): prévia no painel, qualquer status.
  - `GET /api/public/events/:id/logo` (sem login): só evento **publicado**; 404 caso contrário.
  - As duas GET respondem os bytes com o `Content-Type` guardado, `X-Content-Type-Options: nosniff`,
    `ETag` = sha256 e `Cache-Control: public, max-age=31536000, immutable` (a URL leva `?v=<versão>`;
    na rota de staff, `private`).
  - `EventDto` e `PublicEventDto` ganham `logoVersion: string | null` (primeiros 16 hex do sha256); o front
    monta a URL `…/logo?v=<logoVersion>`.
- **Painel (tela do evento, aba Dados do evento):** bloco **"Logo do evento"** separado do formulário (salva
  na hora, não no "Salvar"): prévia, **"Enviar logo"** (input file `accept="image/png,image/jpeg,image/webp"`)
  e **"Remover logo"** (com confirmação). Só ORGANIZER vê os botões.
  - No navegador, a imagem é reduzida para no máximo **512 px** no maior lado (canvas), gravada em PNG; se
    passar de 1 MB, JPEG qualidade 0,85. Mensagens de erro em pt-BR; "Logo atualizada" / "Logo removida"
    por toast.
- **Página pública de inscrição e tela de pagamento:** logo no topo, acima do nome do evento, com `alt`
  "Logo do <nome do evento>", altura máx. ~96 px, sem distorcer. Sem logo, nada muda.
- **Excluir evento:** o cascade apaga a logo; o resumo de exclusão não muda.

## Fora do escopo
- Logo no telão, na página ao vivo e nos PDFs (pode vir depois); recorte/edição de imagem.
