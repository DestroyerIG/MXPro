# Link de inscrição no painel — design

## Por quê

O contratante precisa divulgar o link público de inscrição de cada evento (WhatsApp, Instagram, cartaz).
A página pública existe (`/inscricao/:eventId`), mas nenhuma tela do painel mostra esse endereço.

## O que muda (só front, sem API nova)

1. **Painel do evento** (`event-dashboard`): cartão **"Link de inscrição"**.
   - Evento **publicado**: endereço completo (`<origem do site>/inscricao/<id>`) em campo somente leitura,
     com o selo de situação das inscrições que a lista já usa (`registrationBadge`: abertas, em breve,
     encerradas, sem data).
   - Botões: **Copiar** (área de transferência; aviso "Link copiado" por toast), **Abrir** (nova aba) e
     **Baixar QR Code** (PNG para cartaz/Instagram). Uma prévia pequena do QR aparece no cartão.
   - Se copiar falhar (navegador sem permissão), o aviso pede para selecionar e copiar à mão, e o texto
     do campo fica selecionado.
   - Evento em **rascunho**: no lugar do link, "Publique o evento para abrir as inscrições."
   - Evento **encerrado** ou **cancelado**: o cartão não aparece.
2. **Lista de eventos** (`events-list`): botão **"Copiar link"** em cada evento publicado, na tabela e nos
   cartões do celular, com o mesmo aviso de "Link copiado". Exceção: se copiar falhar na lista (que não tem campo para selecionar), o aviso é "Não foi possível copiar. Abra o evento e copie o link no painel."

## Decisões (minhas, sem pergunta ao usuário)

- O endereço usa `location.origin`: o site atende pelo domínio do Pages (e pelo domínio próprio, quando
  houver), então o link sai sempre do domínio em que o organizador está.
- O QR reaproveita a geração de `qrcode-generator` já usada no Pix. O desenho do QR (matriz → SVG/PNG)
  passa a um utilitário compartilhado em `shared/`, usado pelo Pix e pelo link; o PNG é desenhado em
  `<canvas>` com margem branca de 4 módulos, nome do arquivo `inscricao-<nome-do-evento-em-slug>.png`.
- O link não é dado pessoal: qualquer perfil que vê o painel vê o cartão.

## Fora do escopo

- Link curto/encurtador, página de divulgação com todos os eventos, compartilhamento direto no WhatsApp.
