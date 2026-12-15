# Patrocinadores maiores e em rolagem no telão — design

**Por quê:** no telão, os logos dos patrocinadores ficaram pequenos demais (no máximo 7% da altura da tela). O
contratante quer logos maiores e passando como letreiro. Aprovado pelo usuário em 15/12/2026.

**Seria um fracasso se:** a classificação perdesse linhas (são 10 pilotos por página) ou a rolagem voltasse ao começo
a cada atualização da classificação.

## Abordagens

| Opção | Resultado |
|---|---|
| **A. Faixa alta, com a marca ao lado dos logos** | **Escolhida.** Usa a linha que era só da marca; a tabela não perde espaço. |
| B. Reduzir para 8 pilotos por página | Logos ainda maiores, mas a classificação perde espaço. |
| C. Só aumentar, mantendo a troca por grupos | Não rola, que é o pedido. |

## O que muda (nos dois telões: `telao.html`/`telao.js` e `live-board`)

- Logo com 13,5% da altura da tela; logo muito largo é limitado a 4 vezes a altura. Imagem pequena é ampliada.
- Rolagem contínua da direita para a esquerda, em velocidade constante (10% da altura da tela por segundo).
- A faixa tem duas metades iguais e anda exatamente uma metade: a emenda não aparece. Com poucos patrocinadores, os
  logos se repetem até preencher a faixa.
- Marca e número da página ficam à esquerda da faixa. Sem patrocinador, a tela fica como era.
- Logo que não carrega vira o nome, como antes.

## Decisões técnicas

- Animação só por CSS (`transform`), que a TV faz sem ocupar o JavaScript. Com prefixo `-webkit-` para TV antiga.
- Na TV, a faixa fica **fora** do `#tela`, que é redesenhado a cada volta: assim ela não recomeça.
- A faixa rola mesmo com "reduzir animações" ligado no computador: parada, parte dos patrocinadores nunca apareceria.

## A conferir

Fluidez na TV Philco do contratante (só dá para ver nela).
