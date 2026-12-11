# ADR 0014 — Telão da TV em página própria, sem Angular

- **Status:** aceita
- **Data:** 2026-12-11
- **Contexto:** em uma TV Philco, `/telao` abria em branco; no celular funcionava. O arquivo principal do app usa
  sintaxe ES2022 (`static {}`, `#campo`, `??=`) e o CSS do Tailwind 4 usa `@layer`. Navegador anterior não lê o arquivo
  e nada roda. Navegadores de TV ficam anos sem atualizar, e o Angular 22 não compila para eles.

## Decisão

- `/telao` é **`apps/web/public/telao.html` + `telao.js`**: HTML e CSS antigos (tabela, sem flex/grid/variáveis) e
  **JavaScript ES5**, servidos como estão, sem compilação. Vale para todas as TVs, novas e antigas: uma página só.
- O pareamento (ADR 0013), o token guardado na TV e as regras do que mostrar são os mesmos. As TVs já conectadas
  continuam conectadas.
- Atualização pelo stream (SSE) quando a TV tem; sem ele, pergunta à API a cada 3 a 6 s.
- **Trava contra regressão:** o ESLint recusa em `telao.js` sintaxe acima de ES5 e APIs novas. `tv-page.spec.ts` testa o
  arquivo como ele vai para a TV.
- `index.html` detecta navegador antigo: `/ao-vivo/<id>/telao` vai para `/telao?evento=<id>`; as outras páginas mostram
  um aviso em vez de ficar em branco.
- O service worker não intercepta `/telao`.
- O painel mostra o endereço com `https://`: sem ele, algumas TVs abrem uma pesquisa do Google.

## Alternativas descartadas

- **Compilar o app inteiro para navegador antigo:** o Angular 22 e o Tailwind 4 não dão suporte, e todos (celular na
  pista) pagariam com um pacote maior.

## Consequências

- O telão do app (`live-board.ts`, em `/ao-vivo/<id>/telao`) continua para computador. Mudança visual ou de regra do
  telão precisa ser feita nos dois.
- Não cobre TV sem navegador, sem JavaScript ou que não aceite o certificado HTTPS do site. Para essas: TV box ou
  notebook por HDMI.
