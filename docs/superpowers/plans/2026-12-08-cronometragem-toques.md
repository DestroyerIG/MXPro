# Toques seguros na cronometragem e piloto atrasado no grid do Enduro — plano

> **Para agentes:** executar com superpowers:subagent-driven-development, uma tarefa por vez.

**Objetivo:** nenhum aviso cobre cartão na tela de pista; duas fileiras de cartões em tela baixa; botão "Incluir no
fim do grid" no Enduro.

**Spec:** `docs/superpowers/specs/2026-12-08-cronometragem-toques-design.md`

## Restrições globais

- Angular 22 zoneless, standalone, OnPush, Signals. Identificadores em inglês, UI em pt-BR. `import type` para
  imports só de tipo (o CI cobra).
- Máquina com pouca memória: nunca `pnpm test` nem `pnpm lint` na raiz.
  - Web: `cd apps/web && pnpm exec ng test --watch=false --include='src/app/<pasta>/**/*.spec.ts'`.
  - API: `cd apps/api && pnpm exec vitest run test/<arquivo>.test.ts --hookTimeout=60000`.
  - Depois: `pnpm exec tsc -p tsconfig.spec.json --noEmit` (web), eslint nos arquivos tocados, `pnpm typecheck` na
    raiz e `pnpm exec ng build` (web).
- Commits em pt-BR (Conventional Commits), sem trailer de coautoria e sem citar IA. `git add` por caminho explícito.

## Foco da revisão

- Um aviso que chega no meio de uma sequência de toques não muda a posição de nenhum cartão.
- Ao sair da tela de pista (ir para a lista de baterias, sair), os toasts do resto do app voltam a aparecer.
- Leitor de tela anuncia cada aviso uma vez só.
- Incluir no fim do grid com passagens de CH já lançadas funciona, e o "gerar de novo" continua travado.
- Dois "incluir" ao mesmo tempo (dois pilotos, dois aparelhos) não dão a mesma posição.

---

### Tarefa 1: tela de pista — avisos na faixa reservada e tela baixa

**Arquivos (prováveis):**
- `apps/web/src/app/shared/ui/toast/toast.service.ts`
- `apps/web/src/app/shared/ui/toast/toast-outlet.ts`
- `apps/web/src/app/features/timekeeping/timing-board/timing-board.ts`
- `apps/web/src/app/features/timekeeping/timing-board/timing-board.html`
- os specs correspondentes, e `styles.css` se a variante `tall:` precisar

**Passos:**
1. Teste: com a tela de pista aberta, um aviso de volta abaixo da mínima aparece **dentro** de `[data-notices]` com o
   botão "Desfazer", e o `ToastOutlet` não desenha nada. Ao destruir a tela, o outlet volta a desenhar.
2. Teste: "Desfazer" do aviso dentro da faixa desfaz a passagem, como hoje.
3. Implementar A conforme a spec.
4. Implementar B conforme a spec. Conferir num navegador com o build de produção (ou com `ng serve`) em 1366×577 e
   1280×720, com 6 pilotos: as duas fileiras aparecem inteiras sem rolar. Anotar as medidas no relatório.
5. Rodar `timekeeping` e `shared` (pastas), tsc dos specs, eslint e `ng build`.
6. Commit: `fix(cronometragem): avisos na faixa reservada e mais cartões em tela baixa`

### Tarefa 2: Enduro — incluir no fim do grid

**Arquivos (prováveis):**
- `apps/api/src/enduro/enduro-grid.service.ts`
- `apps/api/src/routes/enduro.ts`
- `apps/api/test/enduro-grid.test.ts` (ou o arquivo de teste do grid que já existir)
- `packages/shared/src/enduro.ts`, se houver schema novo
- `apps/web/src/app/features/organizer/events/enduro-grid/*`
- README (tabela de rotas)

**Passos:**
1. Testes de API:
   - inclui no fim (posição e horário seguindo intervalo e pilotos por horário);
   - funciona com passagem de CH lançada;
   - 409 em: dia oficializado, grid não gerado, piloto já no grid, inscrição não confirmada ou de outra categoria;
   - 403 para cronometrista e piloto;
   - auditoria gravada;
   - `stale` some quando todos entram;
   - dois appends simultâneos dão posições distintas.
2. Implementar a rota conforme a spec.
3. Teste web: o botão aparece na linha do piloto fora do grid; confirmar chama a API e a lista atualiza; erro da API
   aparece em toast.
4. Implementar o front.
5. Rodar os testes tocados (API, um arquivo por vez; web, a pasta `enduro-grid`), tsc, eslint, typecheck e `ng build`.
6. Commit: `feat(enduro): incluir piloto atrasado no fim do grid`
