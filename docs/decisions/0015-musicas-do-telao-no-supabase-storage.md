# ADR 0015 — Músicas do telão no Supabase Storage

- **Status:** aceita
- **Data:** 2026-12-15
- **Contexto:** desenho em `docs/superpowers/specs/2026-12-15-musica-telao-design.md`. O contratante quer música de
  fundo nas TVs do telão, sem nada novo na tela, e quer trocar as músicas pelo painel.

## Decisão

- **Arquivos no Supabase Storage**, em bucket público com nomes aleatórios; no Postgres ficam só título, tamanho e ordem
  (`music_tracks`). A ADR 0012 já previa armazenamento de objetos quando o volume crescesse.
- **Uma lista geral**: até 30 MP3 de 15 MB. Só o organizador altera. Ligar a música e o volume são de cada TV, e a
  secretaria também pode.
- **Envio em três passos:** a API reserva a vaga e cria um endereço temporário (2 h); o navegador envia direto para o
  armazenamento; a API confere tamanho e assinatura de MP3 antes de pôr na lista. O arquivo não passa pela API.
- **A chave secreta só existe na API**, atrás da interface `MusicStorage`. Sem `SUPABASE_URL` e `SUPABASE_SECRET_KEY` o
  recurso fica desligado e o resto funciona.
- **Na TV**, o tocador fica em `telao.js` (ES5, ADR 0014), fora da área redesenhada: trocar de categoria ou evento não corta
  a música. A lista e o volume vêm na pergunta que a TV já faz a cada 10 s.
- **Som bloqueado:** muitos navegadores só tocam depois de uma tecla. O pedido de "OK" aparece só na tela do código. No
  ranking nada aparece: a TV conta a situação no cabeçalho `x-screen-sound` e o painel mostra "Tocando", "Aguardando OK
  na TV" ou "Erro nas músicas"; "Aguardando a TV" = ela ainda não respondeu ou está com a página antiga aberta.
- **Falhas:** música com erro ou parada por 20 s é pulada; se todas falharem, nova tentativa em 30 s.

- **Cache de 1 ano em cada arquivo:** o nome é aleatório e o conteúdo nunca muda. Sem isso a TV baixaria a mesma música a
  cada repetição, gastando a cota de tráfego que o banco também usa.

## Alternativas descartadas

- **Postgres (como as logos):** centenas de MB no banco e em cada backup.
- **Cloudflare R2:** sem custo de tráfego, mas mais um serviço e mais credenciais.
- **MP3 fixos publicados com o site:** toda troca dependeria do desenvolvedor.
- **Rádio online:** propaganda, locutor e dependência total da internet.
- **YouTube e Spotify:** o primeiro não permite tocador escondido; o segundo, uso em evento público.

## Consequências

- Quem tiver o endereço de um arquivo consegue baixá-lo. São músicas, não dados pessoais.
- Várias TVs não tocam sincronizadas; o painel avisa.
- Alguns navegadores de TV pedem o OK de novo a cada recarga ou ignoram o volume.
- O telão do app (`/ao-vivo/<id>/telao`) e `/telao?evento=` não têm música.
- Arquivo que não puder ser apagado do armazenamento fica lá sem uso; a falha vai para o log.
- Direitos autorais (ECAD) são responsabilidade do organizador.
