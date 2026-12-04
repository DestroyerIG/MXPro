# Configurações › Marca

Mudança só no front (`apps/web`). A API já tem `GET/PUT /api/settings/branding` (PUT só ORGANIZER, objeto completo, validado por `updateBrandingSchema` em `packages/shared/src/branding.ts`). Banco e API não mudam.

## Por quê

Não existe tela para o organizador trocar a identidade visual (nome, cor, logo, exibição do nome no público). Hoje só dá por chamada manual à API.

## O que muda

### Menu e rota
- Novo item **Configurações** no fim do menu lateral do organizador, rota `/painel/configuracoes` (lazy, `loadComponent`).
- Só ORGANIZER vê o item e acessa a rota (SECRETARY e outros perfis não veem o item; o guard da rota bloqueia). A autorização real continua no backend.

### Formulário
- **Nome da marca** (obrigatório, até 40).
- **Destaque do nome** (opcional, até 20; precisa ser o começo do nome). Ajuda: "Parte do nome pintada na cor da marca quando não há logo".
- **Cor principal**: `<input type="color">` sincronizado com um campo de texto `#RRGGBB`.
- **Logo** (rádios):
  - Nenhum — mostra o nome (`logoUrl = null`);
  - Logo MXPro branco (`/brand/logo-horizontal-branca.png`);
  - Logo MXPro colorido (`/brand/logo-horizontal-colorida.png`);
  - Outro endereço: campo `https://…`.
  - Os dois logos do site são enviados como URL absoluta (`location.origin + caminho`), pois o schema exige https. Ao carregar, se `logoUrl` termina num desses caminhos do próprio site, marca o rádio correspondente; senão "Outro endereço".
- **Nome nas páginas públicas**: Nome completo (`FULL_NAME`) / Iniciais (`INITIALS`).
- Carrega os valores atuais de `GET /api/settings/branding` ao abrir.

### Validação e envio
- Validar com `updateBrandingSchema` (de `@mxpro/shared`) antes de enviar; erros aparecem embaixo do campo correspondente (mesmas mensagens do schema). Sem segunda regra.
- Erros 400 da API (`{ code, message, details? }`) também aparecem (campo se possível, senão mensagem geral).
- Botão **Salvar** desabilitado durante o envio; sucesso mostra "Marca salva." e chama `BrandingService.apply()` com a resposta (e atualiza o cache, p.ex. via `refresh()` ou expondo um método) para o painel mudar na hora.

### Prévia
- Bloco de prévia ao lado/abaixo: faixa de cabeçalho com o logo (ou o nome com o destaque na cor) e um botão de exemplo na cor escolhida, usando `deriveBrandPalette` para os tons. A prévia não aplica a marca no app até salvar.
- Se a cor digitada for inválida, a prévia mantém a última válida.

### Acessibilidade
- Labels ligados aos campos, erros com `aria-describedby`, rádios em `fieldset`/`legend`, foco visível. Textos pt-BR.

## Fora do escopo
- Upload de arquivo de logo (não há armazenamento de arquivos).
- Domínio próprio.
- Outras configurações além da marca.
