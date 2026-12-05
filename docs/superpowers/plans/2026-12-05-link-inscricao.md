# Link de inscrição no painel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** mostrar, copiar e gerar QR Code do link público de inscrição de cada evento no painel.

**Architecture:** só front (Angular 22, standalone, OnPush, Signals). Um utilitário compartilhado de QR
(matriz → path SVG e PNG) atende o Pix e o link; um componente de cartão no painel do evento; um botão
na lista de eventos.

**Tech Stack:** Angular 22 zoneless, Tailwind, `qrcode-generator` (já instalado).

**Spec:** `docs/superpowers/specs/2026-12-05-link-inscricao-design.md`

## Global Constraints

- Textos de UI em pt-BR, exatamente: "Link de inscrição", "Copiar", "Abrir", "Baixar QR Code",
  "Copiar link", "Link copiado", "Não foi possível copiar. Selecione o link e copie." (no cartão do painel; na lista: "Não foi possível copiar. Abra o evento e copie o link no painel."),
  "Publique o evento para abrir as inscrições."
- URL = `location.origin + '/inscricao/' + eventId` (nada de domínio hardcoded).
- Componentes standalone + OnPush; nada de lógica de negócio no template; foco visível; botões com rótulo acessível.
- Testes web rodam uma pasta por vez: `cd apps/web && pnpm exec ng test --watch=false --include='src/app/<pasta>/**/*.spec.ts'`. Nunca `pnpm test` na raiz.
- Commits pt-BR Conventional Commits, sem Co-Authored-By; stage só por caminho explícito.

## Review Focus

- Clipboard indisponível/negado → aviso de falha e texto selecionado, sem exceção não tratada.
- Evento DRAFT/FINISHED/CANCELED → nada de link copiável (DRAFT mostra o convite a publicar).
- Nome de evento com acentos/espaços/barras → nome do arquivo PNG em slug seguro.
- Pix continua desenhando o mesmo QR depois da extração do utilitário (spec do pix-qr verde).
- Trocar de evento no seletor do painel atualiza o link e o QR.

---

### Task 1: Utilitário de QR, cartão no painel e botão na lista

**Files:**
- Create: `apps/web/src/app/shared/qr/qr-code.ts` (+ `.spec.ts`): `qrMatrix(text)`, `qrSvgPath(text): { viewBox: string; d: string }`, `qrPngBlob(text: string, moduleSize = 10): Promise<Blob>` (canvas, margem 4 módulos, fundo branco).
- Modify: `apps/web/src/app/features/registration/pix-qr/pix-qr.ts` para usar `qrSvgPath` (mesma saída).
- Create: `apps/web/src/app/features/organizer/events/registration-link.ts` (+ spec): `registrationUrl(eventId: string, origin = location.origin): string` e `slugify(name: string): string`.
- Create: `apps/web/src/app/features/organizer/event-dashboard/registration-link-card/registration-link-card.{ts,html,spec.ts}`: input `event: EventDto`; renderiza conforme a spec (publicado / rascunho / nada); prévia do QR com o SVG; Copiar via `navigator.clipboard.writeText` + toast do `shared/ui/toast`; Abrir `target="_blank" rel="noopener"`; Baixar gera PNG e baixa `inscricao-<slug>.png`.
- Modify: `event-dashboard.html` (cartão logo após os totais) e `events-list.{html,ts}` (botão "Copiar link" nos publicados, tabela e cartões do celular).

- [ ] Testes: `registrationUrl('abc', 'https://x.dev') === 'https://x.dev/inscricao/abc'`; `slugify('Copa Verão / Etapa 2') === 'copa-verao-etapa-2'`; cartão publicado mostra o link e o selo; rascunho mostra "Publique o evento para abrir as inscrições."; FINISHED/CANCELED não renderiza; Copiar com clipboard OK → toast "Link copiado"; clipboard rejeitado → toast de falha; lista mostra "Copiar link" só em PUBLISHED; pix-qr spec continua verde.
- [ ] Rodar specs das pastas tocadas (shared/qr, features/organizer/events, features/organizer/event-dashboard, features/registration/pix-qr), `pnpm typecheck` e `cd apps/web && pnpm exec ng build`.
- [ ] Commits: `refactor(web): utilitário de QR Code compartilhado` e `feat(eventos): link de inscrição com cópia e QR Code no painel`.
