# Música de fundo no telão — design

## Por quê

O contratante quer música tocando enquanto a TV mostra a classificação, **sem nada novo aparecendo no telão**, e quer
trocar as músicas pelo painel, sem depender do desenvolvedor.

**Seria um fracasso se:** o ranking travasse, piscasse ou atrasasse por causa do som, ou a música parasse no meio da
prova sem ninguém no painel saber o motivo.

## Abordagens consideradas

| Opção | Resultado |
|---|---|
| **A. Enviar MP3 pelo painel** | **Escolhida pelo usuário.** O organizador troca tudo sozinho; exige armazenamento de arquivos. |
| B. MP3 fixos publicados com o site | Mais simples, mas toda troca depende do desenvolvedor. |
| C. Link de rádio online | Sem arquivos, mas com propaganda/locutor e depende da internet o tempo todo. |

YouTube (não permite tocador escondido) e Spotify (não permite uso em evento público) foram descartados.

**Onde guardar (decisão técnica):** Supabase Storage. No Postgres (ADR 0012) as músicas ocupariam centenas de MB do
banco e dos backups; a própria ADR 0012 prevê armazenamento de objetos quando o volume crescer. Vira a **ADR 0015**.

## O que muda

### 1. Painel > Telões: bloco "Músicas do telão"
- **Uma lista geral**, usada em todos os eventos e TVs. Só o organizador vê e altera.
- Enviar (um ou vários arquivos, com progresso), ouvir, mudar a ordem, remover (com confirmação).
- O título vem do nome do arquivo e pode ser editado.
- Só **MP3**, até **15 MB** cada, até **30 músicas** (no máximo 450 MB).
- Sem armazenamento configurado, o bloco avisa que falta configurar; o resto da tela funciona igual.

### 2. Painel > Telões: som de cada TV
- Cada TV ganha **Música: ligada/desligada** e **volume** (0 a 100%). Organizador e secretaria podem mexer, como já
  fazem com o resto da TV. Começa **desligada** e com 60%.
- Desligar pausa; ligar de novo continua de onde parou. A TV obedece em até 10 s (intervalo em que já pergunta).
- Situação do som na lista: **Tocando**, **Aguardando OK na TV** (navegador bloqueou) ou **Erro nas músicas**.
- Com mais de uma TV ligada, aviso: "As TVs não tocam sincronizadas. Prefira ligar a música em uma só."

### 3. Na TV (`telao.html` + `telao.js`, ES5)
- Um elemento de áudio fora da `#tela`: trocar de categoria, página ou evento não interrompe a música.
- Toca na ordem da lista e recomeça no fim. Lista alterada no painel vale sem recarregar a TV.
- **Liberar o som:** na tela do código aparece "Para ter música, aperte OK no controle." Qualquer tecla ou clique
  libera e o texto vira "Som liberado."
- **No ranking nada aparece.** Se o navegador bloquear (ex.: TV recarregada), qualquer tecla libera, e quem avisa é
  o painel.
- Música que dá erro ou fica 20 s sem avançar: pula. Se todas falharem, tenta de novo após 30 s.
- Código de áudio isolado: falha ou falta de suporte nunca afeta o ranking.
- Só toca com evento na tela, em TV conectada por código. `/telao?evento=` e o telão do app ficam sem música.

### 4. API e banco
- Tabela `music_tracks`: título, caminho do arquivo, tamanho, posição, situação (enviando/pronta), quem enviou, quando.
- `screens` ganha `music_enabled`, `music_volume` e a última situação do som informada pela TV.
- **Envio:** a API cria um endereço temporário, o navegador envia direto ao Supabase e a API confirma tamanho e
  assinatura de MP3 antes de marcar como pronta. O arquivo não passa pelo servidor da API, que é pequeno. Envio
  abandonado é apagado no próximo envio.
- **Leitura:** bucket público, nomes aleatórios. São músicas, não dados pessoais.
- `GET /public/screens/me` passa a trazer volume e músicas quando a música está ligada, e recebe da TV a situação do
  som. Campos novos são opcionais: TV com a página antiga aberta continua funcionando.
- A chave do Supabase fica só na API, atrás de uma interface de armazenamento; os testes usam uma versão simulada.
- Auditoria: envio, edição, ordem e remoção de músicas; liga/desliga e volume por TV.

## Testes
- API: permissões, limites, arquivo que não é MP3, ordem, remoção, TV com música ligada e desligada.
- TV (`tv-page.spec.ts`): sequência, pausa e retomada, bloqueio e liberação, erro pulando, ranking intacto quando o
  áudio falha. O ESLint continua exigindo ES5.
- Manual, antes de entregar: **na TV Philco do contratante**, com som, recarregando a página e por pelo menos 1 hora.

## Para publicar
- Criar o bucket no Supabase (limite de 15 MB, só MP3) e cadastrar endereço e chave nas variáveis do Render.
- Migration aplicada no build, como hoje. Publicar a API antes do front.
- Plano gratuito: 1 GB de arquivos. Tráfego: 5 GB comuns + 5 GB em cache por mês, segundo a tabela de preços;
  **conferir no painel do Supabase**. Uma TV tocando MP3 de 128 kbps usa perto de 60 MB por hora, no pior caso.

## Riscos e limites
- Alguns navegadores de TV pedem o OK de novo a cada recarga, ou ignoram o volume (aí vale o controle da TV).
- Sem internet a música pode parar até a conexão voltar.
- Direitos autorais (ECAD) são responsabilidade do organizador; o bloco de músicas mostra esse lembrete.

## Fora do escopo
- Lista por evento ou por TV, ordem aleatória, sincronizar TVs, baixar o volume sozinho para o locutor, efeitos
  sonoros, outros formatos de áudio.
