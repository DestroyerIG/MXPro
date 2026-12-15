<div align="center">

# RD Cronometragem

**Plataforma de gestão de provas de motociclismo off-road**

Inscrição com Pix, cronometragem offline na pista e resultado ao vivo no celular e no telão.<br>
Motocross • Enduro • Enduro de Regularidade • Cross Country • Supercross/Arenacross

[![CI](https://github.com/DestroyerIG/RD-Cronometragem/actions/workflows/ci.yml/badge.svg)](https://github.com/DestroyerIG/RD-Cronometragem/actions/workflows/ci.yml)
![Angular](https://img.shields.io/badge/Angular-22-DD0031?logo=angular&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-workspaces-F69220?logo=pnpm&logoColor=white)
![Vitest](https://img.shields.io/badge/testes-Vitest-6E9F18?logo=vitest&logoColor=white)
![Status](https://img.shields.io/badge/status-em%20desenvolvimento-E8590C)

</div>

---

## Sumário

- [Sobre o projeto](#sobre-o-projeto)
- [Telas](#telas)
- [Funcionalidades](#funcionalidades)
- [Princípios de arquitetura](#princípios-de-arquitetura)
- [Stack](#stack)
- [Começando](#começando)
- [Rotas disponíveis](#rotas-disponíveis)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Qualidade e testes](#qualidade-e-testes)
- [Roadmap](#roadmap)
- [Convenções](#convenções)
- [Documentação](#documentação)
- [Licença](#licença)

## Sobre o projeto

O RD Cronometragem é um sistema web **exclusivo, desenvolvido sob demanda** (single-tenant, não é SaaS) para organizar provas
off-road de ponta a ponta. O organizador configura formato da prova, categorias, pontuação e forma de cronometrar
sem precisar de programador. Os pilotos se inscrevem e pagam por Pix, a equipe de pista lança passagens em tablet
ou celular, **mesmo sem internet**, e o público acompanha a classificação **ao vivo**.

**Jornada de uma prova**

```
Configurar → Inscrições → Check-in → Largada → Cronometragem → Resultado → Campeonato
```

| Perfil | O que faz no sistema |
|---|---|
| **Organizador** | Eventos, campeonatos, regras, inscrições, financeiro, equipe; fecha e oficializa resultados |
| **Secretaria** | Check-in e vistoria, conferência de pagamentos, número de largada e grid |
| **Cronometrista** | Passagens, voltas, penalidades e bandeirada na tela de pista (funciona offline) |
| **Piloto** | Inscrição, pagamento via Pix, resultados, histórico e pontuação do campeonato |
| **Público e equipes** | Classificação ao vivo no celular ou no telão, sem login |

> **Estado atual:** fundação (API, banco, login por perfil, CI), eventos, regras do motocross, inscrição com Pix,
> **cronometragem offline real**, **resultados ao vivo** (página pública e telão), **resultado oficial** em PDF e
> planilha, **campeonato** com descarte e desempate e **área do piloto** prontos. **Enduro (tempo digitado)
> disponível**: especiais, inscrição manual, resultado oficial e ranking. As demais modalidades e o CH do enduro são a
> próxima fase (veja o [roadmap](#roadmap)).

## Telas

<table>
  <tr>
    <td width="50%"><img src="docs/imagens/painel-do-evento.png" alt="Painel do evento com totais, próximas baterias e inscritos por categoria"></td>
    <td width="50%"><img src="docs/imagens/cronometragem.png" alt="Tela de cronometragem para tablet com cartões por piloto e últimas passagens"></td>
  </tr>
  <tr>
    <td align="center"><b>Painel do evento</b><br><sub>Totais, próximas baterias e inscritos por categoria</sub></td>
    <td align="center"><b>Cronometragem (tablet)</b><br><sub>Um toque = uma passagem • indicador offline com fila de envio</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/imagens/telao-ao-vivo.png" alt="Telão com classificação ao vivo"></td>
    <td width="50%"><img src="docs/imagens/componentes.png" alt="Catálogo de componentes do design system"></td>
  </tr>
  <tr>
    <td align="center"><b>Telão ao vivo</b><br><sub>Paginação automática • espaço para patrocinadores</sub></td>
    <td align="center"><b>Design system</b><br><sub>Tokens, tema claro/escuro e componentes base</sub></td>
  </tr>
</table>

## Funcionalidades

### Disponíveis

- **Design system com identidade configurável:** todas as cores vêm de design tokens (CSS variables). Nome, logo e
  cor do contratante vêm da API e são aplicados em tempo de execução; os tons derivados são calculados para garantir
  contraste **WCAG AA**. A última marca fica guardada no aparelho, para as telas abrirem certas mesmo offline. Tem
  tema claro e escuro.
- **Painel do organizador:** menu lateral responsivo (vira gaveta no celular) e painel do evento com **dados reais**:
  seletor de evento (abre o próximo publicado), totais, próximas baterias no fuso do evento e inscritos por categoria.
  Inscritos, pagos e pendentes vêm das inscrições reais.
- **Eventos, categorias e baterias:** campeonatos e etapas (de um ou mais dias), publicar, encerrar inscrições,
  cancelar; categorias do evento com modalidade, valor em reais e vagas; programação de baterias com uma ou mais
  categorias. Catálogo único de categorias. Secretaria consulta; só o organizador altera.
- **Regras da prova (Motocross):** tela por categoria com o modelo pronto do escopo (grid por sorteio, tempo + 2
  voltas, volta mínima 0:45.000, +10 s por infração), tabela de pontos editável e desempate. O motor de regras calcula
  resultado da bateria e geral do dia; depois da largada a configuração fica congelada e cada mudança vira uma nova
  versão com motivo.
- **Recebimento pelo Mercado Pago:** na tela Financeiro, o organizador conecta a conta do Mercado Pago do contratante
  (OAuth com PKCE): o sistema nunca vê a senha, guarda os tokens criptografados e renova o acesso sozinho antes de
  vencer. Os Pix das inscrições serão gerados nessa conta.
- **Taxa do Mercado Pago paga pelo piloto:** percentual e/ou valor fixo configuráveis no Financeiro, calculados por
  dentro (o organizador recebe o valor da inscrição). Vale também no Pix da diferença de categoria; no Pix manual não
  há taxa. O piloto vê o total antes de se inscrever.
- **Inscrição pelo celular com Pix:** link público do evento com o formulário do escopo (nome, nº de largada,
  categoria, moto, equipe, WhatsApp e aceite do termo); a primeira inscrição cria a conta do piloto. O WhatsApp é
  do cadastro do piloto (ele muda em "Meu perfil") e serve para a organização avisar de diferença de valor: a lista
  de inscritos mostra o número e o "Enviar por WhatsApp" da diferença abre a conversa com o piloto. Vaga e número ficam
  reservados por 30 minutos; a tela de pagamento mostra o QR Code e o "copia e cola" e muda sozinha para
  "Inscrição confirmada!". Textos do termo e da política de privacidade são **provisórios** até o contratante enviar
  os oficiais.
- **Inscritos, check-in e vistoria:** lista da secretaria com filtros e busca, vistoria com quem e quando, troca do
  nº de largada com motivo registrado na auditoria, e destaque para quem pagou depois do prazo e ficou sem vaga. O
  painel do evento conta inscritos, pagos e pendentes de verdade.
- **Troca de categoria:** o organizador troca a categoria de uma inscrição, com motivo. Se a nova for mais cara, gera
  um Pix só da diferença e manda ao piloto por WhatsApp ou e-mail; se for mais barata, devolve por fora e registra a
  devolução. A lista mostra "Falta R$ X" ou "Devolver R$ X" até resolver.
- **Grid de largada:** por bateria, com todos os inscritos pagos, pela regra de largada da categoria: sorteio (a
  semente fica registrada, então o resultado pode ser refeito e conferido) ou ordem de inscrição. Avisa quando
  alguém pagou depois de gerado e sinaliza quem está sem vistoria; bateria com grid em dia aparece como "Pronta"
  no painel.
- **Login por perfil:** cada perfil cai na sua área; sessão em cookie httpOnly; a cronometragem abre offline.
- **Cronometragem offline** ([ADR 0006](docs/decisions/0006-cronometragem-offline.md)):
  - lista de baterias do cronometrista; ao abrir com internet, o tablet **baixa cada bateria para uso offline**
    (pilotos do grid e regras). Bateria sem grid aparece como "grid pendente" e não abre;
  - **LARGADA** na própria tela de pista. Se dois aparelhos derem a largada, vale a mais cedo e a tela avisa a
    diferença;
  - um toque no cartão registra uma passagem; penalidade e desclassificação "armam" o próximo toque; **Desfazer**
    no lugar de diálogos de confirmação; bandeirada;
  - **piloto fora da lista**: teclado numérico grande e cartão provisório. A API vincula ao piloto se o número
    correr a bateria; senão, a passagem fica "não identificada" (nunca é recusada);
  - cada toque é **gravado no aparelho (IndexedDB) antes de aparecer na tela** e sobe para a API em lotes, sem
    duplicar, quando houver conexão. Recarregar a página offline volta para a mesma bateria com tudo intacto;
  - cabeçalho com **OFFLINE - N pendentes**, "Relógio não sincronizado", recusados pelo servidor com o motivo e
    lançamentos aguardando o autor entrar de novo. Cada lançamento sobe sempre em nome de quem tocou;
  - dois cronometristas na mesma bateria veem as passagens um do outro; passagem repetida entre aparelhos é
    sinalizada com "REPETIDO?" e Desfazer;
  - largada e bandeirada mudam o status da bateria (`IN_PROGRESS` / `FINISHED`), sempre com registro na auditoria.
- **App instalável que abre sem internet:** service worker do Angular guarda o app inteiro no aparelho (inclusive a
  cronometragem). Versão nova aparece como aviso na tela de pista ("atualize entre baterias") e o app nunca
  recarrega sozinho. Ícones e cores do manifesto são provisórios até a identidade visual do contratante.
- **Resultados ao vivo** ([ADR 0007](docs/decisions/0007-resultados-ao-vivo-sse.md)):
  - cada lote aceito da pista recalcula a classificação **no servidor, com o motor de regras**, e ela chega ao
    público em até ~2 s por **SSE** (Server-Sent Events). Se o SSE falhar, a tela pergunta a cada 3 s (polling);
  - **página pública para celular** (`/ao-vivo/<evento>`), sem login: abas por categoria (e por dia, em evento de
    vários dias), bateria em andamento com POS / Nº / PILOTO / VOLTAS / MELHOR / DIF. e "Volta 7/10", baterias
    encerradas e **geral do dia** da categoria (provisório até a última bateria do dia terminar);
  - **telão** (`/ao-vivo/<evento>/telao`): segue sozinho a bateria no ar, mostra "BANDEIRADA" no fim, alterna as
    categorias de baterias mistas e pagina baterias grandes; `?bateria=<id>` fixa uma bateria;
    `?categoria=<id>` fixa uma categoria (sem rodízio; entre baterias, o último resultado dela; o link sai
    pronto em Resultados, "Telão mostra");
  - **telões por código** (`/telao`): a TV mostra um código de 4 números; em **Telões** (`/painel/teloes`) a equipe
    digita o código, dá um nome à TV e escolhe o evento e a categoria. A TV lembra a escolha, e o painel troca à
    distância o que cada TV mostra e indica se ela está conectada (ADR 0013);
  - **música de fundo** nas TVs conectadas por código: o organizador envia os MP3 em Telões, e a equipe liga a música e
    ajusta o volume de cada TV. Nada aparece no telão
    ([ADR 0015](docs/decisions/0015-musicas-do-telao-no-supabase-storage.md));
  - **patrocinadores** do evento (nome e URL do logo) em rodízio no rodapé do telão, cadastrados pelo organizador;
  - sem conexão, aparece "Sem conexão. Classificação atualizada às HH:MM"; ao voltar, retoma sozinho;
  - só nº, nome (completo ou iniciais, conforme a configuração) e equipe: nenhum dado pessoal nas rotas públicas.
- **Resultado oficial** ([ADR 0008](docs/decisions/0008-resultado-oficial.md)):
  - tela **Resultados** do organizador: escolhe evento e dia e vê cada categoria com o estado (em andamento, pronta
    para oficializar ou oficial), as baterias encerradas e as passagens não identificadas;
  - **revisão da categoria no dia:** resultado de cada bateria e geral do dia, com **+ Penalidade**,
    **Desclassificar** e **Desfazer…** por piloto, sempre com motivo. Passagens "fora da lista" são **vinculadas** a
    uma inscrição ou **descartadas** por um evento novo (nunca por edição), com motivo e auditoria;
  - **oficializar** congela o resultado da categoria no dia numa **revisão** (1, 2, 3…). Evento que chega depois não
    muda o oficial: o painel avisa e oferece **Reabrir**, com motivo. A revisão anterior continua guardada;
  - **PDF** (público, na página ao vivo) e **planilha `.xlsx`** (só o organizador), gerados no servidor a partir da
    revisão, com a marca do contratante. O PDF lista as penalidades e desclassificações com os motivos;
  - a página pública mostra "Oficial · Revisão N" e o link do PDF em segundos, sem recarregar.
- **Campeonato** ([ADR 0009](docs/decisions/0009-campeonato.md)):
  - ranking por categoria **calculado na hora** a partir dos resultados oficiais vigentes: soma os pontos de cada
    bateria de todas as etapas oficializadas. Etapa reaberta sai do ranking na hora e volta ao oficializar de novo;
  - regras do campeonato: **descarte** das N piores etapas (etapa faltada vale 0) e **desempate** por mais vitórias
    de bateria (depois 2º, 3º… e a última etapa) ou pela última etapa. Empate que persiste divide a posição;
  - tela **Campeonato** do painel: abas por categoria, colunas ET1, ET2… com a etapa descartada entre parênteses e
    "–" para etapa ainda não realizada, "Atualizado após a Etapa N" e **Editar regras** (só o organizador, com
    auditoria);
  - **PDF** (uma categoria ou todas) e **planilha** (uma aba por categoria) com a marca do contratante, o nome
    público dos pilotos e o cabeçalho "Atualizado após a Etapa N — gerado em DD/MM/AAAA HH:MM". Batem número a número
    com a tela.
- **Área do piloto** (`/piloto`, com login): **Resumo** (etapas, vitórias e pódios de bateria, melhor dia, posição
  em cada campeonato e a próxima etapa com **Inscrever-se** ou "Inscrito"), **Campeonatos** (ranking completo da
  categoria, com a linha dele destacada), **Histórico** (cada prova oficial com a posição no dia, as baterias, os
  pontos e o PDF oficial), **Minhas inscrições** e **Meu perfil** (nome, WhatsApp e troca de senha com a senha
  atual; ao trocar, os outros aparelhos saem da conta). O piloto só vê o ranking das categorias que disputa.

- **Enduro com tempo digitado** ([ADR 0010](docs/decisions/0010-enduro-tempo-manual.md)):
  - para quem cronometra com equipamento próprio: o organizador configura especiais (ES1, ES2…), pontos e desempate
    (`BEST_SPECIAL` ou `LAST_SPECIAL`); a equipe digita o tempo de cada piloto em cada especial numa grade;
  - o motor soma as especiais, ordena, calcula a diferença e os pontos; quem não tem tempo em alguma especial fica
    "Não completou", sem posição e sem pontos;
  - tempos **append-only**: corrigir ou apagar um tempo exige motivo e vai para a auditoria;
  - **inscrição manual** pela secretaria, já confirmada e sem Pix, com busca de piloto existente (e-mail mascarado) para
    não duplicar o cadastro, e termo assinado em papel registrado;
  - oficializar, PDF, planilha, reabrir e o ranking do campeonato são os mesmos do motocross. O público vê só o link do
    PDF oficial do enduro.

### Planejadas

Regras das demais modalidades • Enduro (controles de horário) • integração com transponder • página
pública do campeonato • LGPD (exportação e anonimização dos dados do piloto).

## Princípios de arquitetura

1. **A cronometragem nunca perde um lançamento.** Tudo o que o cronometrista toca é salvo no aparelho primeiro e
   sincronizado depois.
2. **Eventos imutáveis (append-only).** Passagens, penalidades e desclassificações são eventos. Classificação e
   resultados são **derivados** deles. Corrigir é registrar um novo evento (`UNDO`), nunca editar ou apagar.
3. **Toda correção de tempo é auditada:** quem, quando, por quê, valor antes e depois.
4. **Regras de prova são dados, não código.** O motor de regras é uma biblioteca pura e determinística: mesmos
   eventos + mesma configuração = mesmo resultado.
5. **Idempotência em tudo que sincroniza.** Cada evento tem UUID gerado no aparelho, e reenvios não duplicam nada.
6. **Tempo em milissegundos inteiros e dinheiro em centavos inteiros.** A formatação acontece só na apresentação.
7. **Identidade visual do contratante** aplicada por configuração em telas públicas, telão e PDFs.
8. **LGPD:** coleta mínima de dados e nada de dados pessoais em páginas públicas.

Detalhes em [`docs/arquitetura.md`](docs/arquitetura.md).

## Stack

| Camada | Tecnologia |
|---|---|
| Front-end | **Angular 22** (standalone components, Signals, `OnPush`, zoneless, rotas lazy por área) |
| Estilo | **Tailwind CSS 4** sobre design tokens próprios (paleta padrão do Tailwind desativada) |
| Linguagem | **TypeScript** em modo `strict` |
| Monorepo | **pnpm workspaces** |
| Testes | **Vitest** + Angular TestBed (`RouterTestingHarness`, testes de componente e de funções puras) |
| Offline (planejado) | `@angular/service-worker` + IndexedDB (Dexie) |
| Banco | **PostgreSQL 18** + **Prisma 7** (migrations versionadas, travas `CHECK` no banco), Docker Compose |
| API | Node.js + Fastify + Zod, sessão em cookie httpOnly, SSE (Server-Sent Events) para o ao vivo |

## Começando

### Pré-requisitos

- **Node.js 22.20** ou superior
- **pnpm 12** (`npm install -g pnpm`)

### Instalação e execução

```bash
git clone https://github.com/DestroyerIG/RD-Cronometragem.git
cd RD-Cronometragem
pnpm install
cp .env.example .env
pnpm db:up && pnpm db:migrate && pnpm db:seed   # banco (requer Docker)
pnpm dev            # front em http://localhost:4200 + API em http://localhost:3000
```

### Banco de dados (desenvolvimento)

Requer **Docker** em execução. O Postgres sobe na porta **5433** (para não conflitar com uma instalação local).

```bash
cp .env.example .env   # ajuste se necessário; o .env nunca é versionado
pnpm db:up             # sobe o PostgreSQL 18 (docker compose)
pnpm db:migrate        # aplica as migrations
pnpm db:seed           # dados fictícios: usuários, marca, campeonato, etapas, categorias, baterias e inscrições
pnpm db:studio         # (opcional) navegador visual do banco
```

Usuários do seed: `organizador@mxpro.test`, `secretaria@mxpro.test`, `cronometrista@mxpro.test` e
`piloto@mxpro.test`, todos com a senha `SEED_PASSWORD` do `.env`. O seed também cria a "Copa Verão de
Motocross" 2027: a Etapa 2 publicada, com 6 categorias, 6 baterias e os 8 inscritos da página 5 do escopo
(pagos e pendentes, vistoria aprovada e pendente), e a Etapa 3 em rascunho. Os pilotos fictícios entram com
`<nome.sobrenome>@mxpro.test` e a mesma senha. É idempotente e se recusa a rodar com `NODE_ENV=production`.

**Modelo de eventos:** campeonato → evento (etapa ou avulso, de um ou mais dias) → categorias do evento
(modalidade, valor em centavos e vagas, a partir de um catálogo único de categorias) → baterias, que podem
juntar mais de uma categoria. Regras críticas também são garantidas pelo próprio banco (`CHECK` e chaves
compostas): datas e janela de inscrição coerentes, valores não negativos, categoria sem duplicata e bateria
ligada só a categorias do mesmo evento.

**Modelo de inscrições** ([ADR 0004](docs/decisions/0004-inscricoes-e-pix.md)): inscrição (piloto × categoria
do evento) → cobranças Pix, mais o registro dos consentimentos (LGPD). O banco garante:
- nº de largada de 1 a 3 dígitos ("05" e "5" são números diferentes), que pode repetir na categoria para pilotos diferentes (a pista e o resultado diferenciam pelo nome);
- uma inscrição ativa por piloto em cada categoria;
- prazo de reserva da vaga enquanto o Pix não é pago;
- uma cobrança em aberto por inscrição;
- webhook do gateway gravado uma única vez.

**Mercado Pago** ([ADR 0005](docs/decisions/0005-mercado-pago-oauth.md)): para conectar uma conta em desenvolvimento,
é preciso um aplicativo no Mercado Pago ("Suas integrações"):
1. cadastre nele a URL de retorno, igual a `MP_REDIRECT_URI`;
2. habilite o PKCE;
3. cadastre o webhook (`/api/payments/mercadopago/webhook`, evento "Order") e preencha as variáveis `MP_*` e
   `PAYMENT_TOKEN_KEY` no `.env` (veja o `.env.example`).

Sem elas, a tela Financeiro explica o que falta e o resto do sistema funciona normalmente.

### Scripts

| Comando (na raiz) | O que faz |
|---|---|
| `pnpm dev` | Front (`ng serve`) e API (`tsx watch`) juntos; `dev:web` / `dev:api` sobem só um |
| `pnpm build` | Build de produção de todos os pacotes |
| `pnpm test` | Testes unitários de todos os pacotes |
| `pnpm typecheck` | Checagem de tipos (`tsc --noEmit`) |
| `pnpm lint` / `lint:fix` | ESLint em todo o monorepo (TypeScript, Angular e acessibilidade dos templates) |
| `pnpm db:up` / `db:down` | Sobe / derruba o PostgreSQL de desenvolvimento |
| `pnpm db:migrate` | Cria/aplica migrations (Prisma) |
| `pnpm db:seed` | Popula o banco com dados fictícios |

No pacote do front (`apps/web`): `pnpm exec ng build`, `pnpm exec ng test --watch=false`,
`pnpm exec ng generate component features/<area>/<nome>`.

## Rotas disponíveis

| Rota | Tela | Quem acessa |
|---|---|---|
| `/entrar` | Login (e-mail e senha) | Equipe e pilotos |
| `/painel` | Painel do evento | Organizador / secretaria |
| `/painel/eventos` | Lista de eventos com filtro por status | Organizador / secretaria (só consulta) |
| `/painel/eventos/novo` · `/painel/eventos/:id` | Criar e editar evento; publicar, encerrar/reabrir inscrições, cancelar e excluir rascunho | Organizador (secretaria vê sem editar) |
| `/painel/eventos/:id?aba=categorias` · `?aba=baterias` | Categorias do evento (modalidade, valor em reais, vagas) e programação de baterias (uma ou mais categorias, horário no fuso do evento) | Organizador (secretaria vê sem editar) |
| `/painel/eventos/:id?aba=patrocinadores` | Patrocinadores do telão: nome e URL do logo, com ordem | Organizador (secretaria vê sem editar) |
| `/painel/eventos/:id/categorias/:eventCategoryId/regras` | Regras da prova da categoria: modelo pronto, largada, término, duração, baterias, volta mínima, penalidade, % mínimo para classificar, tabela de pontos e desempate. Depois da largada, mudar exige motivo e cria nova versão | Organizador (secretaria vê sem editar) |
| `/painel/categorias` | Catálogo de categorias: criar, renomear, desativar e excluir as nunca usadas | Organizador (secretaria vê sem editar) |
| `/painel/inscricoes` | Inscritos - **Nova inscrição** (manual, já confirmada, sem Pix) - Check-in e vistoria: filtros (categoria, Pagos, Pendentes, Sem vistoria), busca por nome ou número, vistoria e troca do nº de largada com motivo; destaca "pago sem vaga" | Organizador / secretaria |
| `/painel/eventos/:id/baterias/:heatId/grid` | Grid de largada da bateria: todos os pagos, na ordem da regra de largada (sorteio com semente registrada ou ordem de inscrição); avisa quem pagou depois e quem está sem vistoria | Organizador / secretaria |
| `/painel/financeiro` | Conta do Mercado Pago que recebe as inscrições: conectar (OAuth), ver a conta e desconectar | Organizador |
| `/painel/teloes` | Telões: conectar TV pelo código, trocar evento/categoria de cada uma à distância, ver se está conectada, ligar a música e o volume, e desconectar. O organizador também envia as músicas | Organizador / secretaria |
| `/painel/resultados` · `?evento=<id>` | Resultados por categoria no dia: estado, baterias encerradas, não identificadas e os botões Revisar, PDF, Planilha e Reabrir (a secretaria também abre a lista; só os itens de Enduro têm link, para a grade) | Organizador / secretaria |
| `/painel/resultados/:eventId/:eventCategoryId/:day` | Revisão da categoria no dia: correções por piloto, vincular/descartar "fora da lista", geral do dia, avisos depois da oficialização, histórico de revisões e Oficializar | Organizador |
| `/painel/resultados/:eventId/enduro/:eventCategoryId/:day` | Grade de tempos do enduro (piloto × especial): digitar, corrigir com motivo e ver o resultado calculado; só leitura com o dia oficializado | Organizador / secretaria |
| `/painel/eventos/:id/enduro/:eventCategoryId/:day/grid` | Grid de largada do enduro: ordem (sorteio, inscrição ou nº), primeira largada, intervalo e pilotos por horário; ver, gerar de novo, incluir no fim do grid quem confirmou depois (com o horário que vai receber) e baixar o PDF | Organizador / secretaria |
| `/painel/campeonato` · `?campeonato=<id>` | Ranking do campeonato: abas por categoria, etapas com descarte marcado, "Atualizado após a Etapa N", Exportar PDF e Planilha; **Editar regras** (descarte e desempate) só para o organizador | Organizador / secretaria |
| `/painel/<área>` | Cronometragem, Equipe | Organizador / secretaria |
| `/inscricao/:eventId` | Inscrição pelo celular (link do evento): cria a conta do piloto na primeira vez, escolhe categoria, nº de largada, moto e equipe, e segue para o Pix | Público (sem login) |
| `/piloto` | Área do piloto (casa do piloto depois do login): Resumo, com etapas, vitórias, pódios, posição nos campeonatos e a próxima etapa ("Inscrever-se" ou "Inscrito") | Piloto |
| `/piloto/campeonatos` · `?campeonato=<id>&categoria=<id>` | Ranking completo da categoria que o piloto disputa, com a linha dele destacada | Piloto |
| `/piloto/historico` · `/piloto/inscricoes` | Histórico das provas oficiais (posição no dia, baterias, pontos e PDF oficial) e as inscrições | Piloto |
| `/piloto/perfil` | Meu perfil: nome, WhatsApp e troca de senha | Piloto |
| `/minhas-inscricoes` · `/minhas-inscricoes/:id` | Inscrições do piloto e o pagamento: QR Code, "Copiar código Pix" e "Aguardando pagamento…" que muda sozinho para "Inscrição confirmada!" (os links de pagamento levam para cá) | Piloto |
| `/cronometragem` | Baterias para cronometrar: baixa cada uma para uso offline ("Pronta para offline", "grid pendente"); offline, mostra só as já baixadas | Cronometrista / organizador |
| `/cronometragem/:heatId` | Tela de pista para tablet/celular: largada, passagens, penalidade, desclassificação, fora da lista, desfazer e bandeirada, com ou sem internet | Cronometrista / organizador |
| `/ao-vivo` · `/ao-vivo/telao` | Levam ao evento publicado mais próximo de hoje (página pública ou telão); sem nenhum, "Nenhuma prova ao vivo" | Público (sem login) |
| `/ao-vivo/:eventId` | Página pública do evento para celular: abas por categoria e dia, bateria em andamento, encerradas e geral do dia | Público (sem login) |
| `/telao` · `?evento=<id ou atual>` | Tela da TV, página própria em `public/telao.html` que abre até em navegador de TV antigo (ADR 0014): mostra um código de 4 números até ser conectada em Telões; depois, o telão do evento e da categoria escolhidos no painel (ADR 0013), com música de fundo se ligada (ADR 0015) | Público (sem login) |
| `/ao-vivo/:eventId/telao` · `?bateria=<id>` · `?categoria=<id ou nome curto>` | Telão: segue a bateria no ar (ou a fixada), rodízio de categorias e de patrocinadores | Público (sem login) |
| `/componentes` | Catálogo do design system | Desenvolvimento |

A raiz (`/`) leva cada perfil para a sua área. Quem abre uma área sem estar logado vai para `/entrar` e volta
para ela depois do login. Quem abre a área de outro perfil é levado para a sua. Esses guards de rota só melhoram
a navegação: a permissão de verdade é checada pela API em toda rota. Depois do primeiro login confirmado no
aparelho, a cronometragem abre mesmo sem internet.

**API** (`http://localhost:3000`)

| Endpoint | Descrição |
|---|---|
| `GET /api/health` | `200` com API e banco no ar; `503 "degradado"` se o banco cair |
| `POST /api/auth/login` | Login (e-mail e senha); cria sessão em cookie httpOnly. Limite: 10 tentativas/15 min por IP |
| `POST /api/auth/logout` | Encerra a sessão (vale na hora) |
| `GET /api/auth/me` | Usuário logado e validade da sessão |
| `GET /api/users` | Equipe da organização (organizador, secretaria, cronometrista; pilotos fora), por nome: `id, name, email, role, active, createdAt, hasPassword` — **somente organizador** |
| `POST /api/users` | Cadastra `{ name, email, role }` **sem senha** e devolve `{ user, accessToken, expiresAt }` (o token aparece só aqui). E-mail já usado, inclusive por piloto: `409 EMAIL_TAKEN` — **somente organizador** |
| `PATCH /api/users/:id` | Muda `{ name?, role? }`. Trocar o próprio perfil: `409 SELF_CHANGE`; deixar o sistema sem organizador ativo: `409 LAST_ORGANIZER`; id de piloto: `404 USER_NOT_FOUND` — **somente organizador** |
| `POST /api/users/:id/deactivate` · `/reactivate` | Desativa (encerra todas as sessões e invalida os links abertos; a si mesmo: `409 SELF_CHANGE`; último organizador: `409 LAST_ORGANIZER`) e reativa — **somente organizador** |
| `POST /api/users/:id/access-link` | Novo link de acesso `{ accessToken, expiresAt }` (48 h, uso único; invalida os anteriores). Pessoa desativada: `409 USER_DEACTIVATED` — **somente organizador** |
| `GET /api/access/:token` | Link de acesso: `{ name, email }`. Inexistente, usado, vencido ou de pessoa desativada: a mesma `404 ACCESS_LINK_INVALID`. Limite de 10/min por IP — público |
| `POST /api/access/:token` | Cria a senha `{ password }` (8 a 200, a mesma regra da senha do piloto), marca o link como usado e encerra as sessões abertas; `204`. Limite de 10/min por IP — público |
| `GET /api/settings/branding` | Marca do contratante (nome, destaque, cor, logo) — público |
| `PUT /api/settings/branding` | Altera a marca — **somente organizador** |
| `GET /api/championships` · `GET /api/championships/:id` | Campeonatos com o número de etapas e as regras (descarte e desempate) — organizador e secretaria |
| `POST /api/championships` · `PATCH`/`DELETE /api/championships/:id` | Cria, renomeia, muda as regras (`discardCount` de 0 a 20, `tiebreak` `COUNTBACK` ou `LAST_STAGE`, com auditoria) e exclui (só sem etapas) — **somente organizador** |
| `GET /api/championships/:id/standings` · `?categoryId=` | Ranking por categoria, calculado na hora a partir dos oficiais vigentes: etapas (realizadas ou não), linhas com nome completo, pontos por etapa, descarte, total, vitórias e pódios. `404 STANDINGS_CATEGORY_NOT_FOUND` para categoria fora do campeonato — organizador e secretaria |
| `GET /api/championships/:id/standings.pdf` · `?categoryId=` · `.xlsx` | PDF (uma categoria, ou todas, uma por página) e planilha (uma aba por categoria) do ranking, com o nome público dos pilotos; arquivo `campeonato-<slug>-<temporada>-etapa-<N>` — organizador e secretaria |
| `GET /api/events` · `GET /api/events/:id` | Eventos (filtros `status` e `championshipId`), com a janela de inscrição e se está aberta agora — organizador e secretaria |
| `GET /api/events/:id/dashboard` | Painel do evento numa resposta só: evento, modalidades, próximas baterias e inscritos por categoria — organizador e secretaria |
| `POST /api/events` · `PATCH /api/events/:id` | Cria (como rascunho) e edita; as regras entre campos valem no resultado da edição — **somente organizador** |
| `POST /api/events/:id/publish` · `/cancel` | Publica (exige ao menos uma categoria) e cancela — **somente organizador** |
| `GET /api/events/:id/deletion-summary` | Prévia da exclusão: nome, contagens (categorias, baterias, inscrições, pagamentos, pagos, pendentes, tempos de cronometragem, tempos do enduro, resultados oficiais) e campeonato — **somente organizador** |
| `DELETE /api/events/:id` | Exclui o evento em qualquer status, com tudo o que ele tem (ADR 0011). Corpo `{ confirmName }` igual ao nome do evento; diferente → `400 EVENT_NAME_MISMATCH`. Consentimentos ficam sem a inscrição; grava auditoria `event.delete` — **somente organizador** |
| `GET /api/categories` · `POST` · `PATCH`/`DELETE /api/categories/:id` | Catálogo de categorias (filtro `active`); categoria já usada é desativada, não excluída — leitura: organizador e secretaria; alteração: **somente organizador** |
| `GET`/`POST /api/events/:id/categories` · `PATCH`/`DELETE …/:eventCategoryId` | Categorias do evento: modalidade, valor em centavos e vagas. Não sai do evento se estiver em bateria ou for a última de um evento publicado |
| `GET`/`PUT /api/events/:id/categories/:eventCategoryId/rules` | Regras da prova da categoria (configuração versionada do motor). Sem nada salvo, devolve o modelo pronto. Depois da largada fica congelada: mudar exige motivo e cria nova versão — alteração: **somente organizador** |
| `GET`/`POST /api/events/:id/heats` · `PATCH`/`DELETE …/:heatId` | Baterias com uma ou mais categorias e horário dentro das datas do evento (no fuso dele). Só bateria programada é alterada |
| `GET`/`DELETE /api/payments/mercadopago` | Conta do Mercado Pago conectada (sem tokens) / desconectar — **somente organizador** |
| `POST /api/payments/mercadopago/connect` | Inicia a conexão OAuth: devolve a URL de autorização do Mercado Pago — **somente organizador** |
| `GET /api/public/events/:id` | Página pública do evento publicado (sem login): categorias, valores e vagas restantes. Nenhum dado pessoal |
| `POST /api/public/events/:id/registrations` | Inscrição (sem login): na primeira vez cria a conta do piloto e já entra; reserva vaga e nº por 30 min e gera o Pix. Conta, inscrição e aceite do termo são gravados juntos (tudo ou nada); limite de tentativas por IP |
| `GET /api/registrations/:id` · `POST …/pix` | Situação da inscrição para a tela "Aguardando pagamento" (consulta o Mercado Pago a cada ~10 s) e novo Pix depois de vencido — **o próprio piloto** (a equipe também consulta) |
| `GET /api/me/registrations` | Inscrições do piloto logado |
| `GET` · `PATCH /api/me/profile` | Perfil do piloto logado: nome, e-mail (só leitura) e WhatsApp; o PATCH muda nome e WhatsApp, com auditoria — **somente piloto** |
| `POST /api/auth/password` | Troca a própria senha (pede a atual); encerra as outras sessões; mesmo limite de tentativas do login — qualquer usuário logado |
| `GET /api/me/pilot/summary` | Resumo do piloto logado: etapas, vitórias e pódios de bateria, melhor posição num dia, campeonatos com posição e total, e a próxima etapa — **somente piloto** |
| `GET /api/me/pilot/history` | Provas do piloto logado com oficial vigente: evento, categoria, dia, posição, pontos, baterias e o link do PDF oficial — **somente piloto** |
| `GET /api/me/championships/:id/standings?categoryId=` | Ranking da categoria visto pelo piloto: nome público, sem o id dos outros, linha dele com `isMe`. `404 NOT_IN_CHAMPIONSHIP` se ele não disputa a categoria — **somente piloto** |
| `POST /api/events/:id/registrations/manual` | Inscrição manual já confirmada, sem Pix: piloto existente ou novo (sem acesso; e-mail opcional), nº de largada, moto, equipe, WhatsApp (opcional) e termo em papel. `409 PILOT_EMAIL_EXISTS` devolve o id do piloto já cadastrado — organizador e secretaria |
| `GET /api/pilots?search=` | Busca de pilotos por nome ou e-mail (mínimo 2 caracteres, até 20 itens `{ id, name, emailMasked, lastRaceNumber }`) — organizador e secretaria |
| `GET /api/events/:id/enduro/:eventCategoryId/:day` | Grade do enduro: especiais, CH (tempo ideal e penalidade), se há grid de largada, inscritos confirmados com largada, tempos e passagens vigentes, resultado calculado (com penalidade dos CH e "fora do tempo máximo") e estado — organizador e secretaria |
| `POST /api/events/:id/enduro/:eventCategoryId/:day/times` | Lote de tempos `{ registrationId, specialKey, timeMs \| null, reason? }`; especial de 1 s a 24 h, CH (`ch_…`) e largada digitada (`largada`, vale no lugar da do grid) com o horário em minutos inteiros (minuto do dia × 60 000, 00:00 a 23:59); grid opcional: CH sem largada fica gravado e só conta depois dela, motivo obrigatório ao corrigir, `409 RESULT_OFFICIAL` com o dia oficializado — organizador e secretaria |
| `GET /api/events/:id/enduro/:eventCategoryId/:day/grid` | Grid de largada do enduro no dia: posições com horário (ISO, no fuso do evento), fora do grid, desatualizado, se ainda pode gerar, se pode incluir no fim (`canAppend`) e o horário do próximo incluído (`nextStartAt`) — organizador e secretaria |
| `POST /api/events/:id/enduro/:eventCategoryId/:day/grid` | Gera (ou gera de novo) o grid `{ method: GRID_DRAW \| GRID_REGISTRATION_ORDER \| RACE_NUMBER, firstStart: 'HH:mm', intervalSeconds: 30–3600 (múltiplo de 30), ridersPerSlot: 1–10 }`; `409 ENDURO_GRID_EMPTY` sem confirmados, `409 ENDURO_GRID_LOCKED` com passagem de CH lançada no dia ou dia oficializado (tempo de especial não trava) — organizador e secretaria |
| `POST /api/events/:id/enduro/:eventCategoryId/:day/grid/append` | Inclui um piloto atrasado no fim do grid já gerado `{ registrationId }`: última posição, horário continuando a sequência (mesmo intervalo e pilotos por horário), auditado; vale com passagem de CH lançada. `409 ENDURO_GRID_NOT_GENERATED` sem grid, `409 ALREADY_IN_GRID`, `409 REGISTRATION_NOT_CONFIRMED` (não confirmada ou de outra categoria), `409 ENDURO_GRID_LOCKED` com o dia oficializado, `409 EVENT_LOCKED` com o evento encerrado ou cancelado — organizador e secretaria |
| `GET /api/events/:id/enduro/:eventCategoryId/:day/grid.pdf` | PDF do grid de largada para imprimir; `404 ENDURO_GRID_NOT_GENERATED` se ainda não foi gerado — organizador e secretaria |
| `GET /api/events/:id/registrations` | Lista de inscritos do evento (sem as reservas vencidas não pagas) — organizador e secretaria |
| `PATCH …/registrations/:registrationId/inspection` | Vistoria (aprovar, reprovar ou voltar a pendente) de inscrição paga, com quem e quando — organizador e secretaria |
| `GET`/`POST /api/events/:id/heats/:heatId/grid` | Grid de largada: ver (com "desatualizado" e quem ficou de fora) e gerar de novo antes da largada; cada geração vai para a auditoria — organizador e secretaria |
| `PATCH …/registrations/:registrationId/race-number` | Troca do nº de largada com motivo obrigatório; vai para a auditoria (antes, depois, quem, quando) — organizador e secretaria |
| `POST /api/payments/mercadopago/webhook` | Aviso do Mercado Pago (tópico `order`), sem login: confere a assinatura `x-signature`, grava o aviso uma vez e aplica o estado **consultado** no Mercado Pago (Pix pago confirma a inscrição; vencido libera a vaga) |
| `GET /api/timekeeping/heats` | Baterias que o cronometrista pode abrir (eventos publicados, de hoje em diante), com status e se o grid está pronto — cronometrista e organizador |
| `GET /api/timekeeping/heats/:heatId` | Pacote offline da bateria: pilotos (nº, nome, inscrição, categoria) na ordem do grid, ou pelo nº de largada sem grid (grid opcional), regras vigentes de cada categoria e `serverNow` — cronometrista e organizador |
| `POST /api/timekeeping/heats/:heatId/events` | Lote de até 200 lançamentos, idempotente pelo `id` gerado no aparelho. Responde aceitos, recusados (com código) e avisos; atualiza o status da bateria com auditoria. Limite por sessão — cronometrista e organizador |
| `GET /api/timekeeping/heats/:heatId/events?since=` | Lançamentos da bateria recebidos depois do cursor, para mesclar aparelhos — cronometrista e organizador |
| `GET`/`PUT /api/events/:id/sponsors` | Patrocinadores do evento (nome, URL `https` do logo, ordem; até 20). O `PUT` troca a lista inteira — leitura: organizador e secretaria; alteração: **somente organizador** |
| `PUT`/`DELETE /api/events/:id/logo` | Logo do evento enviada como arquivo (`{ contentType, dataBase64 }`; PNG, JPEG ou WebP, até 1 MB; SVG recusado; bytes conferidos no servidor, `400 INVALID_LOGO`). Guardada no Postgres; o `DELETE` responde 204 mesmo sem logo e ambos vão para a auditoria — **somente organizador** |
| `GET /api/events/:id/logo` | Bytes da logo para a prévia no painel, em qualquer status (`404 LOGO_NOT_FOUND` sem logo) — organizador e secretaria |
| `GET /api/public/events/:id/logo` | Logo do evento **publicado** (cache longo; a URL leva `?v=<logoVersion>`); rascunho, encerrado, cancelado ou sem logo: `404` — público |
| `POST /api/public/screens` | A TV pede um código: `{ token, code, expiresAt }` (4 números, 10 min; o token só aparece aqui e só o hash vai para o banco). 20/min por IP — público |
| `GET /api/public/screens/me` | O que a TV mostra, com o token no cabeçalho `x-screen-token`: `PENDING` (código) ou `PAIRED` (`name, eventId, categoryId`). Código vencido, token desconhecido ou TV desconectada: `404 SCREEN_NOT_FOUND` — público |
| `GET /api/screens` | TVs conectadas: nome, evento, categoria, `online` (perguntou nos últimos 45 s) e som; `musicTrackCount` = músicas prontas — organizador e secretaria |
| `POST /api/screens/pair` | Conecta a TV `{ code, name, eventId, categoryId\|null }`. Código errado/vencido, evento não publicado ou categoria fora do evento: `400` no campo. 10/min. Auditado — organizador e secretaria |
| `PATCH`/`DELETE /api/screens/:id` | Troca `{ name, eventId, categoryId }` (a TV vê em até 10 s) ou desconecta (a TV volta a mostrar um código). Auditados — organizador e secretaria |
| `PATCH /api/screens/:id/sound` | Música da TV `{ musicEnabled, musicVolume }` (0 a 100). Auditado — organizador e secretaria |
| `GET /api/music` · `PUT /api/music/order` | Músicas do telão e a ordem `{ trackIds }` (a lista inteira; se mudou, `409 MUSIC_LIST_CHANGED`) — organizador |
| `POST /api/music/tracks` · `POST /api/music/tracks/:id/confirm` | Reserva a vaga `{ fileName, sizeBytes }` e devolve o endereço de envio (2 h); depois do envio, confere o MP3 e põe na lista — organizador |
| `PATCH`/`DELETE /api/music/tracks/:id` | Renomeia `{ title }` ou remove. Auditados — organizador |
| `GET /api/public/live/current` | Evento publicado mais próximo de hoje (`{ eventId }`), para `/ao-vivo` sem evento — público |
| `GET /api/public/live/events/:eventId` | Evento ao vivo: datas, local, fuso, categorias, dias, baterias com status e horário, patrocinadores e a bateria no ar. Só `PUBLISHED`/`FINISHED`; senão `404` — público |
| `GET /api/public/live/heats/:heatId` | Classificação da bateria calculada pelo motor (também é o polling de reserva). Só nº, nome de exibição e equipe — público |
| `GET /api/public/live/events/:eventId/categories/:categoryId/day?dia=AAAA-MM-DD` | Geral do dia da categoria (pontos por bateria e total; provisório até todas terminarem) — público |
| `GET /api/public/live/events/:eventId/stream` | **SSE** do evento: `heat` (classificação), `on-air` (bateria no ar), `official` (categoria oficializada ou reaberta), `ping` a cada 20 s. Teto global de 2000 conexões (`503 LIVE_BUSY`) — público |
| `GET /api/public/live/events/:eventId/official/:categoryId/:day.pdf` | PDF da revisão **vigente** da categoria (id do catálogo) no dia; `404 OFFICIAL_NOT_FOUND` sem oficial ou depois de reabrir — público |
| `GET /api/events/:id/results` | Categorias por dia do evento, com estado (`PENDING`/`READY`/`OFFICIAL`), baterias e não identificadas — **somente organizador** |
| `GET /api/events/:id/results/:eventCategoryId/:day` | Revisão da categoria no dia: baterias, geral, pessoas, não identificadas, eventos que dá para desfazer, revisões e avisos (eventos atrasados, baterias mudadas) — **somente organizador** |
| `POST /api/events/:id/heats/:heatId/corrections/penalty` · `/dsq` · `/undo` | Penalidade em ms, desclassificação e desfazer um evento, com motivo (5 a 200 caracteres); `409 CATEGORY_DAY_OFFICIAL` se a categoria já é oficial — **somente organizador** |
| `POST /api/events/:id/heats/:heatId/unidentified/link` · `/discard` | Vincula todas as passagens não identificadas de um nº a uma inscrição da bateria (evento `LINK`) ou as descarta (`UNDO`), com motivo — **somente organizador** |
| `POST /api/events/:id/results/:eventCategoryId/:day/officialize` | Oficializa: grava a próxima revisão congelada. `409` se houver bateria em andamento, passagem não identificada ou se já for oficial — **somente organizador** |
| `POST /api/events/:id/official-results/:officialResultId/reopen` | Reabre a revisão vigente com motivo (10 a 500 caracteres) — **somente organizador** |
| `GET /api/events/:id/official-results/:officialResultId.pdf` · `.xlsx` | PDF e planilha de qualquer revisão, inclusive reaberta (com marca d'água no PDF) — **somente organizador** |
| `GET /api/payments/mercadopago/callback` | Retorno do Mercado Pago (navegação do navegador): confere o `state`, troca o código pelos tokens e volta para `/painel/financeiro?mercadopago=<resultado>` |

Autenticação por sessão em cookie `httpOnly` com senha **argon2id**, autorização por perfil no back-end e proteção
contra CSRF. Detalhes e motivos em [`docs/decisions/0002`](docs/decisions/0002-autenticacao-por-sessao-em-cookie.md).

Em desenvolvimento o `ng serve` encaminha `/api` para a API (`apps/web/proxy.conf.json`): front e API ficam na
mesma origem, como em produção. Os pacotes do workspace (`@mxpro/shared`, `@mxpro/rules-engine`) ficam fora do
pré-empacotamento do Vite (`prebundle.exclude` no `angular.json`): mudanças neles entram no `ng serve` sem
reiniciar.

Todo erro da API segue o formato `{ code, message, details? }`, com mensagens em português.

As rotas públicas do ao vivo têm rate limit de 300 requisições/min por IP, ajustável pela variável
`PUBLIC_RATE_LIMIT_PER_MIN` (inteiro ≥ 1, padrão 300; vale também para o PDF oficial). Aumente quando o público
acompanhar a prova pelo mesmo Wi‑Fi ou pela mesma operadora. O stream não tem limite por IP, só o teto global. Atrás de proxy reverso, ligue `TRUST_PROXY=true` para o rate limit ver o IP real; o proxy precisa
deixar o stream sem buffering e com timeout longo ([ADR 0007](docs/decisions/0007-resultados-ao-vivo-sse.md)).

As **músicas do telão** ficam no Supabase Storage: preencha `SUPABASE_URL` e `SUPABASE_SECRET_KEY` (e `MUSIC_BUCKET`, se o
bucket não se chamar `telao-musicas`). O bucket precisa ser **público**, com limite de 15 MB por arquivo e só
`audio/mpeg`. Sem as variáveis, o recurso fica desligado e o resto funciona.

> Na tela de cronometragem, em modo de desenvolvimento, a opção **"Simular queda de internet"** permite testar o
> fluxo offline sem desligar a rede. O service worker só existe no build de produção: para testar o app abrindo
> sem internet, siga o [roteiro de teste offline](#roteiro-de-teste-offline-manual).

## Estrutura do repositório

```
RD-Cronometragem/
├─ apps/
│  ├─ api/                      # Fastify: auth, eventos, inscrições, cronometragem, ao vivo (src/live: SSE), resultado oficial (src/results) e campeonato (src/championship)
│  └─ web/                      # Angular: painel, cronometragem, ao vivo, área do piloto
│     └─ src/
│        ├─ styles/tokens.css   # design tokens (claro, escuro e telão)
│        └─ app/
│           ├─ core/            # serviços singleton: marca, tema, sessão, conectividade, versão nova do app (PWA)
│           ├─ shared/          # componentes de UI, formatação de tempo/data, logo
│           └─ features/        # uma pasta por área, cada uma com rotas lazy
│              ├─ organizer/    #   painel do organizador
│              ├─ timekeeping/  #   cronometragem offline (IndexedDB/Dexie, sincronização, tela de pista)
│              ├─ live/         #   ao vivo: página pública para celular e telão (SSE + polling)
│              ├─ championship/ #   tabela do ranking, usada pelo painel e pela área do piloto
│              ├─ pilot/        #   área do piloto: resumo, campeonatos, histórico e inscrições
│              └─ design-system/#   catálogo de componentes
├─ packages/
│  ├─ db/                       # Prisma: schema, migrations, seed e cliente do banco
│  ├─ rules-engine/             # motor de regras: funções puras e determinísticas (sem banco/rede/relógio)
│  └─ shared/                   # schemas Zod e tipos usados pela API e pelo front
│                               # (próxima: timing-adapters, para leitores de transponder)
└─ docs/
   ├─ arquitetura.md            # escopo, princípios, arquitetura, convenções e roadmap
   ├─ design/                   # direção visual e prévia interativa
   └─ imagens/                  # capturas de tela
```

## Qualidade e testes

- **193 testes automatizados**: 142 no front, 38 de integração na API (com PostgreSQL de verdade) e 13 nos
  contratos compartilhados. Cobrem:
  - formatação de tempo (truncamento de milésimos, contagem regressiva, diferença para o líder);
  - fuso horário do evento;
  - derivações do log de cronometragem (voltas, desfazer, penalidade, DSQ, eventos fora de ordem);
  - contraste da cor de marca;
  - sessão, login, guards de rota por perfil e sessão expirada (inclusive abertura offline);
  - rotas, estados de carregamento e erro, e interações das telas;
  - API: login, sessão, perfis de acesso, CSRF, limite de tentativas e marca do contratante.
- **CI no GitHub Actions** a cada push e pull request: tipos, ESLint, migrations do zero + seed, testes
  (com um Postgres no pipeline) e build de produção. As actions são fixadas pelo SHA do commit.
- **ESLint** com `typescript-eslint` e `angular-eslint`, incluindo as regras de acessibilidade dos templates e
  a proibição de promessas esquecidas sem `await`.
- **Acessibilidade:** contraste AA medido em todos os pares de cor, foco sempre visível, navegação por teclado
  (abas com setas, "Pular para o conteúdo", Esc fecha menus), `aria-current`, `aria-live` para estados de conexão
  e textos para leitores de tela.
- **Definição de pronto:** tipos, lint e testes passando, build de produção sem avisos, componentes standalone + `OnPush`
  e rotas novas carregadas sob demanda.

```bash
pnpm typecheck
pnpm lint
pnpm test        # a API precisa do Postgres: pnpm db:up
pnpm build
```

### Roteiro de teste offline (manual)

Simula uma bateria inteira com a internet cortada, no **build de produção** (é onde o service worker existe).
Executado na fase 5 no Chrome: 16 lançamentos, recarga offline no meio, 16 linhas no banco e bateria `FINISHED`.

1. Banco com seed (`pnpm db:up && pnpm db:migrate && pnpm db:seed`) e a API no ar (`pnpm dev:api`).
2. Como organizador ou secretaria, gere o grid de uma bateria da Etapa 2 (`/painel/eventos/:id/baterias/:heatId/grid`).
3. `pnpm --filter web exec ng build` e sirva `apps/web/dist/web/browser` em `http://localhost:4200`, com fallback
   para `index.html` e `/api` encaminhado para `http://127.0.0.1:3000` (mesma origem, como em produção).
4. Entre como `cronometrista@mxpro.test` e abra `/cronometragem` **com internet**. Espere a bateria aparecer como
   "Pronta para offline". No DevTools (Application → Service Workers), confira que o service worker está ativo.
5. DevTools → Network → **Offline**. **Recarregue** a página: a lista abre (vinda do service worker) com a bateria
   baixada.
6. Abra a bateria e faça: **LARGADA**, 5 passagens, **Penalidade** + toque num piloto, **Desclassificar** + toque
   noutro, **Desfazer última**, **Piloto fora da lista** com um número que não está no grid.
7. **Recarregue no meio da prova** (ainda offline): a tela volta na mesma bateria, sem ir para o login, com os
   mesmos pendentes.
8. Mais 5 passagens e **BANDEIRADA**. O cabeçalho mostra `OFFLINE - 16 pendentes`.
9. Volte para **Online**. Em poucos segundos o cabeçalho mostra `ONLINE - tudo enviado`.
10. Confira no banco: uma linha por lançamento (sem duplicata) e a bateria encerrada.

    ```sql
    select type, count(*), count(distinct id) from timing_events where heat_id = '<heatId>' group by type;
    select status from heats where id = '<heatId>';   -- FINISHED
    ```

### Roteiro de teste do resultado ao vivo (manual)

Executado na fase 6a no Chrome com o build de produção: entre o envio do lote pela pista e a linha nova na página
pública, 0,4 s a 1,2 s (12 medições); a tabela mostrada ficou igual ao `GET /api/public/live/heats/:id` em todas as
conferências; sem rede e de volta, a página retomou sozinha em ~2 s; o telão mostrou "BANDEIRADA" em menos de 1 s.

1. API e web no ar: banco com seed, `pnpm dev:api` e o build de produção servido como no
   [roteiro offline](#roteiro-de-teste-offline-manual) (passo 3), ou `pnpm dev` em desenvolvimento.
2. Como `cronometrista@mxpro.test`, abra em `/cronometragem` uma bateria da Etapa 2 com grid gerado e toque
   **LARGADA**.
3. Num celular (ou janela estreita) abra `/ao-vivo/<eventId>` e escolha a aba da categoria. Noutra aba, abra
   `/ao-vivo/<eventId>/telao`. O id do evento está na URL do painel (`/painel/eventos/:id`).
4. Lance voltas na tela de pista (a volta mínima do seed é 0:45.000: passagem mais rápida não conta volta). A
   página e o telão atualizam em até ~2 s depois que o lote chega à API. A tabela deve bater com
   `GET /api/public/live/heats/<heatId>`.
5. No DevTools da aba pública, Network → **Offline**: aparece "Sem conexão. Classificação atualizada às HH:MM".
   Lance mais uma volta. Volte para **Online**: o aviso some e a volta nova aparece, sem recarregar. Atenção: o modo
   Offline do DevTools não corta um stream SSE já aberto (a volta pode aparecer mesmo "offline"). Para cortar de
   verdade, desligue o Wi‑Fi do celular ou pare o servidor que entrega a página.
6. **BANDEIRADA** na pista: o telão mostra "BANDEIRADA" e o geral do dia da categoria muda (pontos da bateria; sai
   o "Provisório" quando era a última do dia).

### Roteiro de teste do resultado oficial (manual)

Executado na fase 6b no Chrome com o build de produção e a API real: a página pública mostrou "Oficial · Revisão 1"
0,14 s depois da resposta do oficializar e "Revisão 2" em 0,07 s, e voltou a "Provisório", sem o link do PDF, 0,2 s
depois de reabrir. O PDF baixado trouxe as mesmas posições, tempos e pontos da tela. Um lote atrasado não mudou o
oficial, e o painel mostrou "1 evento chegou depois da oficialização".

1. API e web no ar como no [roteiro do ao vivo](#roteiro-de-teste-do-resultado-ao-vivo-manual) (passo 1).
2. Corra as baterias da MX2 da Etapa 2 até a **BANDEIRADA**. Numa delas, lance pelo **Piloto fora da lista** um
   número que não está no grid (ex.: 99).
3. Deixe aberta, num celular (ou janela estreita), a página `/ao-vivo/<eventId>` na aba MX2 e no dia das baterias:
   a geral do dia mostra "Provisório".
4. Como `organizador@mxpro.test`, abra **Resultados** (`/painel/resultados`), escolha o evento e clique em
   **Revisar** na MX2. O **Oficializar** fica bloqueado enquanto houver passagem não identificada.
5. No quadro "Passagens não identificadas", use **Vincular a…** no #99, escolha a inscrição certa e informe o motivo.
   As voltas entram no resultado do piloto, mesmo que ele não esteja no grid.
6. Num piloto, **+ Penalidade** de `10` s com motivo. O total e a diferença mudam na tela.
7. **Oficializar**: a confirmação mostra o pódio. Em poucos segundos, a página pública mostra
   "Oficial · Revisão 1" e o link **Baixar resultado oficial (PDF)**. Baixe o PDF e compare com a tela: posições,
   tempos, pontos e o motivo da penalidade. No histórico de revisões, baixe também o PDF e a planilha.
8. Envie um lote atrasado (um aparelho que estava offline sincroniza uma volta). O oficial público não muda, e a
   revisão no painel mostra "N eventos chegaram depois da oficialização", com o botão **Reabrir**.
9. **Reabrir** com motivo (mínimo de 10 caracteres): a página pública volta a "Provisório" e o link do PDF some.
   **Oficializar** de novo: aparece a "Revisão 2". A revisão 1 continua no histórico, e o PDF dela sai com a marca
   d'água "SUBSTITUÍDO PELA REVISÃO 2".

### Roteiro de teste do campeonato e da área do piloto (manual)

Executado na fase 7 no Chrome com o build de produção, a API real e um banco descartável: com a MX1 oficializada
em duas etapas, o ranking mostrou 97 × 91; com descarte de 1 etapa, 50 × 47, com a etapa descartada entre
parênteses; reabrir a Etapa 2 tirou os pontos dela na consulta seguinte ("–" na coluna e "Atualizado após a
Etapa 1"), e oficializar de novo os devolveu. O PDF e a planilha trouxeram os mesmos números da tela. O piloto viu
o mesmo ranking com a linha dele destacada e recebeu `404` ao pedir o de uma categoria que não disputa.

1. API e web no ar como no [roteiro do ao vivo](#roteiro-de-teste-do-resultado-ao-vivo-manual) (passo 1). Crie a
   Etapa 1 do campeonato do seed (`/painel/eventos/novo`, com campeonato e nº da etapa), com a MX1 e duas baterias,
   e publique. Os dois pilotos da MX1 do seed (`bruno.tavares@` e `marcos.veloso@`) precisam estar inscritos e
   pagos nela.
2. Corra as baterias da MX1 das Etapas 1 e 2 até a **BANDEIRADA** e **oficialize** a MX1 de cada etapa em
   **Resultados**.
3. Como organizador, abra **Campeonato** (`/painel/campeonato`) e a aba MX1: colunas Et. 1 e Et. 2 com os pontos de
   cada etapa (soma das baterias), total e "Atualizado após a Etapa 2". A Etapa 3, em rascunho, não aparece.
4. **Editar regras** → descarte `1` → Salvar: a etapa de menor pontuação de cada piloto aparece entre parênteses e
   o total muda. A mudança fica no `AuditLog` (`rules.change`, com antes e depois).
5. **Exportar PDF** (aba MX1) e **Planilha**: os arquivos se chamam `campeonato-copa-verao-de-motocross-2027-etapa-2`
   e trazem as mesmas posições, pontos, descartes e total da tela, com "Atualizado após a Etapa 2 — gerado em …".
6. Em **Resultados**, **Reabra** a MX1 da Etapa 2 com motivo e volte ao Campeonato: a coluna Et. 2 mostra "–", o
   cabeçalho diz "Atualizado após a Etapa 1" e não há descarte (sobra sempre uma etapa). **Oficialize** de novo: os
   pontos voltam.
7. Entre como `bruno.tavares@mxpro.test`: o login cai em `/piloto`. **Resumo** com etapas, vitórias e pódios de
   bateria, melhor dia e a posição na MX1; **Ver ranking** abre o mesmo ranking do painel, com "(você)" na linha
   dele. **Histórico** lista as duas etapas com as baterias e o link **PDF oficial**. A próxima etapa mostra
   "Inscrito" quando ele já está inscrito, ou **Inscrever-se** (leva a `/inscricao/<evento>`) numa etapa publicada
   com inscrições abertas em que ele ainda não está.
8. Ainda como piloto, `GET /api/me/championships/<id>/standings?categoryId=<MX2>` responde
   `404 NOT_IN_CHAMPIONSHIP`, e `GET /api/championships/<id>/standings` responde `403`.

## Roadmap

- [x] **Front-end, primeira fatia:** app Angular, design system, painel do organizador, painel do evento,
      cronometragem para tablet e telão ao vivo (dados fictícios)
- [x] **Fundação:** ~~PostgreSQL + Prisma, seeds~~ ✓ • ~~API Fastify~~ ✓ • ~~autenticação e perfis de acesso (RBAC)~~ ✓ • ~~marca via API~~ ✓ • ~~login no front~~ ✓ • ~~CI~~ ✓
- [x] **Eventos e categorias:** cadastro de campeonato, evento, categoria e bateria, e painel do evento com dados reais
- [x] **Motor de regras (Motocross):** ~~configuração versionada e modelo pronto~~ ✓ • ~~resultado da bateria (tempo + voltas,
      volta mínima, penalidades, DSQ)~~ ✓ • ~~pontos e desempate~~ ✓ • ~~configuração por categoria (API), congelada na largada~~ ✓ • ~~tela de regras~~ ✓.
      Regras decididas no [ADR 0003](docs/decisions/0003-regras-do-motocross.md)
- [x] **Inscrição + Pix (Mercado Pago):** ~~modelo de dados~~ ✓ • ~~conexão da conta (OAuth)~~ ✓ • ~~cobrança Pix e
      webhook~~ ✓ • ~~API de inscrição~~ ✓ • ~~formulário público e pagamento~~ ✓ • ~~lista de inscritos, check-in e vistoria~~ ✓ • ~~grid de largada~~ ✓.
      Regras decididas nos ADRs [0004](docs/decisions/0004-inscricoes-e-pix.md) e [0005](docs/decisions/0005-mercado-pago-oauth.md)
- [x] **Cronometragem offline real:** ~~eventos append-only no banco e API de envio/leitura~~ ✓ • ~~largada na pista~~ ✓ •
      ~~fila no IndexedDB e sincronização idempotente~~ ✓ • ~~relógio ancorado ao servidor~~ ✓ • ~~lista de baterias
      offline~~ ✓ • ~~mescla de aparelhos e duplicatas~~ ✓ • ~~app instalável (service worker)~~ ✓ • ~~auditoria~~ ✓.
      Regras decididas no [ADR 0006](docs/decisions/0006-cronometragem-offline.md)
- [x] **Resultados ao vivo (fase 6a concluída):** ~~classificação no servidor com o motor~~ ✓ • ~~geral do dia com a
      config de cada bateria~~ ✓ • ~~SSE com polling de reserva~~ ✓ • ~~página pública para celular~~ ✓ • ~~telão com
      dados reais~~ ✓ • ~~patrocinadores~~ ✓. Regras decididas no [ADR 0007](docs/decisions/0007-resultados-ao-vivo-sse.md)
- [x] **Resultado oficial (fase 6b concluída):** ~~vincular passagens "fora da lista"~~ ✓ • ~~correções do organizador
      com motivo~~ ✓ • ~~oficializar e reabrir por categoria no dia, com revisões~~ ✓ • ~~PDF público e planilha~~ ✓ •
      ~~selo "Oficial" no ao vivo~~ ✓. Regras decididas no [ADR 0008](docs/decisions/0008-resultado-oficial.md)
- [x] **Campeonato e área do piloto (fase 7 concluída):** ~~ranking calculado na hora a partir dos oficiais~~ ✓ •
      ~~descarte e desempate configuráveis, com auditoria~~ ✓ • ~~tela do campeonato com PDF e planilha~~ ✓ •
      ~~área do piloto com resumo, ranking, histórico e próxima etapa~~ ✓. Regras decididas no
      [ADR 0009](docs/decisions/0009-campeonato.md)
- [x] **Enduro com tempo digitado:** ~~config de especiais e cálculo no motor~~ ✓ • ~~inscrição manual~~ ✓ • ~~grade de tempos auditada~~ ✓ • ~~oficial, PDF e planilha~~ ✓ • ~~ranking do campeonato~~ ✓. Regras decididas no [ADR 0010](docs/decisions/0010-enduro-tempo-manual.md)
- [ ] **Demais modalidades:** CH do Enduro, Cross Country, Supercross, Regularidade e modalidade personalizada
- [ ] **Transponder, financeiro e acabamento:** integração com equipamento, LGPD, backups e testes E2E

## Convenções

- **Idioma:** interface, documentação e commits em **português do Brasil**. Nomes no código (variáveis, funções,
  tabelas) em **inglês**.
- **Commits:** padrão [Conventional Commits](https://www.conventionalcommits.org/pt-br/), por exemplo
  `feat(cronometragem): registra passagem offline na fila`.
- **Angular:** componentes standalone, `ChangeDetectionStrategy.OnPush`, Signals para estado, `inject()`, control
  flow moderno (`@if`/`@for`) e nada de lógica de negócio em componentes (vai para services e funções puras).
- **Cores:** somente por tokens. Escrever um hex dentro de um componente é considerado bug.

## Documentação

- [`docs/arquitetura.md`](docs/arquitetura.md): escopo, princípios, modelo de dados, offline e sincronização,
  tempo real, pagamentos, segurança/LGPD, convenções e roadmap.
- [`docs/design/direcao-visual.md`](docs/design/direcao-visual.md): paleta, tipografia, espaçamentos, estados e
  componentes, com os contrastes medidos.
- [`docs/design/previa-visual.html`](docs/design/previa-visual.html): prévia interativa da direção visual.
- [`docs/decisions/`](docs/decisions/): decisões de arquitetura (ADRs), da correção na pista (0001) ao resultado ao
  vivo por SSE (0007), ao resultado oficial (0008), ao campeonato com a área do piloto (0009) e ao enduro com tempo
  digitado (0010).

## Licença

Software proprietário, desenvolvido sob demanda. Todos os direitos reservados.
