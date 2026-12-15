/**
 * Telão para qualquer navegador de TV (ADR 0014). Carregado por telao.html, endereço público /telao.
 *
 * SÓ ES5 e só APIs antigas (XMLHttpRequest; nada de fetch, Promise ou Map): este arquivo vai para a TV como está, sem
 * compilação. O ESLint (`pnpm lint`) recusa sintaxe ou API mais nova aqui.
 *
 * Dois modos:
 *  - /telao: código de pareamento (ADR 0013). A TV mostra um código; o painel (Telões) escolhe evento e categoria.
 *  - /telao?evento=<id|atual>[&categoria=<id ou nome curto>][&bateria=<id>]: direto no evento, sem código. É para onde
 *    uma TV antiga é levada quando abre /ao-vivo/<id>/telao (ver index.html).
 *
 * A classificação vem pronta da API (motor de regras); aqui só se exibe.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'mxpro.telao';
  var SCREENS_URL = '/api/public/screens';
  var LIVE_URL = '/api/public/live';
  var PENDING_POLL_MS = 2000;
  var PAIRED_POLL_MS = 10000;
  var RETRY_MS = 5000;
  var HTTP_TIMEOUT_MS = 10000;
  /** Ciclo do telão; o que buscar em cada volta depende de o stream (SSE) estar vivo. */
  var TICK_MS = 3000;
  var EVENT_REFRESH_MS = 60000;
  var EVENT_POLL_MS = 6000;
  var ENDURO_REFRESH_MS = 30000;
  var SSE_RETRY_MS = 60000;
  /** O servidor manda um ping a cada 20 s: sem notícia por mais que isto, a conexão morreu. */
  var STALE_MS = 45000;
  var ROWS_PER_PAGE = 10;
  var PAGE_MS = 10000;
  var SINGLE_PAGE_MS = 15000;
  /** Letreiro dos patrocinadores: velocidade, altura do logo (a mesma do telao.html) e largura máxima em alturas. */
  var SPONSOR_REM_PER_S = 1;
  var LOGO_HEIGHT_REM = 1.35;
  var LOGO_MAX_RATIO = 4;
  var MOVED_UP_MS = 1500;
  var MUSIC_CHECK_MS = 5000;
  /** Música que não anda por este tempo (rede ruim, arquivo com defeito): passa para a próxima. */
  var MUSIC_STALL_MS = 20000;
  /** Nenhuma música tocou: espera isto antes de tentar de novo. */
  var MUSIC_RETRY_MS = 30000;
  /** Navegador antigo não avisa que bloqueou o som: confere depois deste tempo se a música começou. */
  var MUSIC_BLOCK_CHECK_MS = 1000;

  var tela = document.getElementById('tela');
  var botaoCheia = document.getElementById('cheia');
  var branding = { brandName: 'RD Cronometragem', brandNameAccent: 'RD', primaryColor: '#E8590C', logoUrl: null };
  var memoryToken = null;
  /** O telão aberto (evento + categoria), ou null enquanto mostra código/aviso. */
  var board = null;
  var lastHtml = '';
  /** Redesenha o aviso atual (código, sem internet…) quando a marca chega. */
  var repaintMessage = null;
  /** Código que está na tela, ou null: liberar o som troca o aviso debaixo dele. */
  var codeOnScreen = null;
  /** Patrocinadores que estão no letreiro ('' = sem letreiro). */
  var sponsorsKey = '';

  // ── utilidades ──────────────────────────────────────────────────────────────────────────────────────────────────

  function now() {
    return new Date().getTime();
  }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function find(list, test) {
    for (var i = 0; i < list.length; i++) if (test(list[i])) return list[i];
    return null;
  }

  function byId(list, id) {
    return find(list, function (item) { return item.id === id; });
  }

  function ok(status) {
    return status >= 200 && status < 300;
  }

  /** Chama `done(status, dados)`; status 0 = sem rede, tempo esgotado ou resposta que não é JSON. */
  function request(method, url, token, done) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    var timer;
    function finish(status, data) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done(status, data);
    }
    timer = setTimeout(function () {
      finish(0, null);
      xhr.abort();
    }, HTTP_TIMEOUT_MS);
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var status = xhr.status;
      var data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (e) {
        if (ok(status)) status = 0;
      }
      finish(status, data);
    };
    xhr.open(method, url, true);
    if (token) {
      xhr.setRequestHeader('x-screen-token', token);
      var sound = soundState();
      if (sound) xhr.setRequestHeader('x-screen-sound', sound);
    }
    xhr.send(null);
  }

  /** `localStorage` pode não existir ou estar bloqueado na TV: aí o token vale até fechar a página. */
  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || memoryToken;
    } catch (e) {
      return memoryToken;
    }
  }

  function setToken(token) {
    memoryToken = token;
    try {
      if (token === null) localStorage.removeItem(TOKEN_KEY);
      else localStorage.setItem(TOKEN_KEY, token);
    } catch (e) {
      // sem localStorage: fica só na memória
    }
  }

  function queryParam(name) {
    var match = new RegExp('[?&]' + name + '=([^&]*)').exec(location.search);
    return match ? decodeURIComponent(match[1].replace(/\+/g, ' ')) : null;
  }

  /** Mesmo nome curto de `slugify` (@mxpro/shared/slug): "Master 35+" → "master-35". */
  function slug(name) {
    var text = String(name);
    if (text.normalize) text = text.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function pad(value, size) {
    var text = String(value);
    while (text.length < size) text = '0' + text;
    return text;
  }

  /** Volta: 72431 → "1:12.431". */
  function lapTime(ms) {
    if (ms === null || ms === undefined) return '-';
    return Math.floor(ms / 60000) + ':' + pad(Math.floor((ms % 60000) / 1000), 2) + '.' + pad(ms % 1000, 3);
  }

  /** Enduro: igual à volta e, a partir de 1 hora, "1:05:12.431". */
  function longTime(ms) {
    if (ms === null || ms === undefined) return '-';
    if (ms < 3600000) return lapTime(ms);
    return Math.floor(ms / 3600000) + ':' + pad(lapTime(ms % 3600000), 9);
  }

  /** "+2.8" ou, a partir de 1 minuto, "+1:12.4" (décimo truncado, nunca arredondado). */
  function gapTime(ms) {
    if (ms >= 60000) return '+' + lapTime(ms).slice(0, -2);
    var tenths = Math.floor(ms / 100);
    return '+' + Math.floor(tenths / 10) + '.' + (tenths % 10);
  }

  function gapText(gap) {
    if (!gap || gap.type === 'LEADER') return '-';
    if (gap.type === 'LAPS') return '+' + gap.laps + (gap.laps === 1 ? ' volta' : ' voltas');
    return gapTime(gap.ms);
  }

  function penaltyText(ms) {
    if (!ms) return '-';
    var s = ms / 1000;
    return '+' + (ms % 1000 === 0 ? s : s.toFixed(1).replace('.', ',')) + ' s';
  }

  // ── marca do contratante ────────────────────────────────────────────────────────────────────────────────────────

  function brandHtml() {
    if (branding.logoUrl) return '<img src="' + esc(branding.logoUrl) + '" alt="' + esc(branding.brandName) + '">';
    var accent = branding.brandNameAccent || '';
    if (branding.brandName.indexOf(accent) !== 0) accent = '';
    return '<span style="color:' + branding.primaryColor + '">' + esc(accent) + '</span>' + esc(branding.brandName.slice(accent.length));
  }

  function loadBranding() {
    request('GET', '/api/settings/branding', null, function (status, data) {
      if (!ok(status)) {
        setTimeout(loadBranding, 30000);
        return;
      }
      if (!data || !/^#[0-9a-f]{6}$/i.test(data.primaryColor)) return;
      branding = data;
      if (repaintMessage) repaintMessage();
      else render();
    });
  }

  // ── telas sem telão: código, sem evento, sem internet ───────────────────────────────────────────────────────────

  /** Só mexe na página quando algo mudou (a TV não pisca nem trabalha à toa). */
  function setHtml(html) {
    if (html === lastHtml) return false;
    lastHtml = html;
    tela.innerHTML = html;
    return true;
  }

  function showMessage(inner) {
    codeOnScreen = null;
    repaintMessage = function () {
      tela.className = '';
      showSponsors([]);
      setHtml('<div class="center"><div><p class="brand">' + brandHtml() + '</p>' + inner + '</div></div>');
    };
    repaintMessage();
  }

  function showCode(code) {
    showMessage(
      '<p><b>Código desta TV</b></p><p class="code" id="codigo">' + esc(code) + '</p>' +
      '<p>No painel, abra <b>Telões</b> &rarr; <b>Conectar TV</b> e digite este código.</p>' +
      '<p class="small muted">O código vale 10 minutos. Depois aparece outro sozinho.</p>' +
      (audio ? '<p class="small muted">' + (soundUnlocked ? 'Som liberado.' : 'Para ter música, aperte OK no controle.') + '</p>' : ''));
    codeOnScreen = code;
  }

  // ── pareamento (ADR 0013) ───────────────────────────────────────────────────────────────────────────────────────

  /** Sem rede: com o telão na tela, uma falha não tira o telão. */
  function pairingFailed() {
    if (!board) showMessage('<p><b>Não foi possível conectar. Tentando de novo…</b></p>');
    setTimeout(pairingCycle, RETRY_MS);
  }

  /** Cada pergunta só sai depois da resposta da anterior: rede lenta não acumula pedidos. */
  function pairingCycle() {
    var token = getToken();
    if (!token) {
      request('POST', SCREENS_URL, null, function (status, data) {
        if (!ok(status)) {
          pairingFailed();
          return;
        }
        setToken(data.token);
        showCode(data.code);
        setTimeout(pairingCycle, PENDING_POLL_MS);
      });
      return;
    }
    request('GET', SCREENS_URL + '/me', token, function (status, data) {
      if (status === 404) {
        // Código vencido ou TV desconectada no painel: esquece o token e pede um código novo já.
        setToken(null);
        setMusic(null);
        closeBoard();
        pairingCycle();
        return;
      }
      if (!ok(status)) {
        pairingFailed();
        return;
      }
      if (data.status === 'PENDING') {
        setMusic(null);
        closeBoard();
        showCode(data.code);
        setTimeout(pairingCycle, PENDING_POLL_MS);
        return;
      }
      if (data.eventId) {
        openBoard(data.eventId, data.categoryId, null);
      } else {
        closeBoard();
        showMessage('<p><b>' + esc(data.name) + ' está conectada, mas sem evento.</b></p><p class="muted">Escolha o evento no painel, em Telões.</p>');
      }
      setMusic(data.eventId ? data.music : null);
      setTimeout(pairingCycle, PAIRED_POLL_MS);
    });
  }

  // ── música de fundo (ADR 0015) ──────────────────────────────────────────────────────────────────────────────────

  /*
   * Nada aparece no telão: quem conta como está o som é o painel (cabeçalho x-screen-sound). O tocador fica fora de
   * #tela, então trocar de categoria ou de evento não corta a música. Qualquer falha daqui morre aqui: o ranking
   * não depende deste trecho.
   */

  /** O tocador, ou null: TV sem suporte, ou telão aberto direto num evento. */
  var audio = null;
  /** O que o painel mandou tocar ({ volume, tracks }), ou null = desligada. */
  var music = null;
  /** Faixa carregada no tocador (id) e a posição dela na lista. */
  var trackId = null;
  var trackIndex = 0;
  /** Alguém já apertou uma tecla e o navegador deixou tocar. */
  var soundUnlocked = false;
  /** O navegador recusou tocar: espera uma tecla. */
  var soundBlocked = false;
  /** Nenhuma música tocou: aguardando a nova tentativa. */
  var musicBroken = false;
  /** Falhas seguidas, sem nenhuma música andar no meio. */
  var musicFailures = 0;
  /** Cada play ou pausa: a resposta de um play antigo não vale mais. */
  var playAttempt = 0;
  var lastTime = 0;
  var progressAt = 0;

  /**
   * Protege tudo o que mexe no tocador: TV com áudio pela metade pode dar erro em qualquer ponto, e um erro solto
   * pararia as perguntas ao painel. Deu erro: desiste do som, e o painel mostra "Erro nas músicas".
   */
  function guarded(fn) {
    return function (arg) {
      var broken;
      try {
        fn(arg);
      } catch (e) {
        broken = audio;
        audio = null;
        try {
          if (broken) broken.pause();
        } catch (e2) {
          // nem pausar funciona: não há mais o que fazer
        }
      }
    };
  }

  /** Como está o som, para o painel; null = sem música. */
  function soundState() {
    if (!music || !music.tracks.length) return null;
    if (!audio || musicBroken) return 'error';
    return soundBlocked ? 'blocked' : 'playing';
  }

  /** Um décimo de segundo de silêncio (WAV): tocar isto no toque do controle libera o som para depois. */
  function silence() {
    var samples = '';
    while (samples.length < 4 * 267) samples += 'gICA';
    return 'data:audio/wav;base64,UklGRkYDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSIDAACA' + samples;
  }

  function trackPosition(id) {
    for (var i = 0; i < music.tracks.length; i++) {
      if (music.tracks[i].id === id) return i;
    }
    return -1;
  }

  function startAudio() {
    var mine = ++playAttempt;
    var result;
    progressAt = now();
    try {
      result = audio.play();
    } catch (e) {
      if (music) trackFailed();
      return;
    }
    if (result && result.then) {
      // Os outros motivos não são bloqueio: AbortError é troca de música, e arquivo ruim chega pelo evento `error`.
      result.then(null, function (e) {
        if (mine === playAttempt && e && e.name === 'NotAllowedError') block();
      });
    } else {
      setTimeout(function () {
        if (mine === playAttempt && music && audio && audio.paused) block();
      }, MUSIC_BLOCK_CHECK_MS);
    }
  }

  function block() {
    soundUnlocked = false;
    soundBlocked = true;
  }

  function playTrack(index) {
    trackIndex = index < music.tracks.length ? index : 0;
    trackId = music.tracks[trackIndex].id;
    lastTime = 0;
    audio.src = music.tracks[trackIndex].url;
    startAudio();
  }

  function nextTrack() {
    if (!music || !music.tracks.length) {
      trackId = null;
      return;
    }
    var at = trackPosition(trackId);
    // Removida enquanto tocava: quem ocupou o lugar dela é a próxima.
    playTrack(at < 0 ? trackIndex : at + 1);
  }

  function trackFailed() {
    musicFailures++;
    if (musicFailures < music.tracks.length) {
      nextTrack();
      return;
    }
    musicBroken = true;
    setTimeout(guarded(function () {
      musicBroken = false;
      musicFailures = 0;
      if (music && audio) nextTrack();
    }), MUSIC_RETRY_MS);
  }

  /** O que o painel mandou nesta pergunta. Falha de rede não chama isto: a música segue. */
  var setMusic = guarded(function (data) {
    var wasOn = !!music;
    var at;
    music = data || null;
    if (!audio) return;
    if (!music) {
      if (wasOn && trackId !== null) {
        playAttempt++;
        audio.pause();
      }
      return;
    }
    if (!music.tracks.length) return; // removeram todas: a atual termina e para
    audio.volume = music.volume / 100;
    at = trackId === null ? -1 : trackPosition(trackId);
    if (at >= 0) trackIndex = at;
    if (musicBroken) return;
    if (trackId === null) playTrack(0);
    else if (!wasOn) {
      // Continua de onde parou; se a faixa saiu da lista ou deu erro, começa a que está no lugar dela.
      if (at < 0 || audio.error) playTrack(trackIndex);
      else startAudio();
    }
  });

  /** Tecla ou clique: só assim muitos navegadores deixam tocar som. */
  function unlockSound() {
    if (!audio) return;
    if (music && music.tracks.length) {
      if (soundBlocked) startAudio();
    } else if (!soundUnlocked) {
      trackId = null;
      audio.src = silence();
      startAudio();
    }
  }

  function checkProgress() {
    if (!audio) return;
    if (!music || trackId === null || soundBlocked || musicBroken) {
      progressAt = now();
      return;
    }
    if (audio.currentTime !== lastTime) {
      lastTime = audio.currentTime;
      progressAt = now();
      musicFailures = 0;
    } else if (now() - progressAt >= MUSIC_STALL_MS) {
      trackFailed();
    }
  }

  function setUpMusic() {
    try {
      audio = document.createElement('audio');
      audio.preload = 'auto';
      document.body.appendChild(audio);
      if (!audio.play) audio = null;
    } catch (e) {
      audio = null;
    }
    if (!audio) return;
    audio.addEventListener('playing', guarded(function () {
      soundBlocked = false;
      if (soundUnlocked) return;
      soundUnlocked = true;
      if (codeOnScreen) showCode(codeOnScreen);
    }), false);
    audio.addEventListener('ended', guarded(function () {
      if (!audio || trackId === null) return; // desistiu do som, ou era o silêncio
      musicFailures = 0;
      nextTrack();
    }), false);
    audio.addEventListener('error', guarded(function () {
      if (audio && music && trackId !== null && !musicBroken) trackFailed();
    }), false);
    document.addEventListener('keydown', guarded(unlockSound), false);
    document.addEventListener('click', guarded(unlockSound), false);
    setInterval(guarded(checkProgress), MUSIC_CHECK_MS);
  }

  // ── telão: dados ────────────────────────────────────────────────────────────────────────────────────────────────

  function closeBoard() {
    if (!board) return;
    clearInterval(board.timer);
    clearTimeout(board.rotation);
    clearTimeout(board.movedTimer);
    if (board.source) board.source.close();
    board = null;
  }

  function openBoard(eventId, category, heat) {
    var key = eventId + '|' + (category || '') + '|' + (heat || '');
    if (board && board.key === key) return;
    closeBoard();
    board = {
      key: key, eventId: eventId, categoryParam: category, pinnedHeat: heat,
      event: null, onAir: null, onAirFromStream: false,
      heats: {}, days: {}, moves: {}, busy: {},
      source: null, sourceAt: 0, streamAt: 0, contactAt: now(), eventAt: 0, daysAt: 0,
      current: null, page: 0, rotation: null, movedTimer: null, timer: null
    };
    board.timer = setInterval(tick, TICK_MS);
    tick();
  }

  /** GET que não se repete enquanto o anterior não volta, e cuja resposta é descartada se a TV já trocou de telão. */
  function load(url, use) {
    var mine = board;
    if (mine.busy[url]) return;
    mine.busy[url] = true;
    request('GET', url, null, function (status, data) {
      mine.busy[url] = false;
      if (board !== mine || !ok(status)) return;
      mine.contactAt = now();
      use(data);
      render();
    });
  }

  function eventUrl() {
    return LIVE_URL + '/events/' + encodeURIComponent(board.eventId);
  }

  /** O stream está entregando mensagens (a queda zera `streamAt`; a próxima mensagem o revive). */
  function streamAlive() {
    return board.streamAt > 0 && now() - board.streamAt < STALE_MS;
  }

  function loadEvent() {
    board.eventAt = now();
    load(eventUrl(), function (data) {
      var first = board.event === null;
      board.event = data;
      // O stream é mais novo que o GET (que pode vir de um cache de 2 s).
      if (!(board.onAirFromStream && streamAlive())) board.onAir = data.onAirHeatId;
      if (first) setTimeout(tick, 0); // já busca a bateria, sem esperar o próximo ciclo
    });
  }

  function storeHeat(data) {
    var known = board.heats[data.heat.id];
    if (!known || data.version > known.version) board.heats[data.heat.id] = data;
  }

  function loadHeat(id) {
    load(LIVE_URL + '/heats/' + encodeURIComponent(id), storeHeat);
  }

  /** Geral do dia do Enduro; sem `dia`, o servidor escolhe hoje (ou o último dia da prova). */
  function loadDay(categoryId) {
    load(eventUrl() + '/categories/' + encodeURIComponent(categoryId) + '/day', function (data) {
      board.days[categoryId] = data;
    });
  }

  /** Stream do servidor (SSE): mudança na hora. Nem toda TV tem; sem ele, o `tick` pergunta de tempos em tempos. */
  function openStream() {
    if (typeof window.EventSource === 'undefined') return;
    if (board.source) board.source.close();
    var mine = board;
    var source = new window.EventSource(eventUrl() + '/stream');
    mine.source = source;
    mine.sourceAt = now();
    mine.streamAt = 0;
    mine.onAirFromStream = false;
    source.onerror = function () {
      if (mine.source === source) mine.streamAt = 0;
    };
    function on(name, use) {
      source.addEventListener(name, function (e) {
        if (board !== mine || mine.source !== source) return;
        mine.streamAt = mine.contactAt = now();
        if (use) use(JSON.parse(e.data));
        render();
      }, false);
    }
    function dayChanged(data) {
      if (mine.days[data.categoryId]) loadDay(data.categoryId);
    }
    on('ping', null);
    on('heat', storeHeat);
    on('on-air', function (data) {
      mine.onAir = data.heatId;
      mine.onAirFromStream = true;
      setTimeout(tick, 0);
    });
    on('day', dayChanged);
    on('official', function (data) {
      dayChanged(data);
      loadEvent();
    });
  }

  function refreshHeat(alive) {
    var id = heatId();
    if (!id) return;
    var heat = board.heats[id];
    var summary = byId(board.event.heats, id);
    if (!summary && !alive) return loadHeat(id);
    var outdated = summary && heat && (summary.version > heat.version || summary.status !== heat.heat.status);
    if (!heat || outdated || (!alive && heat.heat.status === 'IN_PROGRESS')) loadHeat(id);
  }

  function refreshEnduro() {
    if (!board.event.days.length) return;
    var due = now() - board.daysAt >= ENDURO_REFRESH_MS;
    if (due) board.daysAt = now();
    var list = slides();
    for (var i = 0; i < list.length; i++) {
      if (list[i].enduro && (due || !board.days[list[i].enduro])) loadDay(list[i].enduro);
    }
  }

  function tick() {
    if (!board) return;
    var t = now();
    var alive = streamAlive();
    if (!alive && (board.sourceAt === 0 || t - board.sourceAt >= SSE_RETRY_MS)) openStream();
    if (!board.event || t - board.eventAt >= (alive ? EVENT_REFRESH_MS : EVENT_POLL_MS)) loadEvent();
    if (board.event) {
      refreshHeat(alive);
      refreshEnduro();
    }
    render();
  }

  // ── telão: o que mostrar (mesmas regras do live-board.ts) ───────────────────────────────────────────────────────

  /** Categoria fixada, pelo id ou nome curto. Desconhecida é ignorada: telão normal em vez de tela vazia. */
  function pinnedCategory() {
    var value = board.categoryParam;
    if (!value) return null;
    return byId(board.event.categories, value) ||
      find(board.event.categories, function (c) { return slug(c.name) === slug(value); });
  }

  function onAirRunning() {
    if (!board.onAir) return false;
    var known = board.heats[board.onAir];
    var summary = byId(board.event.heats, board.onAir);
    return (known ? known.heat.status : summary ? summary.status : null) === 'IN_PROGRESS';
  }

  /**
   * A bateria fixada; senão a no ar. Com categoria fixada: a no ar se tem a categoria, senão a que está em prova com
   * ela, senão a última encerrada dela (o resultado fica na TV até a próxima largada).
   */
  function heatId() {
    if (board.pinnedHeat && byId(board.event.heats, board.pinnedHeat)) return board.pinnedHeat;
    var category = pinnedCategory();
    if (!category) return board.onAir;
    if (category.modality === 'ENDURO') return null;
    var running = null;
    var last = null;
    for (var i = 0; i < board.event.heats.length; i++) {
      var h = board.event.heats[i];
      if (h.categoryIds.indexOf(category.id) < 0) continue;
      if (h.id === board.onAir) return h.id;
      if (h.status === 'IN_PROGRESS' && !running) running = h;
      if (h.status === 'FINISHED' && (!last || (h.startedAt || h.scheduledAt || 0) > (last.startedAt || last.scheduledAt || 0))) last = h;
    }
    return running ? running.id : last ? last.id : null;
  }

  /** Telas do rodízio: cada categoria da bateria e/ou cada categoria de Enduro. `key` identifica a mesma tabela. */
  function slides() {
    var pinned = pinnedCategory();
    if (pinned && pinned.modality === 'ENDURO') return [{ key: 'e|' + pinned.id, enduro: pinned.id }];
    var id = heatId();
    var categories = id && board.heats[id] ? board.heats[id].categories : [];
    var fromHeat = [];
    var enduro = [];
    var i;
    for (i = 0; i < categories.length; i++) {
      if (!pinned || categories[i].categoryId === pinned.id) {
        fromHeat.push({ key: 'h|' + id + '|' + categories[i].categoryId, heat: id, category: categories[i] });
      }
    }
    if (!fromHeat.length) fromHeat.push({ key: 'h|' + id, heat: id, category: null });
    if (pinned) return fromHeat;
    for (i = 0; i < board.event.categories.length; i++) {
      var c = board.event.categories[i];
      if (c.modality === 'ENDURO') enduro.push({ key: 'e|' + c.id, enduro: c.id });
    }
    if (!enduro.length || (id && id === board.pinnedHeat) || onAirRunning()) return fromHeat;
    if (!board.onAir) return enduro;
    return board.event.boardAlternatesEnduro ? fromHeat.concat(enduro) : fromHeat;
  }

  function pageCount(slide) {
    var rows = [];
    if (slide.enduro) rows = board.days[slide.enduro] ? board.days[slide.enduro].rows : [];
    else if (slide.category) rows = slide.category.rows;
    return Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
  }

  function indexOfCurrent(list) {
    for (var i = 0; i < list.length; i++) if (list[i].key === board.current) return i;
    return -1;
  }

  function schedule(slide) {
    clearTimeout(board.rotation);
    board.rotation = setTimeout(rotate, pageCount(slide) > 1 ? PAGE_MS : SINGLE_PAGE_MS);
  }

  /** Próxima página da tabela; depois da última, a próxima tela. */
  function rotate() {
    var list = slides();
    var index = indexOfCurrent(list);
    if (index >= 0 && board.page + 1 < pageCount(list[index])) {
      board.page++;
    } else {
      index = (index + 1) % list.length;
      board.page = 0;
      board.current = list[index].key;
    }
    schedule(list[index]);
    render();
  }

  /** Quem ganhou posição desde a classificação anterior da MESMA tabela ganha destaque por um instante. */
  function movedUp(slide) {
    var seen = board.moves[slide.key];
    var version = board.heats[slide.heat].version;
    if (!seen || seen.version !== version) {
      var next = { version: version, since: now(), positions: {}, up: {} };
      var any = false;
      for (var i = 0; i < slide.category.rows.length; i++) {
        var row = slide.category.rows[i];
        var before = seen ? seen.positions[row.raceNumber] : null;
        next.positions[row.raceNumber] = row.position;
        if (before && row.position && row.position < before) next.up[row.raceNumber] = any = true;
      }
      board.moves[slide.key] = seen = next;
      if (any) {
        clearTimeout(board.movedTimer);
        board.movedTimer = setTimeout(render, MOVED_UP_MS + 50);
      }
    }
    return now() - seen.since < MOVED_UP_MS ? seen.up : {};
  }

  // ── telão: desenho ──────────────────────────────────────────────────────────────────────────────────────────────

  function notice(text) {
    return '<div class="center"><div><p class="muted"><b>' + esc(text) + '</b></p></div></div>';
  }

  function th(label, width) {
    return '<th' + (width ? ' style="width:' + width + '%"' : '') + '>' + esc(label) + '</th>';
  }

  function td(value, className, style) {
    return '<td' + (className ? ' class="' + className + '"' : '') + (style ? ' style="' + style + '"' : '') + '>' + esc(value) + '</td>';
  }

  function positionCell(text, position) {
    return td(text, 'b', position !== null && position <= 3 ? 'color:' + branding.primaryColor : '');
  }

  function pageOf(rows) {
    return rows.slice(board.page * ROWS_PER_PAGE, (board.page + 1) * ROWS_PER_PAGE);
  }

  function heatTable(slide) {
    if (!slide.heat) {
      var pinned = pinnedCategory();
      return notice('Aguarde a próxima bateria' + (pinned ? ' da ' + pinned.name : ''));
    }
    if (!board.heats[slide.heat]) return notice('Carregando…');
    if (slide.category && slide.category.unavailable) return notice('Classificação indisponível nesta categoria.');
    if (!slide.category || !slide.category.rows.length) return notice('Aguardando a largada…');
    var codes = { NOT_CLASSIFIED: 'NC', DNS: 'DNS', DSQ: 'DSQ' };
    var up = movedUp(slide);
    var rows = pageOf(slide.category.rows);
    var html = '<table><thead><tr>' + th('POS', 8) + th('Nº', 9) + th('PILOTO') + th('VOLTAS', 11) + th('MELHOR', 17) + th('DIF.', 15) + '</tr></thead><tbody>';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      html += '<tr class="' + (up[r.raceNumber] ? 'subiu' : r.position === 1 ? 'lider' : '') + '">' +
        positionCell(codes[r.status] || (r.position === null ? '-' : r.position), r.position) +
        td(r.raceNumber, 'b') + td(r.displayName, 'b') + td(r.laps) + td(lapTime(r.bestLapMs), 'tempo') + td(gapText(r.gap)) + '</tr>';
    }
    return html + '</tbody></table>';
  }

  function enduroTable(slide) {
    var day = board.days[slide.enduro];
    var i;
    var j;
    if (!day) return notice(board.event.days.length ? 'Carregando…' : 'Aguardando os tempos');
    var hasTime = false;
    var hasPenalty = false;
    for (i = 0; i < day.rows.length; i++) {
      var e = day.rows[i].enduro;
      if (!e) continue;
      if (e.chPenaltyMs > 0) hasPenalty = true;
      for (j = 0; j < e.specials.length; j++) if (e.specials[j] !== null) hasTime = true;
    }
    if (!hasTime) return notice('Aguardando os tempos');
    var specials = day.specials || [];
    // O piloto fica com o espaço que sobra; com muitas especiais, as colunas delas encolhem.
    var width = Math.min(12, Math.floor(40 / Math.max(1, specials.length)));
    var html = '<table><thead><tr>' + th('POS', 7) + th('Nº', 7) + th('PILOTO');
    for (i = 0; i < specials.length; i++) html += th(specials[i], width);
    html += (hasPenalty ? th('PENAL. CH', 10) : '') + th('TOTAL', 14) + th('DIF.', 11) + '</tr></thead><tbody>';
    var rows = pageOf(day.rows);
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      var cells = r.enduro || { specials: [], chPenaltyMs: 0, totalMs: null, gapMs: null, status: 'INCOMPLETE' };
      var finished = cells.status === 'FINISHED';
      var pos = cells.status === 'INCOMPLETE' ? 'NC' : cells.status === 'OUT_OF_TIME' ? 'FT' : r.position === null ? '-' : r.position;
      html += '<tr class="' + (finished && r.position === 1 ? 'lider' : '') + '">' +
        positionCell(pos, finished ? r.position : null) + td(r.raceNumber, 'b') + td(r.displayName, 'b');
      for (j = 0; j < specials.length; j++) html += td(longTime(cells.specials[j]), 'menor');
      html += (hasPenalty ? td(penaltyText(cells.chPenaltyMs), 'menor') : '') +
        td(finished ? longTime(cells.totalMs) : '-', 'b tempo') + td(finished && cells.gapMs ? gapTime(cells.gapMs) : '-') + '</tr>';
    }
    return html + '</tbody></table><p class="legenda muted">NC = não completou • FT = fora do tempo máximo</p>';
  }

  function heading(slide) {
    if (slide.enduro) {
      var day = board.days[slide.enduro];
      return { title: byId(board.event.categories, slide.enduro).name + ' - Enduro', status: day ? (day.official ? 'OFICIAL' : 'PROVISÓRIO') : '' };
    }
    if (!slide.heat) return { title: '', status: '' };
    var heat = board.heats[slide.heat];
    var summary = byId(board.event.heats, slide.heat);
    var name = heat ? heat.heat.name : summary ? summary.name : '';
    var c = slide.category;
    var status = '';
    if (heat && heat.heat.finished) status = 'BANDEIRADA';
    else if (c) status = 'Volta ' + c.leaderLaps + (c.totalLaps === null ? '' : '/' + c.totalLaps);
    return { title: c ? c.categoryName + ' - ' + name : name, status: status };
  }

  // ── patrocinadores: letreiro ────────────────────────────────────────────────────────────────────────────────────
  // Fica fora do `#tela`, que é redesenhado a cada volta: dentro dele, a rolagem recomeçaria toda hora.

  /** Mostra, troca ou tira (lista vazia) a faixa. Com a mesma lista, não mexe em nada. */
  function showSponsors(list) {
    var key = list.length ? JSON.stringify(list) : '';
    if (key === sponsorsKey) return;
    sponsorsKey = key;
    var old = document.getElementById('patrocinio');
    if (old) old.parentNode.removeChild(old);
    if (!key) return;
    var html = '';
    for (var i = 0; i < list.length; i++) html += '<span><img src="' + esc(list[i].logoUrl) + '" alt="' + esc(list[i].name) + '"></span>';
    var box = document.createElement('div');
    box.id = 'patrocinio';
    box.innerHTML = '<div id="letreiro"><div>' + html + '</div></div>';
    document.body.appendChild(box);
    var images = box.getElementsByTagName('img');
    for (var j = 0; j < images.length; j++) watchLogo(images[j]);
  }

  function watchLogo(img) {
    img.onload = function () {
      var ratio = img.naturalWidth / img.naturalHeight;
      // Logo muito largo: menor na altura, sem deformar.
      if (ratio > LOGO_MAX_RATIO) img.style.height = LOGO_HEIGHT_REM * LOGO_MAX_RATIO / ratio + 'rem';
      img.className = 'pronto';
      layoutSponsors();
    };
    // Logo que não carrega nesta TV (ex.: formato que o navegador não conhece): no lugar, o nome.
    img.onerror = function () {
      img.parentNode.innerHTML = '<b>' + esc(img.alt) + '</b>';
      layoutSponsors();
    };
  }

  /** Repete os logos até cada metade cobrir a faixa, e acerta a duração para a velocidade ser sempre a mesma. */
  function layoutSponsors() {
    var track = document.getElementById('letreiro');
    if (!track) return;
    var group = track.firstChild;
    while (track.lastChild !== group) track.removeChild(track.lastChild);
    var width = group.offsetWidth;
    var copies = width ? Math.ceil(track.parentNode.offsetWidth / width) : 1;
    for (var i = 1; i < copies * 2; i++) track.appendChild(group.cloneNode(true));
    var rem = parseFloat(document.documentElement.style.fontSize);
    var seconds = Math.max(1, copies * width / rem / SPONSOR_REM_PER_S) + 's';
    track.style.webkitAnimationDuration = seconds;
    track.style.animationDuration = seconds;
  }

  function render() {
    if (!board) return;
    if (!board.event) {
      // Evento que não chega: sem rede ou fora do ar. O ciclo continua tentando.
      showMessage('<p class="muted">' + (now() - board.contactAt > HTTP_TIMEOUT_MS ? 'Não foi possível carregar o evento. Tentando de novo…' : 'Carregando…') + '</p>');
      return;
    }
    repaintMessage = null;
    var list = slides();
    var index = indexOfCurrent(list);
    if (index < 0) {
      index = 0;
      board.current = list[0].key;
      board.page = 0;
      schedule(list[0]);
    }
    var slide = list[index];
    var pages = pageCount(slide);
    if (board.page >= pages) board.page = 0;
    var head = heading(slide);
    tela.className = board.event.sponsors.length ? 'com-patrocinio' : 'sem-patrocinio';
    showSponsors(board.event.sponsors);
    setHtml(
      '<div id="topo" style="background:' + branding.primaryColor + '"><div id="situacao">' + esc(head.status) + '</div>' +
      '<div id="titulo">AO VIVO' + (head.title ? ' • ' + esc(head.title) : '') + '</div></div>' +
      (now() - board.contactAt > STALE_MS ? '<div id="aviso">Sem conexão. A classificação pode estar desatualizada; reconectando…</div>' : '') +
      '<div id="meio">' + (slide.enduro ? enduroTable(slide) : heatTable(slide)) + '</div>' +
      '<div id="rodape">' + (pages > 1 ? '<div id="paginas" class="muted">' + (board.page + 1) + '/' + pages + '</div>' : '') +
      '<span class="brand">' + brandHtml() + '</span></div>');
  }

  // ── tela cheia e tamanho ────────────────────────────────────────────────────────────────────────────────────────

  /** 1rem = 10% da altura: tudo escala com a TV, sem depender de `vh`. Em tela estreita, limita pela largura. */
  function resize() {
    var root = document.documentElement;
    var height = window.innerHeight || root.clientHeight;
    var width = window.innerWidth || root.clientWidth;
    root.style.fontSize = Math.max(16, Math.min(height, width * 0.75) / 10) + 'px';
    layoutSponsors();
  }

  function setUpFullscreen() {
    var root = document.documentElement;
    var enter = root.requestFullscreen || root.webkitRequestFullscreen || root.webkitRequestFullScreen || root.mozRequestFullScreen || root.msRequestFullscreen;
    var idle;
    if (!enter) return;
    function hide() {
      botaoCheia.className = 'hide';
    }
    /** Aparece ao mexer no controle/mouse e some em 3 s. Com foco: o OK do controle já aciona. */
    function show() {
      if (document.fullscreenElement || document.webkitFullscreenElement || document.webkitIsFullScreen || document.mozFullScreenElement || document.msFullscreenElement) return;
      if (botaoCheia.className) {
        botaoCheia.className = '';
        botaoCheia.focus();
      }
      clearTimeout(idle);
      idle = setTimeout(hide, 3000);
    }
    document.addEventListener('mousemove', show, false);
    document.addEventListener('keydown', show, false);
    botaoCheia.onclick = function () {
      enter.call(root);
      hide();
    };
  }

  // ── início ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** `evento=atual`: o evento publicado mais próximo de hoje (antigo /ao-vivo/telao). */
  function openCurrentEvent() {
    request('GET', LIVE_URL + '/current', null, function (status, data) {
      if (ok(status) && data.eventId) {
        openBoard(data.eventId, queryParam('categoria'), queryParam('bateria'));
        return;
      }
      showMessage('<p><b>' + (ok(status) ? 'Nenhuma prova ao vivo agora' : 'Não foi possível conectar. Tentando de novo…') + '</b></p>');
      setTimeout(openCurrentEvent, ok(status) ? 30000 : RETRY_MS);
    });
  }

  resize();
  window.addEventListener('resize', resize, false);
  setUpFullscreen();
  showMessage('<p class="muted" id="inicio">Carregando…</p>');
  loadBranding();
  var eventParam = queryParam('evento');
  if (eventParam === 'atual') openCurrentEvent();
  else if (eventParam) openBoard(eventParam, queryParam('categoria'), queryParam('bateria'));
  else {
    setUpMusic();
    pairingCycle();
  }
})();
