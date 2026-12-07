# ADR 0012 — Logo do evento guardada no banco

- **Status:** aceita
- **Data:** 2026-12-07
- **Contexto:** desenho em `docs/superpowers/specs/2026-12-07-logo-evento-design.md`. O contratante quer a logo de
  cada evento na página de inscrição, **enviando o arquivo** (não uma URL).

## Decisão

- **Imagem no próprio Postgres**, na tabela `event_logos` (1:1 com o evento, `ON DELETE CASCADE`): `content_type`,
  `data` (bytea), `size_bytes`, `sha256`, `updated_at`, `updated_by`. Tabela separada para que listas de eventos não
  carreguem os bytes; os DTOs só levam `logoVersion` (16 primeiros hex do sha256).
- **Formatos:** PNG, JPEG e WebP, até 1 MB decodificado. **SVG é recusado** (pode carregar script). O servidor confere
  os bytes mágicos e exige que batam com o `contentType` declarado; qualquer falha é `400 INVALID_LOGO`.
- **Entrega:** `Content-Type` guardado, `X-Content-Type-Options: nosniff`, `ETag` = sha256 e cache longo `immutable`
  (a URL muda com `?v=<logoVersion>` quando a logo troca). A rota pública só serve evento `PUBLISHED` (senão 404).
- **Auditoria:** `event.logo.update` e `event.logo.remove` guardam tipo, tamanho e sha256, nunca os bytes.
- **Exclusão do evento:** a logo sai em cascata; `event_logos` não tem trigger append-only, então a exclusão (ADR 0011)
  não muda.

## Alternativas descartadas

- Supabase Storage: bucket e chave nova no Railway, mais uma dependência.
- Cloudflare R2: conta e credenciais novas.

## Consequências

- Nada novo para configurar; o backup do banco já cobre as logos; o limite de 1 MB mantém o banco enxuto.
- Se o volume de imagens crescer (telão, PDFs, várias por evento), migrar para armazenamento de objetos.
