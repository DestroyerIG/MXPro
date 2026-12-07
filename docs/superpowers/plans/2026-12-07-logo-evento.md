# Logo do evento e link na tela do evento Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** logo do evento enviada como arquivo (guardada no Postgres) exibida na inscrição pública, e botão "Link de inscrição" na tela do evento.

**Architecture:** tabela `event_logos` (bytea) + 4 rotas na API; `logoVersion` nos DTOs; front reduz a imagem no navegador e mostra a logo na página de inscrição/pagamento; o cartão do link existente é reaproveitado num dialog.

**Tech Stack:** Prisma 7 + Postgres, Fastify + Zod, Angular 22 (zoneless, standalone, OnPush, Signals), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-logo-evento-design.md`

## Global Constraints

- Formatos aceitos: PNG, JPEG, WebP; máximo **1 MB** (1 048 576 bytes) decodificado; SVG recusado; bytes mágicos conferidos no servidor.
- Erro: 400 `INVALID_LOGO` "Envie uma imagem PNG, JPG ou WebP de até 1 MB."
- `logoVersion` = primeiros 16 caracteres hex do sha256; `null` sem logo.
- Rotas: `PUT/DELETE /api/events/:id/logo` (ORGANIZER), `GET /api/events/:id/logo` (ORGANIZER/SECRETARY), `GET /api/public/events/:id/logo` (público, só PUBLISHED).
- Textos: "Logo do evento", "Enviar logo", "Remover logo", "Logo atualizada", "Logo removida", "Link de inscrição", "Fechar", alt "Logo do <nome do evento>".
- Redução no navegador: maior lado ≤ 512 px; PNG; se > 1 MB, JPEG 0,85.
- Testes: API um arquivo por vez (`cd apps/api && pnpm exec vitest run test/<f>.test.ts --hookTimeout=60000`); web uma pasta por vez (`cd apps/web && pnpm exec ng test --watch=false --include='src/app/<pasta>/**/*.spec.ts'`). Nunca `pnpm test`/`pnpm lint` na raiz; rodar eslint só nos arquivos tocados (`pnpm exec eslint <arquivos>` dentro de apps/api ou apps/web).
- Commits pt-BR Conventional Commits, sem Co-Authored-By, stage por caminho explícito.

## Review Focus

- Arquivo com extensão .png mas conteúdo SVG/HTML → 400, nada gravado.
- Base64 inválido ou > 1 MB decodificado → 400 sem estourar memória (bodyLimit da rota).
- Evento em rascunho: rota pública da logo → 404 (não vaza existência).
- Excluir evento com logo → exclusão completa funciona (cascade + triggers de purge).
- Trocar a logo → `logoVersion` muda, então a URL muda e o cache antigo não aparece.

---

### Task 1: API e banco da logo

**Files:**
- Modify: `packages/db/prisma/schema.prisma` (model `EventLogo` → `event_logos`, relação 1:1 opcional em `Event`), nova migration `logo_evento`.
- Modify: `packages/shared/src/events.ts` (`logoVersion` em `EventDto`, `PublicEventDto` onde estiver; schema `uploadEventLogoSchema` `{ contentType: 'image/png'|'image/jpeg'|'image/webp', dataBase64: string }`; constantes `EVENT_LOGO_MAX_BYTES = 1048576`, `EVENT_LOGO_TYPES`).
- Create: `apps/api/src/events/event-logo.service.ts` (`saveEventLogo`, `removeEventLogo`, `readEventLogo(db, eventId, { publicOnly })`, detecção por bytes mágicos).
- Modify: `apps/api/src/routes/events.ts` e `apps/api/src/routes/registrations.ts` (rota pública), `events.service.ts`/`registrations.service.ts` para preencher `logoVersion` sem carregar os bytes.
- Test: `apps/api/test/event-logo.test.ts`; conferir `event-deletion` test com logo.

- [ ] Testes: PNG válido grava e `GET` devolve os mesmos bytes com `Content-Type`, `nosniff`, `ETag`; `logoVersion` aparece em `GET /events/:id` e na pública; SVG/HTML com contentType png → 400 `INVALID_LOGO`; > 1 MB → 400; SECRETARY não envia (403); pública em DRAFT → 404; DELETE remove e `logoVersion` volta a null; trocar a logo muda `logoVersion`; excluir evento com logo funciona; auditoria `event.logo.update`/`remove` sem bytes.
- [ ] Migration aplicável do zero; `pnpm typecheck`; eslint nos arquivos tocados; README (tabela de rotas) e ADR curto `docs/decisions/0012-logo-evento-no-banco.md`.
- [ ] Commit: `feat(eventos): logo do evento guardada no banco`.

### Task 2: Front — logo e botão do link

**Files:**
- Create: `apps/web/src/app/features/organizer/events/event-form/event-logo/event-logo.{ts,html,spec.ts}` (bloco "Logo do evento"; redução em canvas num utilitário testável `shrinkImage(file): Promise<{ contentType, dataBase64 }>`).
- Create: `apps/web/src/app/features/organizer/events/event-form/registration-link-dialog.ts` (+ spec) reaproveitando `RegistrationLinkCard`.
- Modify: `event-form.{ts,html}` (botão "Link de inscrição" nas ações do cabeçalho; bloco da logo na aba Dados do evento), serviço/API do front para PUT/DELETE.
- Modify: `apps/web/src/app/features/registration/registration-page/*` e `payment-page/*` (logo no topo quando `logoVersion`).

- [ ] Testes: botão do link aparece em PUBLISHED/DRAFT e não em FINISHED/CANCELED; dialog abre/fecha (Esc e "Fechar") e devolve o foco; bloco da logo só com botões para ORGANIZER; enviar chama PUT e mostra "Logo atualizada"; remover pede confirmação e chama DELETE; arquivo não-imagem mostra o erro; página de inscrição mostra `<img alt="Logo do …">` com `?v=` quando há logo e nada quando não há.
- [ ] Specs das pastas tocadas, `pnpm typecheck`, eslint nos arquivos tocados, `cd apps/web && pnpm exec ng build`.
- [ ] Commit: `feat(eventos): logo do evento na inscrição e link na tela do evento`.
