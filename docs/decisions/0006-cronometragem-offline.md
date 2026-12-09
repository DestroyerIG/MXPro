# ADR 0006 — Cronometragem offline: largada na pista, mescla de aparelhos e app instalável

- **Status:** aceita
- **Data:** 2026-12-01
- **Contexto:**
  - `docs/arquitetura.md` §2 (princípios 1, 2, 3 e 5), §4.3 e §5.3; ADR 0001 (correções na pista e toque repetido);
    ADR 0003 (regras do motocross).
  - Desenho da fase: `docs/superpowers/specs/2026-12-01-cronometragem-offline-design.md`.
  - Até aqui a tela de pista usava dados fictícios em memória. A fase 5 grava no aparelho, sincroniza com a API e
    abre sem internet. Algumas regras não estavam no escopo e foram decididas aqui.

## Decisão 1 — Largada registrada na tela de pista (`HEAT_START`)

- A largada é um evento de tempo como os outros: `HEAT_START`, lançado no botão **LARGADA** da tela de pista,
  **offline**. Antes dele os cartões ficam desabilitados.
- O evento leva `configVersionIds`: as versões das regras que o aparelho baixou. Se alguma não for a vigente no
  servidor, a API grava aviso na auditoria e responde `CONFIG_CHANGED` ("As regras mudaram depois que o tablet
  baixou a bateria."). A fase 6 calcula o resultado com a versão citada na largada.
- **Vale a largada mais cedo.** Entre os `HEAT_START` não desfeitos, vale o de menor `deviceTimestamp` (empate:
  menor `id`). Os outros aparecem na tela como aviso: "Largada também registrada em outro aparelho (diferença de
  X s)". A regra é uma função pura do motor (`heatStart`), com testes.
- Passagens com horário **anterior** à largada efetiva não contam volta.
- "Desfazer última" desfaz a largada só enquanto **não houver passagem**. Depois disso o pedido é recusado com
  aviso, porque desfazer a largada mudaria todas as voltas já lançadas.

**Por quê:** marcar a largada no painel do organizador exigiria internet e alguém no painel na hora. Na pista, quem
dá a largada é quem está com o tablet.

## Decisão 2 — Status da bateria derivado dos eventos

O status é **consequência** dos eventos, calculado na mesma transação que os grava e sempre com linha no
`AuditLog` (`heat.status.timing`):

| Eventos efetivos (sem os desfeitos) | Status |
|---|---|
| bandeirada (`FINISH_FLAG`) | `FINISHED` |
| largada válida | `IN_PROGRESS` (isso também congela as regras, ADR 0003) |
| só passagens, sem largada | `IN_PROGRESS` (passagem tocada = prova acontecendo) |
| nada (ex.: largada desfeita sem passagens) | `SCHEDULED` |

- Bateria `CANCELED` continua cancelada (é decisão do organizador). A API **ainda grava** os eventos dela e
  responde com aviso `HEAT_CANCELED`.
- Bateria `FINISHED` **continua aceitando eventos**: piloto completando a última volta e aparelho que sincroniza
  depois.
- A API trava a linha da bateria (`SELECT … FOR UPDATE`) antes de gravar. Assim dois lotes ao mesmo tempo (largada
  num tablet, bandeirada noutro) não gravam status desatualizado.

## Decisão 3 — Piloto fora da lista

- Botão "Piloto fora da lista" abre um teclado numérico. O horário gravado é o do **toque no botão**, não o do
  "Registrar passagem", porque o piloto cruzou a linha naquela hora.
- O evento vai com `registrationId` nulo e `payload.raceNumber`. O servidor procura o número **só nas categorias
  da bateria**. Se achar, grava já vinculado ao piloto. Se não achar, grava como **passagem não identificada** e
  **nunca recusa**. Um número que existe no evento, mas numa categoria que não corre a bateria, também fica não
  identificado, para não ser ligado ao piloto errado.
- Até a vinculação manual (fase 6, auditada), o motor de regras **ignora** eventos sem piloto no resultado.
- Ligação do nº digitado (tablet e API, mesma regra): primeiro o nº **exato**; sem nenhum exato, um nº **único**
  igual ignorando zeros à esquerda ("5" acha o "05"; "5" nunca casa com "50"). Com mais de um candidato (ex.:
  "05" numa categoria e "005" em outra, ou o mesmo nº exato em duas categorias), o nº fica não identificado
  (cartão provisório `#5`), para a volta não cair no piloto errado. A unicidade no banco continua por texto
  exato (ADR 0004).

## Decisão 4 — Autor do evento é quem tocou

- Cada evento grava o `createdById` do usuário logado **no momento do toque**. A API só aceita se for o usuário da
  sessão que envia. Se não for, responde `WRONG_USER` e **não grava**.
- O aparelho mantém esses eventos **pendentes**, e não recusados. A tela mostra "N lançamentos aguardando <nome>
  entrar para sincronizar". Eles sobem quando aquela pessoa entrar de novo e nunca sobem em nome de outra.
- Sessão expirada (401) não apaga a fila: a tela mostra "Entre de novo para sincronizar", que esquece o usuário
  guardado no aparelho e leva ao login (voltando para a bateria). O botão Sair (na pista e na lista de baterias)
  fica bloqueado enquanto houver pendentes **do próprio usuário**; pendentes de outra pessoa não bloqueiam.
- Qualquer `TIMEKEEPER` ou `ORGANIZER` lança em qualquer bateria (single-tenant, equipe pequena; sem escala de
  cronometristas nesta fase).

**Por quê:** a auditoria (§2.3) precisa dizer quem fez o lançamento. Subir em nome de quem está logado depois
apagaria essa informação.

## Decisão 5 — Bateria sem grid não abre na pista

- O pacote offline da bateria traz os pilotos do **grid gerado** (nº, nome, inscrição e categoria; nenhum outro
  dado pessoal) e as regras vigentes de cada categoria.
- Sem grid, a API responde `409 GRID_PENDING` e a lista mostra a bateria como "grid pendente", sem abrir.
- **Atualização (09/12/2026):** o grid passou a ser **opcional** (não há hora certa de largar; o organizador decide).
  Bateria sem grid baixa o pacote com os confirmados das categorias dela, pela ordem do nº de largada; com grid, vem a
  ordem do grid e os confirmados de depois entram no fim. O ao vivo segue a mesma lista. `GRID_PENDING` não é mais
  enviado pelo pacote; no painel do evento ele só marca grid já gerado e desatualizado.
- **Diferença do spec (§5.5):** quem baixa o pacote é só a **lista de baterias**, a cada abertura dela (ou no
  "Atualizar"). A tela de pista **não** atualiza o pacote em segundo plano: usa o que foi salvo ao escolher a
  bateria. Piloto confirmado depois do download aparece como "Fora da lista" até voltar à lista e abrir de novo.
- Pacote de bateria que saiu da lista da API e não tem pendentes é apagado do aparelho ao abrir a lista online
  (só o pacote; eventos de tempo nunca são apagados). Offline, nada é apagado.

**Por quê:** sem grid não há lista de pilotos confiável. Abrir só com "fora da lista" geraria uma bateria inteira
de passagens não identificadas.

## Decisão 6 — Sincronização e mescla de aparelhos

- **Grava antes de mostrar:** o toque só aparece na tela depois de salvo no IndexedDB (Dexie). Se a gravação
  falhar (cota, navegação privada), aparece o erro vermelho fixo "Não foi possível salvar no aparelho".
- **Envio:** lotes de até 50 eventos (a API aceita até 200), em ordem de `deviceTimestamp`, com
  `INSERT … ON CONFLICT (id) DO NOTHING`. Id repetido conta como aceito. Um evento inválido é recusado sozinho
  (`INVALID`, `WRONG_HEAT`, `NOT_IN_HEAT`) e fica visível no aparelho, sem travar a fila. Nova tentativa a cada 5 s
  com pendentes; depois de falha, espera crescente até 30 s; cada requisição tem limite de 15 s. Erro permanente
  numa bateria não trava as outras. `429` conta como "tentar de novo", nunca como recusa.
- **Leitura:** depois do envio, o aparelho busca os eventos de outros aparelhos com um cursor
  (`serverReceivedAt`, `id`). Para o cursor não perder lote, cada lote gravado recebe `serverReceivedAt` maior que
  o de todos os anteriores da bateria (o lote inteiro com o mesmo carimbo, depois da trava da bateria).
- **Relógio:** cada resposta traz `serverNow`. O aparelho guarda o offset da medição com menor ida e volta. Sem
  medição, usa o último offset salvo e mostra "Relógio não sincronizado". A base local é monotônica
  (`performance.now()`), mas se o relógio do sistema passar mais de 1 s **à frente** dela (o Android pode parar o
  monotônico com o tablet dormindo) ela é reancorada: o offset continua, as medições antigas saem e volta "Relógio
  não sincronizado" até a próxima resposta. Relógio do sistema **atrás** da base é ajuste NTP/NITZ para trás, nunca
  sono: a base não muda, e os horários seguem contínuos e crescentes. Um ajuste para a frente não se distingue do
  sono (limite aceito). A pista pede a tela sempre acesa (Screen Wake Lock) com a bateria aberta.
- **Mescla:** passagens de outros aparelhos entram nos cartões e em "Últimas passagens". "Desfazer última" só
  desfaz o que **este** aparelho lançou.
- **Duplicata provável:** duas passagens do mesmo piloto vindas de aparelhos **diferentes** com intervalo menor
  que a volta mínima da categoria são sinalizadas com "REPETIDO?" e um **Desfazer** (mesmo aviso do ADR 0001).
  Se a categoria não tiver volta mínima (0 ou ausente), a janela é de **10 s**. Nada é apagado sozinho.
- Rate limit do envio **por sessão** (120 lotes/min), e não por IP: os tablets da pista costumam sair pelo mesmo
  roteador.

## Decisão 7 — App instalável que abre sem internet (service worker)

- `@angular/service-worker`, ligado só no build de produção. Ele registra quando a tela estabiliza ou em até 30 s
  (`registerWhenStable:30000`).
- `ngsw-config.json`:
  - grupo `app` com `installMode: prefetch`: `index.html`, CSS e **todos** os `.js`, inclusive os chunks lazy da
    cronometragem. Assim a tela de pista abre offline mesmo que nunca tenha sido visitada naquele aparelho;
  - grupo `assets` (imagens e fontes) sob demanda;
  - **nenhum `dataGroup` para `/api/**`**. Os dados offline vêm do IndexedDB, não do cache HTTP. Uma resposta
    velha da API servida do cache esconderia que o aparelho está sem conexão;
  - `navigationUrls` exclui `/api/**`: o retorno do OAuth do Mercado Pago (`/api/payments/mercadopago/callback`) é
    uma navegação do navegador e precisa chegar à API, não ao `index.html` do cache.
- **Versão nova:** quando o service worker termina de baixar uma versão nova (`VERSION_READY`), a tela de pista
  mostra "Nova versão disponível — atualize entre baterias", com o botão **Atualizar**. O app **nunca recarrega
  sozinho**: trocar de versão no meio de uma bateria tiraria a tela do cronometrista na hora errada. Os lançamentos
  estão no IndexedDB, então atualizar não perde nada.
- **Manifesto e ícones provisórios:** nome "MXPro", cores da marca padrão (`#E8590C`) e os ícones gerados pelo
  `ng add`. O manifesto é um arquivo estático e não segue a marca configurada em tempo de execução. Ele será
  trocado quando o contratante enviar a identidade visual (§9). O mesmo vale para o
  `<meta name="theme-color">` do `index.html` (também `#e8590c`, fixo): provisório como o manifesto.
- **Sem internet com o service worker ativo**, uma chamada à API volta como `504` sem corpo (não status 0). O
  front trata esse `504` como "Sem conexão com o servidor" (`isOfflineError` em `core/http/api-problem.ts`), em
  vez de mandar `ngsw-bypass` em toda chamada: vale também para o `504` de um proxy com a API fora do ar.

## Consequências

- Uma bateria pode ser cronometrada do início ao fim sem internet. O roteiro de teste manual está no README e foi
  executado no Chrome com o build de produção: 16 lançamentos com recarga offline no meio, 16 linhas no banco, uma
  por evento, e bateria `FINISHED`.
- A identificação de passagens não identificadas, as correções pós-bateria com motivo escrito e o recálculo da
  classificação ao vivo ficam para a fase 6.
- Pacotes de baterias que saíram da lista e não têm pendentes são limpos ao abrir a lista online; os eventos de
  tempo ficam no aparelho (não há limpeza deles nesta fase).
