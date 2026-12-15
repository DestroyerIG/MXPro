# Música de fundo no telão — plano de implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: superpowers:subagent-driven-development ou superpowers:executing-plans, tarefa a tarefa. Os passos usam caixas (`- [ ]`).

**Objetivo:** o organizador envia MP3 em Painel > Telões e as TVs com música ligada tocam a lista em sequência, sem mostrar nada no ranking.

**Arquitetura:** a API cria um endereço temporário e o navegador envia o arquivo direto ao Supabase Storage; a API confere e marca como pronta. A TV recebe volume e lista na pergunta que já faz a cada 10 s e devolve a situação do som num cabeçalho. O áudio fica isolado do ranking em `telao.js`.

**Tecnologias:** Fastify, Prisma/PostgreSQL, Zod, Angular 22, ES5 (telão), Vitest, Supabase Storage via `fetch` (sem dependência nova).

**Spec:** `docs/superpowers/specs/2026-12-15-musica-telao-design.md`

## Restrições globais

- Só MP3; até **15 MB** (`15 * 1024 * 1024`) por música; até **30** músicas.
- TV começa com música **desligada** e volume **60**; volume inteiro de 0 a 100.
- Biblioteca: só `ORGANIZER`. Ligar/desligar e volume: `ORGANIZER` e `SECRETARY`. Sempre conferido no backend.
- No ranking **nada** novo aparece. Falha de áudio nunca afeta o ranking.
- `telao.js`: só ES5 e APIs antigas; `pnpm lint` confere.
- Campos novos em `/public/screens/me` são opcionais: sem música, a resposta continua idêntica à atual.
- A chave do Supabase nunca sai da API, nem vai para log ou resposta.
- Textos e commits em pt-BR (Conventional Commits), sem linha de coautoria.
- Branch: `feat/telao-musica`, criada da `main`. Incluir spec e plano no primeiro commit.

## Pontos de atenção

Situações que a spec não detalha e que mais podem incomodar; cada uma tem teste na tarefa indicada.

1. Música ligada com a lista vazia: o painel avisa "Nenhuma música enviada" e a TV segue normal (tarefas 3 e 5).
2. Música removida enquanto toca: termina a atual e segue para uma que existe, sem recomeçar a lista (tarefa 4).
3. Lista com uma única música: recomeça ao terminar (tarefa 4).
4. Internet cai com a música tocando: falha na pergunta à API não pausa o som (tarefa 4).
5. Envio falha ou é recusado pelo Supabase com 401: mostra erro naquele arquivo, continua os outros e **não** desloga o organizador (tarefa 5).

## Arquivos

| Arquivo | Papel |
|---|---|
| `packages/shared/src/music.ts` (novo) | Limites, schemas e DTOs da biblioteca |
| `packages/shared/src/screens.ts` | Som de cada TV |
| `packages/db/prisma/schema.prisma` + migration `20261215120000_musica_telao` | Tabela e colunas |
| `apps/api/src/music/music-storage.ts` (novo) | Interface e implementação do Supabase |
| `apps/api/src/music/music.service.ts`, `apps/api/src/routes/music.ts` (novos) | Biblioteca |
| `apps/api/src/screens/screens.service.ts`, `routes/screens.ts` | Som por TV e estado para a TV |
| `apps/web/public/telao.js` | Tocador |
| `apps/web/src/app/features/organizer/screens/music-library/` (novo) | Bloco "Músicas do telão" |
| `apps/web/src/app/features/organizer/screens/screens-page.*`, `screens-api.ts` | Som de cada TV |
| `docs/decisions/0015-musicas-do-telao-no-supabase-storage.md`, `README.md`, `.env.example` | Documentação |

---

### Tarefa 1: Armazenamento e configuração

**Arquivos:** criar `apps/api/src/music/music-storage.ts`, `apps/api/test/music-storage.test.ts`; alterar `apps/api/src/config.ts`, `apps/api/src/app.ts`, `apps/api/test/config.test.ts`, `.env.example`.

**Produz:**
```ts
export interface MusicStorage {
  /** Endereço temporário (2 h) para um PUT do navegador. */
  createUploadUrl(path: string): Promise<string>;
  /** Tamanho total e primeiros bytes; null se o arquivo não existe. */
  inspect(path: string): Promise<{ sizeBytes: number; head: Uint8Array } | null>;
  remove(paths: string[]): Promise<void>;
  publicUrl(path: string): string;
}
export interface MusicStorageConfig { url: string; secretKey: string; bucket: string }
export function createSupabaseMusicStorage(config: MusicStorageConfig, fetchFn?: typeof fetch): MusicStorage;
export function isMp3(head: Uint8Array): boolean;
```
`AppConfig.musicStorage: MusicStorageConfig | null`; `AppDeps.musicStorage?: MusicStorage`; `app.musicStorage: MusicStorage | null` (decorado como `mercadoPago`, mas valendo o injetado mesmo sem config).

- [ ] **Testes que falham.** Config:
  - sem variáveis: `musicStorage` é `null`;
  - `SUPABASE_URL` + `SUPABASE_SECRET_KEY`: `{ url, secretKey, bucket: 'telao-musicas' }`; `MUSIC_BUCKET` troca o nome;
  - só uma das duas: lança erro citando a que falta.

  Armazenamento, com `fetchFn` falso:
  - `createUploadUrl('a.mp3')` faz `POST {url}/storage/v1/object/upload/sign/{bucket}/a.mp3` com `apikey` e `Authorization: Bearer`; a resposta `{ url: '/object/upload/sign/b/a.mp3?token=t' }` vira `{url}/storage/v1/object/upload/sign/b/a.mp3?token=t`;
  - `inspect` faz `GET {url}/storage/v1/object/{bucket}/a.mp3` com `Range: bytes=0-15`; `206` com `content-range: bytes 0-15/4000000` dá `sizeBytes: 4000000`; `200` usa `content-length` e lê só o primeiro bloco; `404` e `400` dão `null`;
  - `remove(['a.mp3'])` faz `DELETE {url}/storage/v1/object/{bucket}` com `{ prefixes: ['a.mp3'] }`; lista vazia não chama a rede;
  - erro `500` ou de rede: `AppError(502, 'MUSIC_STORAGE_UNAVAILABLE', 'O armazenamento de músicas não respondeu. Tente de novo.')`, sem a chave na mensagem;
  - `publicUrl` = `{url}/storage/v1/object/public/{bucket}/a.mp3`.

  `isMp3`: aceita `ID3` e `FF FB`; recusa `FF F1` (AAC), `RIFF`, `%PDF` e vazio. Regra: `ID3`, ou `b0 === 0xFF`, `(b1 & 0xE0) === 0xE0` e `((b1 >> 1) & 3) === 1`.
- [ ] Rodar `pnpm --filter @mxpro/api exec vitest run test/config.test.ts test/music-storage.test.ts`: FALHA.
- [ ] Implementar, com tempo limite de 10 s por chamada. Documentar as três variáveis no `.env.example`.
- [ ] Rodar de novo: PASSA. `pnpm typecheck`: sem erros.
- [ ] Commit: `feat(telao): armazenamento de músicas no Supabase Storage`.

### Tarefa 2: Biblioteca de músicas (banco e API)

**Arquivos:** criar `packages/shared/src/music.ts` (exportar no `index.ts`), migration, `music.service.ts`, `routes/music.ts`, `apps/api/test/music.test.ts`; alterar `schema.prisma`, `app.ts` (registrar rotas), `test/db-helpers.ts` (`"music_tracks"` no TRUNCATE).

**Consome:** `MusicStorage`, `isMp3`.

**Produz:**
```ts
export const MAX_MUSIC_TRACKS = 30;
export const MAX_MUSIC_BYTES = 15 * 1024 * 1024;
export interface MusicTrackDto { id: string; title: string; sizeBytes: number; url: string }
export interface MusicLibraryDto { configured: boolean; tracks: MusicTrackDto[] }
export interface CreateMusicTrackResponse { id: string; uploadUrl: string }
export const createMusicTrackSchema;  // { fileName: string 1..200 terminando em .mp3, sizeBytes: int 1..MAX_MUSIC_BYTES }
export const updateMusicTrackSchema;  // { title: string aparada, 1..80 }
export const musicOrderSchema;        // { trackIds: uuid[] até 30, sem repetidos }
// music.service.ts
export function readyTracks(db: PrismaClient, storage: MusicStorage | null): Promise<MusicTrackDto[]>; // [] se storage null
```
Modelo `MusicTrack` (`music_tracks`): `id` uuid(7), `title` varchar(80), `path` único, `sizeBytes`, `position`, `status` (enum `MusicTrackStatus`: `UPLOADING`, `READY`), `createdById` opcional (`SetNull`), `createdAt`.
`Screen` ganha, na mesma migration: `musicEnabled` (padrão `false`), `musicVolume` (padrão `60`, CHECK 0–100) e `soundStatus` varchar(10) opcional (CHECK `PLAYING`, `BLOCKED`, `ERROR`).

| Rota (ORGANIZER) | Resposta |
|---|---|
| `GET /api/music` | `MusicLibraryDto`, só prontas, por posição |
| `POST /api/music/tracks` | 201 `CreateMusicTrackResponse` |
| `POST /api/music/tracks/:id/confirm` | `MusicTrackDto` |
| `PATCH /api/music/tracks/:id` | `MusicTrackDto` |
| `PUT /api/music/order` | `MusicLibraryDto` |
| `DELETE /api/music/tracks/:id` | 204 |

- [ ] **Testes que falham**, com armazenamento falso em memória injetado por `integrationApp(db, {}, { musicStorage })`:
  - `SECRETARY` recebe 403 e visitante 401 em todas as rotas;
  - sem armazenamento: `GET` dá `{ configured: false, tracks: [] }`; `POST` dá 409 `MUSIC_NOT_CONFIGURED`;
  - enviar `Rock da Largada.mp3`: antes de confirmar não aparece; depois, título `Rock da Largada`, no fim da lista; o caminho é `<uuid>.mp3`, sem o nome original;
  - `.wav` e 15 MB + 1 byte: 400 no campo;
  - confirmar sem arquivo: 409 `MUSIC_NOT_UPLOADED`; conteúdo que não é MP3 ou maior que o limite: 400 `INVALID_MUSIC`, arquivo e linha apagados; confirmar duas vezes: mesma resposta, uma auditoria;
  - 31ª música: 409 `MUSIC_LIMIT`, mesmo com dois pedidos simultâneos disputando a última vaga;
  - envio pendente há mais de 2 h: apagado (linha e arquivo) no próximo `POST`; pendente recente conta no limite;
  - ordem: grava a nova; lista que não tem exatamente as músicas atuais dá 409 `MUSIC_LIST_CHANGED`;
  - remover: some da lista mesmo se o armazenamento falhar (a falha vai para o log);
  - auditoria: `music.create`, `music.update`, `music.order`, `music.remove`, sem endereço de envio.
- [ ] Rodar `pnpm --filter @mxpro/api exec vitest run test/music.test.ts`: FALHA.
- [ ] Migration, schemas, service e rotas. Criar a linha e conferir o limite na mesma transação, com `pg_advisory_xact_lock`. Nenhuma chamada ao armazenamento dentro de transação.
- [ ] Rodar de novo: PASSA. Conferir `pnpm db:migrate` e `pnpm db:seed`.
- [ ] Commit: `feat(telao): biblioteca de músicas na API`.

### Tarefa 3: Som de cada TV (API)

**Arquivos:** alterar `packages/shared/src/screens.ts`, `screens.service.ts`, `routes/screens.ts`, `apps/api/test/screens.test.ts`.

**Consome:** `readyTracks`.

**Produz:**
```ts
export const SCREEN_SOUND_HEADER = 'x-screen-sound';                 // valores: playing | blocked | error
export type ScreenSoundStatus = 'PLAYING' | 'BLOCKED' | 'ERROR';
export interface ScreenMusicDto { volume: number; tracks: { id: string; url: string }[] }
// ScreenStateDto PAIRED: music?: ScreenMusicDto   (ausente = sem música)
// ScreenDto: musicEnabled: boolean; musicVolume: number; soundStatus: ScreenSoundStatus | null
export const updateScreenSoundSchema; // { musicEnabled: boolean, musicVolume: int 0..100 }
```
`PATCH /api/screens/:id/sound` (organizador e secretaria) devolve `ScreenDto`. `GET /api/screens` passa a devolver `{ screens, musicTrackCount }`.

- [ ] **Testes que falham:**
  - TV recém-conectada: `musicEnabled: false`, `musicVolume: 60`, e a resposta atual de `/me` continua idêntica (`toEqual` já existente);
  - secretaria liga com volume 35: `/me` traz `music: { volume: 35, tracks: [...] }` na ordem, só prontas;
  - desligada, sem evento ou sem armazenamento: `music` ausente;
  - ligada com lista vazia: `music.tracks` é `[]` e `musicTrackCount` é 0;
  - volume 101, -1 ou 10.5: 400; TV inexistente ou aguardando código: 404; piloto e cronometrista: 403;
  - cabeçalho `blocked`: `soundStatus: 'BLOCKED'`; ausente ou desconhecido: `null`, sem erro;
  - auditoria `screen.sound` com antes e depois; repetir o mesmo valor não gera outra.
- [ ] Rodar `pnpm --filter @mxpro/api exec vitest run test/screens.test.ts`: FALHA.
- [ ] Implementar. `getScreenState` passa a ser `(db, storage, token, sound, now)`, onde `sound` é o valor cru do cabeçalho; a lista só é lida com música ligada e evento definido.
- [ ] Rodar toda a API, `pnpm --filter @mxpro/api test`: PASSA.
- [ ] Commit: `feat(telao): liga a música e o volume de cada TV`.

### Tarefa 4: Tocador na TV

**Arquivos:** alterar `apps/web/public/telao.js`, `apps/web/src/app/features/live/tv-page/tv-page.spec.ts`.

**Consome:** `music` em `/me`; cabeçalho `x-screen-sound`.

**Comportamento decidido:**
- Um `<audio>` sem `controls`, criado por script e anexado ao `body`, fora de `#tela`. Criação dentro de `try`; sem suporte, o módulo vira um conjunto de funções vazias.
- `setMusic(music)`: chamado em cada resposta conectada com evento; `null` em código, sem evento, 404 ou `music` ausente (pausa e guarda a posição). Falha de rede **não** chama `setMusic`.
- Tecla ou clique: com música desejada, chama `play()`; senão, toca um WAV mudo embutido (data URI) só para liberar. O texto muda quando o áudio dispara `playing`.
- Bloqueio: `play()` rejeitado com `NotAllowedError`; em navegador sem promessa, `audio.paused` 1 s depois. `AbortError` é ignorado.
- Verificação a cada 5 s: 20 s sem `currentTime` avançar, sem estar bloqueado, pula. Falhas seguidas iguais ao número de músicas: situação `error` e nova tentativa em 30 s. O avanço de `currentTime` zera a contagem.
- Faixa identificada por `id`: lista nova não reinicia a atual.
- Cabeçalho só vai com música desejada e lista não vazia.

- [ ] **Testes que falham**, com `play`/`pause` de `HTMLMediaElement.prototype` simulados e eventos disparados à mão:
  - tela do código mostra "Para ter música, aperte OK no controle."; depois da tecla e de `playing`, "Som liberado.";
  - conectada com duas músicas e volume 35: `src` da primeira, `volume` 0.35; `ended` vai para a segunda e depois volta à primeira;
  - uma única música: `ended` toca a mesma de novo;
  - troca de categoria e de evento: mesmo elemento, `play` não é chamado de novo;
  - `music` some: pausa; volta: mesmo `src`, sem mexer em `currentTime`;
  - pergunta com status 0 durante a música: não pausa;
  - música atual removida da lista: continua até `ended` e vai para a que ocupou o lugar dela (ou a primeira);
  - `NotAllowedError`: texto do ranking inalterado, próximo `/me` leva `blocked`; uma tecla chama `play` de novo e o seguinte leva `playing`;
  - `error` pula para a próxima; todas com erro: `error` no cabeçalho e nova tentativa após 30 s; 20 s parada: pula;
  - `play` que lança exceção e `createElement('audio')` que falha: ranking aparece igual;
  - `?evento=`: nenhum pedido de música e nenhum texto sobre som.
- [ ] Rodar `pnpm --filter web test`: FALHA só nos novos.
- [ ] Implementar como seção própria "música de fundo" no arquivo.
- [ ] Rodar `pnpm --filter web test` e `pnpm lint`: PASSA.
- [ ] Commit: `feat(telao): toca música de fundo na TV`.

### Tarefa 5: Painel

**Arquivos:** criar `music-library/music-library.{ts,html,spec.ts}` e `music-api.ts` em `features/organizer/screens/`; alterar `screens-page.{ts,html,spec.ts}` e `screens-api.ts`.

**Consome:** rotas e DTOs das tarefas 2 e 3.

**Produz:** `MusicApi` (`create`, `upload(url, file): Observable<number>` com 0 a 100, `confirm`, `rename`, `reorder`, `remove`), `ScreensApi.updateSound(id, body)` e `<app-music-library (changed)>`, que faz a página recarregar a lista de TVs.

**Comportamento decidido:**
- Biblioteca abaixo da lista de TVs, só para `ORGANIZER`. Envia **um arquivo por vez**, na ordem escolhida.
- O PUT vai com `Content-Type: audio/mpeg`, `SKIP_SESSION_EXPIRE` e `ngsw-bypass=true` na URL (o service worker atrapalha o progresso).
- Ouvir: `<audio controls preload="none">`. Ordem: botões subir/descer, como em Patrocinadores, gravando na hora. Título editável na linha. Remover usa `ui-confirm-dialog`.
- Coluna "Música" por TV: caixa ligada/desligada e controle de 0 a 100 que grava ao soltar (`change`). Erro devolve o valor anterior, como em `setAlternatesEnduro`. A atualização de 15 s não pode desfazer um ajuste ainda sendo gravado.

**Textos exatos:** "Músicas do telão"; "Tocando"; "Aguardando OK na TV"; "Erro nas músicas"; "Nenhuma música enviada"; "As TVs não tocam sincronizadas. Prefira ligar a música em uma só."; "Falta configurar o armazenamento de músicas no servidor."; "Tocar música em evento público pode exigir pagamento ao ECAD. A responsabilidade é do organizador."

- [ ] **Testes que falham:**
  - secretaria não vê a biblioteca nem chama `/api/music`, mas vê e altera o som das TVs;
  - sem armazenamento: aviso, sem botão de envio;
  - dois arquivos: criar, PUT e confirmar o primeiro, depois o segundo; PUT do primeiro com 401: mensagem com o nome do arquivo, sessão mantida, segundo enviado;
  - `.wav` e arquivo acima de 15 MB são recusados sem chamar a API; com 30 músicas o envio fica desativado;
  - subir, renomear e remover chamam a rota certa; `MUSIC_LIST_CHANGED` recarrega a lista;
  - situação do som só aparece com a música ligada e a TV conectada; `soundStatus` nulo não mostra selo;
  - música ligada e `musicTrackCount` 0: "Nenhuma música enviada"; duas TVs ligadas: aviso de sincronia, uma só: sem aviso;
  - erro ao gravar o volume: controle volta ao valor anterior e mostra a mensagem.
- [ ] Rodar `pnpm --filter web test`: FALHA só nos novos.
- [ ] Implementar com Signals e `OnPush`, comentando em 2 ou 3 linhas o uso de `reportProgress` e `HttpContext`.
- [ ] Rodar `pnpm --filter web test`, `pnpm lint`, `pnpm typecheck` e `pnpm build`: PASSA, sem avisos novos.
- [ ] Commit: `feat(telao): músicas e volume no painel`.

### Tarefa 6: Documentação e conferência final

**Arquivos:** criar a ADR 0015; alterar `README.md` (linhas de `/painel/teloes` e `/telao`, variáveis de ambiente).

- [ ] ADR 0015: contexto, decisão, alternativas (Postgres, Cloudflare R2, arquivos fixos, rádio), limites e consequências (bucket público, sem sincronia, desbloqueio pelo OK).
- [ ] Rodar `pnpm test`, `pnpm lint`, `pnpm typecheck` e `pnpm build`: tudo PASSA.
- [ ] Conferir no Chrome, com API e front locais e um armazenamento de teste: enviar 2 músicas, conectar `/telao`, apertar uma tecla, ouvir, trocar de categoria, pausar, religar, mudar o volume, recarregar e ver "Aguardando OK na TV". Se não houver bucket de teste, registrar que ficou pendente.
- [ ] Commit: `docs(telao): ADR das músicas do telão`.

## Depois do merge (fora do repositório, com o usuário)

1. Supabase: bucket público `telao-musicas`, limite de 15 MB, tipo `audio/mpeg`; conferir a cota de tráfego.
2. Render: `SUPABASE_URL` e `SUPABASE_SECRET_KEY`. Nunca colar a chave no chat.
3. Publicar a API, conferir que `GET /api/music` dá 401 (e não 404), depois publicar o front.
4. Testar na TV Philco por pelo menos 1 hora: som, recarga da página e volume.
