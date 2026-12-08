# Pix manual e baixa manual Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** permitir receber inscrições por Pix manual (chave do organizador, QR com valor, comprovante por WhatsApp) e dar baixa manual auditada em qualquer modo.

**Architecture:** BR Code estático gerado por função pura em `packages/shared`; modo de recebimento e dados do Pix em `settings`; `pix.service` escolhe o modo ao gerar a cobrança; rota de baixa manual para a equipe; telas em Financeiro, pagamento e lista de inscritos.

**Tech Stack:** Prisma 7 + Postgres, Fastify + Zod, Angular 22 (zoneless, standalone, OnPush, Signals), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-pix-manual-design.md`

## Global Constraints

- `paymentMode`: `'MERCADO_PAGO' | 'MANUAL_PIX'`, padrão `MERCADO_PAGO`.
- Limites: chave ≤ 77, nome ≤ 25, cidade ≤ 15, WhatsApp só dígitos 12–13 (com DDI 55). `MANUAL_PIX` exige chave, nome e cidade.
- Reserva no modo manual: `MANUAL_PIX_HOLD_HOURS = 48`; Mercado Pago continua `PIX_TTL_MINUTES`.
- Providers: `"manual_pix"` (cobrança gerada pelo MXPro) e `"manual"` (baixa sem cobrança).
- Rota de baixa: `POST /api/events/:id/registrations/:registrationId/confirm-payment` `{ reason }` (3–200), ORGANIZER/SECRETARY; AuditLog `registration.payment.manual`.
- Textos: "Forma de recebimento", "Mercado Pago (confirma sozinho)", "Pix manual (a secretaria confirma)", "Chave Pix", "Nome do recebedor", "Cidade", "WhatsApp para comprovante", "Depois de pagar, envie o comprovante. A organização confirma sua inscrição.", "Enviar comprovante pelo WhatsApp", "Confirmar pagamento", "Comprovante conferido", "Confira o comprovante antes de confirmar.", "Pagamento confirmado".
- Nada de dado pessoal do piloto na URL do WhatsApp.
- Testes: API um arquivo por vez (`cd apps/api && pnpm exec vitest run test/<f>.test.ts --hookTimeout=60000`); shared `cd packages/shared && pnpm exec vitest run <arquivo>`; web uma pasta por vez (`cd apps/web && pnpm exec ng test --watch=false --include='src/app/<pasta>/**/*.spec.ts'`). Nunca `pnpm test`/`pnpm lint` na raiz; eslint nos arquivos tocados; `pnpm typecheck`; web também `pnpm exec tsc -p tsconfig.spec.json --noEmit`.
- Commits pt-BR Conventional Commits, sem Co-Authored-By, stage por caminho explícito.

## Review Focus

- BR Code com acentos/caracteres especiais no nome/cidade (normalizar para ASCII maiúsculo) e CRC correto.
- Duas baixas simultâneas na mesma inscrição → só uma confirma (lock/estado), a outra 409.
- Baixa em inscrição EXPIRED cujo número foi ocupado → 409 sem confirmar.
- Organizador troca de MANUAL_PIX para MERCADO_PAGO com cobranças manuais em aberto → tela do piloto continua mostrando o Pix manual até vencer; nenhuma consulta ao Mercado Pago para provider manual.
- Webhook/consulta do Mercado Pago nunca toca Payment `manual_pix`/`manual`.

---

### Task 1: BR Code e configuração do recebimento

**Files:**
- Create: `packages/shared/src/pix-brcode.ts` (+ teste): `buildPixBrCode({ key, name, city, amountCents, txid }): string`, `crc16Ccitt(payload): string` (4 hex maiúsculos), normalização ASCII.
- Modify: `packages/shared/src/` (schemas `paymentSettingsSchema`, `PaymentSettingsDto`, `PAYMENT_MODES`, `MANUAL_PIX_HOLD_HOURS`); `packages/db/prisma/schema.prisma` + migration `pix_manual` (colunas em `settings`).
- Create/Modify: API `GET/PUT /api/settings/payment` (ORGANIZER) com auditoria; teste `apps/api/test/payment-settings.test.ts`.

- [ ] Testes: BR Code de exemplo conhecido (chave e-mail, valor 10,00, nome/cidade, txid) bate byte a byte com o esperado e CRC; acentos viram ASCII; campos acima do limite são cortados/recusados conforme schema; PUT MANUAL_PIX sem chave → 400; SECRETARY → 403; GET devolve os valores salvos.
- [ ] Commit: `feat(financeiro): Pix manual na configuração do recebimento`.

### Task 2: Cobrança manual e baixa manual na API

**Files:**
- Modify: `apps/api/src/payments/pix.service.ts` (modo manual em `createPixCharge`; `syncPayment`/`refreshPaymentIfStale`/webhook ignoram providers manuais), `apps/api/src/registrations/registrations.service.ts` (reserva de 48 h no modo manual na criação e na renovação; DTO com `mode` e `manual`).
- Create: `apps/api/src/registrations/manual-payment.service.ts` (`confirmPaymentManually`), rota em `apps/api/src/routes/registrations.ts`.
- Test: `apps/api/test/manual-pix.test.ts`, `apps/api/test/manual-payment.test.ts`; rodar `registrations`, `payments`/webhook existentes.

- [ ] Testes: modo manual cria Payment `manual_pix` com BR Code e reserva de 48 h sem chamar o Mercado Pago; pedir de novo devolve o mesmo código; DTO traz `manual`; baixa confirma PENDING_PAYMENT (Payment em aberto vira PAID), confirma sem cobrança (cria `manual`), confirma EXPIRED com vaga, recusa EXPIRED sem vaga/número ocupado, recusa CONFIRMED/CANCELED, exige motivo, PILOT → 403, grava AuditLog; duas baixas concorrentes → uma 409; consulta/webhook não tocam provider manual.
- [ ] Commit: `feat(inscricoes): cobrança por Pix manual e baixa manual auditada`.

### Task 3: Telas

**Files:**
- Modify: Financeiro (`apps/web/src/app/features/organizer/finance/`): bloco "Forma de recebimento" com os campos do Pix manual.
- Modify: `apps/web/src/app/features/registration/payment-page/`: modo manual (chave, nome, código, aviso, botão WhatsApp).
- Modify: `apps/web/src/app/features/organizer/registrations/`: botão "Confirmar pagamento" + diálogo.

- [ ] Testes: Financeiro salva modo/dados e mostra erro da API; tela de pagamento manual mostra chave/código/aviso e o link `wa.me` sem dado pessoal; sem WhatsApp não mostra o botão; baixa abre diálogo com "Comprovante conferido", envia e mostra "Pagamento confirmado"; botão só em "Aguardando pagamento"/"Vencida".
- [ ] Commit: `feat(inscricoes): telas do Pix manual e da baixa manual`.
