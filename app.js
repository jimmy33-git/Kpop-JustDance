'use strict';
/* ===== 純函式（Node 測試共用） ===== */
var RATES = [0.5, 0.75, 1.0];
var ID_RE = /^[A-Za-z0-9_-]{11}$/;

function parseYouTubeId(input) {
  if (!input) return null;
  var s = String(input).trim();
  if (ID_RE.test(s)) return s;
  try {
    var u = new URL(s);
    var host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      var p = u.pathname.split('/').filter(Boolean)[0];
      return ID_RE.test(p || '') ? p : null;
    }
    if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      var v = u.searchParams.get('v');
      if (v && ID_RE.test(v)) return v;
      var parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].indexOf(parts[0]) >= 0) {
        return ID_RE.test(parts[1]) ? parts[1] : null;
      }
    }
    return null;
  } catch (e) {
    var m = s.match(/(?:shorts\/|live\/|embed\/|youtu\.be\/|[?&]v=)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }
}

function fmtTime(sec) {
  if (sec == null || isNaN(sec) || sec < 0) return '--:--';
  var m = Math.floor(sec / 60);
  var s = Math.floor(sec % 60);
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

function nextRate(current) {
  var i = RATES.indexOf(current);
  return RATES[(i + 1) % RATES.length];
}

function isNewSong(song, nowMs) {
  if (!song || !song.addedDate) return false;
  var added = new Date(song.addedDate + 'T00:00:00').getTime();
  if (isNaN(added)) return false;
  var diff = (nowMs || Date.now()) - added;
  return diff >= 0 && diff <= 7 * 24 * 60 * 60 * 1000;
}

function loopRange(song, ab, duration) {
  if (ab && ab.on && ab.a != null && ab.b != null && ab.b > ab.a) return [ab.a, ab.b];
  var start = (song && song.chorusStart) || 0;
  var end = (song && song.chorusEnd) || 0;
  if (end <= start) end = duration && duration > start ? duration : start + 30;
  return [start, end];
}

function makePairCode(randomFn) {
  var alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var rnd = randomFn || Math.random;
  var code = '';
  for (var i = 0; i < 8; i++) code += alphabet[Math.floor(rnd() * alphabet.length)];
  return code;
}

function difficultyDots(d) {
  var n = Math.max(1, Math.min(3, d || 1));
  return '●'.repeat(n) + '○'.repeat(3 - n);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseYouTubeId, fmtTime, nextRate, isNewSong, loopRange, makePairCode, difficultyDots, RATES };
}

/* ===== 以下為瀏覽器端 ===== */
if (typeof document !== 'undefined') {
  var $ = function (id) { return document.getElementById(id); };

  var store = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem('kj_' + key);
        if (raw == null) return fallback;
        var val = JSON.parse(raw);
        if (Array.isArray(fallback)) return Array.isArray(val) ? val : fallback;
        if (fallback && typeof fallback === 'object') {
          return (val && typeof val === 'object' && !Array.isArray(val)) ? val : fallback;
        }
        return val == null ? fallback : val;
      } catch (e) { return fallback; }
    },
    set: function (key, val) {
      try { localStorage.setItem('kj_' + key, JSON.stringify(val)); } catch (e) { /* 配額滿時靜默 */ }
    }
  };

  var S = {
    songs: [], custom: store.get('custom', []),
    favs: new Set(store.get('favs', [])),
    settings: store.get('settings', {}),
    stats: store.get('stats', { day: '', seconds: 0, loops: 0 }),
    lastSongId: store.get('lastSongId', null),
    filter: 'all', mode: 'practice',
    current: null, player: null, playerReady: false, playing: false,
    rate: 0.75, mirror: true, loopOn: true, beatsOn: true,
    ab: { a: null, b: null, on: false },
    loops: 0, countdownBusy: false, duration: 0,
    role: 'solo', pairCode: null, mqtt: null, mqttBrokerIdx: 0, mqttBackoff: 2000,
    remoteState: null, unlocked: false, audioCtx: null,
    loopTimer: null, stateTimer: null, controlsTimer: null, idleTimer: null,
    cdTimers: [], cdPoll: null, mqttReconnectTimer: null, mqttConnecting: false,
    wakeLock: null, pendingAutoplay: false
  };

  var BROKERS = ['wss://mqtt.eclipseprojects.io:443/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
  var MQTT_CDNS = ['https://cdn.jsdelivr.net/npm/mqtt@5/dist/mqtt.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/mqtt/5.10.1/mqtt.min.js', 'https://unpkg.com/mqtt@5/dist/mqtt.min.js'];
  var CMD_WHITELIST = ['play', 'playpause', 'rate', 'mirror', 'loop', 'countdown', 'seek', 'next', 'lobby', 'loadCustom', 'mode', 'syncRequest', 'unmute'];

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.classList.add('hidden'); }, 2800);
  }

  function saveSettings() {
    if (!S.current) return;
    S.settings[S.current.id] = {
      mode: S.mode, rate: S.rate, mirror: S.mirror, loop: S.loopOn,
      status: (S.settings[S.current.id] || {}).status || '未學',
      seconds: (S.settings[S.current.id] || {}).seconds || 0,
      loops: (S.settings[S.current.id] || {}).loops || 0
    };
    store.set('settings', S.settings);
  }

  function songStatus(song) {
    return (S.settings[song.id] || {}).status || '未學';
  }

  function allSongs() {
    return S.custom.concat(S.songs);
  }

  function findSong(id) {
    return allSongs().filter(function (s) { return s.id === id; })[0] || null;
  }

  /* ===== 大廳 ===== */
  function renderLobby() {
    var grid = $('song-grid');
    grid.innerHTML = '';
    var list = allSongs().filter(function (s) {
      if (S.filter === 'new') return isNewSong(s);
      if (S.filter === 'fav') return S.favs.has(s.id);
      if (S.filter === 'practice') return songStatus(s) === '練習中';
      return true;
    });
    $('lobby-empty').classList.toggle('hidden', list.length > 0);
    list.forEach(function (song) { grid.appendChild(songCard(song, false)); });
    renderStats();
    var last = S.lastSongId && findSong(S.lastSongId);
    $('btn-continue').classList.toggle('hidden', !last);
    if (last) $('btn-continue').textContent = '▶ 繼續練舞：' + last.title;
  }

  function songCard(song, isRemote) {
    var card = document.createElement('div');
    card.className = 'song-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.dataset.songId = song.id;
    var status = songStatus(song);
    var chips = '';
    if (isNewSong(song)) chips += '<span class="chip new">NEW</span>';
    if (song.custom) chips += '<span class="chip custom">自訂</span>';
    chips += '<span class="chip">難度 ' + difficultyDots(song.difficulty) + '</span>';
    chips += '<span class="chip' + (status === '學會' ? ' learned' : '') + '">' + status + '</span>';
    card.innerHTML =
      '<img alt="" loading="lazy" src="https://i.ytimg.com/vi/' + song.youtubeId + '/hqdefault.jpg">' +
      '<div class="card-body"><div class="title"></div><div class="artist"></div>' +
      '<div class="meta">' + chips + '</div></div>';
    card.querySelector('.title').textContent = song.title;
    card.querySelector('.artist').textContent = song.artist || '';
    if (!isRemote) {
      var fav = document.createElement('button');
      fav.className = 'fav-btn';
      fav.type = 'button';
      fav.textContent = S.favs.has(song.id) ? '❤️' : '🤍';
      fav.setAttribute('aria-label', '收藏');
      fav.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (S.favs.has(song.id)) S.favs.delete(song.id); else S.favs.add(song.id);
        store.set('favs', Array.from(S.favs));
        renderLobby();
      });
      card.appendChild(fav);
      if (song.custom) {
        var del = document.createElement('button');
        del.className = 'del-btn';
        del.type = 'button';
        del.textContent = '刪除';
        del.addEventListener('click', function (ev) {
          ev.stopPropagation();
          S.custom = S.custom.filter(function (s) { return s.id !== song.id; });
          store.set('custom', S.custom);
          toast('已刪除自訂歌：' + song.title);
          renderLobby();
        });
        card.appendChild(del);
      }
    }
    function open() {
      if (isRemote) sendCmd({ type: 'play', songId: song.id, youtubeId: song.youtubeId, title: song.title, artist: song.artist, aspect: song.aspect, chorusStart: song.chorusStart, chorusEnd: song.chorusEnd, difficulty: song.difficulty });
      else openSong(song, true);
    }
    card.addEventListener('click', open);
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
    return card;
  }

  function renderStats() {
    var today = new Date().toISOString().slice(0, 10);
    if (S.stats.day !== today) { S.stats = { day: today, seconds: 0, loops: S.stats.loops || 0 }; }
    $('stat-today').textContent = Math.round((S.stats.seconds || 0) / 60) + ' 分鐘';
    $('stat-loops').textContent = (S.stats.loops || 0) + ' 圈';
    var learned = allSongs().filter(function (s) { return songStatus(s) === '學會'; }).length;
    $('stat-learned').textContent = learned + ' 首';
  }

  function showView(name) {
    ['lobby', 'player', 'tv', 'remote'].forEach(function (v) {
      $('view-' + v).classList.toggle('hidden', v !== name);
    });
    window.scrollTo(0, 0);
    resetIdle();
  }

  /* ===== 播放器 ===== */
  function loadYouTubeApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    return new Promise(function (resolve) {
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) prev(); resolve(); };
      var tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    });
  }

  function ensurePlayer() {
    if (S.player) return Promise.resolve();
    setTimeout(function () {
      if (!S.playerReady && S.current) {
        $('player-error-text').textContent = '播放器載入逾時，請在電視重新整理頁面再試一次。';
        $('player-error').classList.remove('hidden');
      }
    }, 12000);
    return loadYouTubeApi().then(function () {
      return new Promise(function (resolve) {
        S.player = new YT.Player('yt-player', {
          width: '100%', height: '100%',
          playerVars: {
            playsinline: 1, rel: 0, modestbranding: 1, controls: S.role === 'tv' ? 1 : 0,
            origin: window.location.origin, enablejsapi: 1
          },
          events: {
            onReady: function () {
              S.playerReady = true;
              S.playerWithControls = S.role === 'tv';
              try {
                var iframe = S.player.getIframe();
                if (iframe) iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
              } catch (e) { /* 忽略 */ }
              resolve();
            },
            onStateChange: onPlayerState,
            onError: onPlayerError
          }
        });
      });
    });
  }

  function stateName(st) {
    var map = { '-1': '未開始', '0': '已結束', '1': '播放中', '2': '暫停', '3': '緩衝中', '5': '已載入' };
    return map[String(st)] || ('狀態' + st);
  }

  function updateDebug() {
    var el = $('player-debug');
    if (!el) return;
    try {
      if (!S.player || !S.playerReady) { el.textContent = '播放器：載入中'; return; }
      var st = S.player.getPlayerState();
      var muted = false, vol = 0;
      try { muted = S.player.isMuted(); vol = S.player.getVolume(); } catch (e) { /* 忽略 */ }
      el.textContent = '播放器：' + stateName(st) + '・' + (muted ? '靜音' : '有聲') + '・音量 ' + vol;
    } catch (e) { /* 忽略 */ }
  }

  function onPlayerState(ev) {
    var st = ev.data;
    S.playing = st === YT.PlayerState.PLAYING;
    updatePlayButton();
    updateDebug();
    if (S.playing) {
      hideTapPlay();
      if (!S.startedMuted) {
        setTimeout(function () {
          try { S.player.unMute(); S.player.setVolume(100); } catch (e) { /* 忽略 */ }
          publishState();
        }, 400);
      } else if (!S.mutedHintShown) {
        S.mutedHintShown = true;
        toast('已靜音播放：點影片左下角喇叭圖示開聲音（只需一次）');
      }
      S.duration = S.player.getDuration() || S.duration;
      applyRate(true);
      requestWakeLock();
      startLoopTimer();
    }
    if (st === YT.PlayerState.ENDED) {
      if (S.mode === 'enjoy') nextSong();
      else if (S.loopOn) restartLoop(true);
    }
    publishState();
  }

  function onPlayerError(ev) {
    var code = ev.data;
    var msg = '這支影片無法在這裡播放。';
    if (code === 101 || code === 150 || code === 153) msg = '這支影片的擁有者關閉了嵌入播放。可以改貼練習室版本，或在 YouTube 開啟。';
    else if (code === 100) msg = '找不到這支影片（可能已刪除或設為私人）。';
    else if (code === 5) msg = '播放器發生錯誤，請換一首或稍後再試。';
    $('player-error-text').textContent = msg;
    if (S.current) $('btn-open-yt').href = 'https://www.youtube.com/watch?v=' + S.current.youtubeId;
    $('player-error').classList.remove('hidden');
    S.playing = false;
    updatePlayButton();
  }

  function clearCountdown() {
    if (S.cdPoll) { clearInterval(S.cdPoll); S.cdPoll = null; }
    S.cdTimers.forEach(function (t) { clearTimeout(t); });
    S.cdTimers = [];
    S.countdownBusy = false;
    $('countdown').classList.add('hidden');
  }

  function openSong(song, autoplay) {
    clearCountdown();
    S.current = song;
    S.lastSongId = song.id;
    store.set('lastSongId', song.id);
    S.loops = 0;
    S.ab = { a: null, b: null, on: false };
    var saved = S.settings[song.id] || {};
    if (saved.mode) setMode(saved.mode, false);
    S.rate = saved.rate || (S.mode === 'practice' ? 0.75 : 1.0);
    S.mirror = saved.mirror != null ? saved.mirror : S.mode === 'practice';
    S.loopOn = saved.loop != null ? saved.loop : true;
    $('player-error').classList.add('hidden');
    hideTapPlay();
    $('ctl-challenge').classList.add('hidden');
    $('video-stage').classList.toggle('vertical', song.aspect === 'vertical');
    $('video-stage').classList.toggle('tv-mode', S.role === 'tv');
    showView('player');
    if (autoplay && S.role === 'solo' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 900) {
      enterFullscreen();
    }
    try {
      if (!history.state || history.state.view !== 'player') history.pushState({ view: 'player' }, '');
    } catch (e) { /* 忽略 */ }
    updateControlLabels();
    startLoopTimer();
    $('now-title').textContent = song.title + ' — ' + (song.artist || '');
    ensurePlayer().then(function () {
      var range = loopRange(song, S.ab, 0);
      if (autoplay && (S.unlocked || S.role !== 'tv')) {
        S.wantPlaying = true;
        S.player.loadVideoById({ videoId: song.youtubeId, startSeconds: range[0] });
        forcePlay();
      } else {
        S.wantPlaying = false;
        S.player.cueVideoById({ videoId: song.youtubeId, startSeconds: range[0] });
      }
      applyMirror();
      publishState();
    });
  }

  function startLoopTimer() {
    if (S.loopTimer) return;
    S.loopTimer = setInterval(function () {
      if (!S.player || !S.current || S.countdownBusy) return;
      if (!S.playing) {
        /* 看門狗：應該播放卻被暫停超過 2.5 秒就自動恢復（使用者自己按的暫停不算） */
        if (S.wantPlaying && S.playerReady && $('tap-play').classList.contains('hidden')) {
          var pst = S.player.getPlayerState();
          if (pst === YT.PlayerState.PAUSED || pst === YT.PlayerState.ENDED) {
            if (!S.pausedSince) S.pausedSince = Date.now();
            else if (Date.now() - S.pausedSince > 2500) {
              S.pausedSince = null;
              if (pst === YT.PlayerState.ENDED && S.loopOn && S.mode !== 'enjoy') restartLoop(true);
              else forcePlay();
            }
          } else S.pausedSince = null;
        }
        return;
      }
      S.pausedSince = null;
      S.stats.seconds = (S.stats.seconds || 0) + 0.2;
      var st = S.settings[S.current.id] || {};
      st.seconds = (st.seconds || 0) + 0.2;
      S.settings[S.current.id] = st;
      var t = S.player.getCurrentTime();
      var range = loopRange(S.current, S.ab, S.duration);
      if (S.loopOn && t >= range[1] - 0.2) restartLoop();
      $('now-meta').textContent = fmtTime(t) + ' / ' + fmtTime(S.duration) + '・' + S.rate + 'x';
      updateDebug();
    }, 200);
  }

  function restartLoop(force) {
    var now = Date.now();
    S.wantPlaying = true;
    if (S.lastLoopAt && now - S.lastLoopAt < 2000) {
      if (force && S.current) {
        var r0 = loopRange(S.current, S.ab, S.duration);
        try { S.player.seekTo(r0[0], true); } catch (e) { /* 忽略 */ }
        forcePlay();
      }
      return;
    }
    S.lastLoopAt = now;
    S.loops++;
    S.stats.loops = (S.stats.loops || 0) + 1;
    store.set('stats', S.stats);
    var st = S.settings[S.current.id] || {};
    st.loops = (st.loops || 0) + 1;
    S.settings[S.current.id] = st;
    saveSettings();
    $('loop-count').textContent = '第 ' + S.loops + ' 圈';
    if (S.mode === 'enjoy') { nextSong(); return; }
    if (S.loops >= 3 && S.rate < 1.0) $('ctl-challenge').classList.remove('hidden');
    var range = loopRange(S.current, S.ab, S.duration);
    /* 無縫循環：不暫停、不倒數，直接跳回副歌開頭繼續播，避免電視擋下恢復播放 */
    try { S.player.seekTo(range[0], true); } catch (e) { /* 忽略 */ }
    forcePlay();
    publishState();
  }

  function ensureAudio() {
    if (!S.audioCtx) {
      try { S.audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
    }
    if (S.audioCtx.state === 'suspended') S.audioCtx.resume();
    return S.audioCtx;
  }

  function beep(atTime, freq) {
    var ctx = S.audioCtx;
    if (!ctx) return;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.frequency.value = freq || 880;
    gain.gain.setValueAtTime(0.0001, atTime);
    gain.gain.exponentialRampToValueAtTime(0.35, atTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.16);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(atTime); osc.stop(atTime + 0.2);
  }

  function countdownThenPlay(startSec, beatMs) {
    if (!S.player || !S.playerReady || !S.current || S.countdownBusy) return;
    S.countdownBusy = true;
    ensureAudio();
    S.player.pauseVideo();
    S.player.seekTo(startSec, true);
    var waited = 0;
    S.cdPoll = setInterval(function () {
      waited += 150;
      var st = S.player.getPlayerState();
      if (st !== YT.PlayerState.BUFFERING || waited >= 1200) {
        clearInterval(S.cdPoll); S.cdPoll = null;
        runBeats(beatMs || 450);
      }
    }, 150);
  }

  function runBeats(beatMs) {
    var cd = $('countdown');
    cd.classList.remove('hidden');
    var labels = ['5', '6', '7', '8'];
    var ctx = ensureAudio();
    var t0 = ctx ? ctx.currentTime + 0.05 : 0;
    labels.forEach(function (lab, i) {
      if (ctx) beep(t0 + i * (beatMs / 1000), i === 3 ? 1320 : 880);
      S.cdTimers.push(setTimeout(function () { cd.textContent = lab; }, i * beatMs));
    });
    S.cdTimers.push(setTimeout(function () {
      cd.classList.add('hidden');
      S.countdownBusy = false;
      S.cdTimers = [];
      if (S.player && S.current) forcePlay();
      publishState();
    }, labels.length * beatMs + 60));
  }

  function applyRate(verify) {
    if (!S.player || !S.playerReady) return;
    S.player.setPlaybackRate(S.rate);
    if (!verify) return;
    setTimeout(function () {
      if (!S.player) return;
      var actual = S.player.getPlaybackRate();
      if (Math.abs(actual - S.rate) > 0.01) {
        toast('這支影片限制速度，實際以 ' + actual + 'x 播放');
        S.rate = actual;
        updateControlLabels();
      }
    }, 350);
  }

  function applyMirror() {
    $('video-mirror-wrap').classList.toggle('mirrored', S.mirror);
  }

  function togglePlay() {
    if (!S.player || !S.current) return;
    ensureAudio();
    var st = S.playerReady ? S.player.getPlayerState() : -1;
    if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) {
      clearCountdown();
      S.wantPlaying = false;
      S.player.pauseVideo();
    } else {
      resumePlay();
    }
    setTimeout(publishState, 300);
  }

  function resumePlay() {
    if (!S.player || !S.playerReady || !S.current) return;
    S.wantPlaying = true;
    clearCountdown();
    try {
      S.player.unMute();
      S.player.setVolume(100);
    } catch (e) { /* 忽略 */ }
    forcePlay();
  }

  function forcePlay() {
    if (!S.player || !S.playerReady) return;
    hideTapPlay();
    if (S.role === 'tv' && !S.soundUnlocked) {
      /* 電視先靜音播起來，不自動開聲音（自動開聲音會被電視瀏覽器暫停） */
      S.startedMuted = true;
      try { S.player.mute(); S.player.playVideo(); } catch (e) { /* 忽略 */ }
    } else {
      S.startedMuted = false;
      try { S.player.playVideo(); } catch (e) { /* 忽略 */ }
    }
    clearTimeout(S.forceTimer);
    S.forceTimer = setTimeout(function () {
      if (!S.player) return;
      var st = S.player.getPlayerState();
      if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) return;
      S.startedMuted = true;
      try { S.player.mute(); S.player.playVideo(); } catch (e) { /* 忽略 */ }
      S.forceTimer = setTimeout(function () {
        if (!S.player) return;
        var st2 = S.player.getPlayerState();
        if (st2 !== YT.PlayerState.PLAYING && st2 !== YT.PlayerState.BUFFERING) showTapPlay();
      }, 3000);
    }, 2500);
  }

  function showTapPlay() {
    var o = $('tap-play');
    o.classList.remove('hidden');
    setTimeout(function () { $('btn-tap-play').focus(); }, 50);
  }

  function hideTapPlay() {
    $('tap-play').classList.add('hidden');
  }

  function enterFullscreen() {
    var el = $('view-player');
    if (!el || document.fullscreenElement) return;
    try {
      var p = el.requestFullscreen && el.requestFullscreen();
      if (p && p.then) {
        p.then(function () {
          try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {}); } catch (e) { /* 忽略 */ }
        }).catch(function () {});
      }
    } catch (e) { /* 忽略 */ }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      try { document.exitFullscreen(); } catch (e) { /* 忽略 */ }
    } else {
      enterFullscreen();
    }
  }

  function updatePlayButton() {
    $('ctl-play').textContent = S.playing ? '⏸ 暫停' : '▶ 播放';
  }

  function updateControlLabels() {
    updatePlayButton();
    $('ctl-mirror').textContent = '🪞 鏡像：' + (S.mirror ? '開' : '關');
    $('ctl-mirror').classList.toggle('off', !S.mirror);
    $('ctl-rate').textContent = '🐢 速度：' + S.rate;
    $('ctl-loop').textContent = '🔁 副歌循環：' + (S.loopOn ? '開' : '關');
    $('ctl-loop').classList.toggle('off', !S.loopOn);
    $('ctl-set-a').textContent = '設 A 點（' + fmtTime(S.ab.a) + '）';
    $('ctl-set-b').textContent = '設 B 點（' + fmtTime(S.ab.b) + '）';
    $('ctl-ab-loop').textContent = 'A-B 循環：' + (S.ab.on ? '開' : '關');
    $('ctl-beats').textContent = S.beatsOn ? '開' : '關';
    if (S.current) $('ctl-fav').textContent = S.favs.has(S.current.id) ? '❤️ 已收藏' : '🤍 收藏';
    document.querySelectorAll('.status-btn').forEach(function (b) {
      b.classList.toggle('active', S.current && songStatus(S.current) === b.dataset.status);
    });
    $('loop-count').textContent = S.loops ? '第 ' + S.loops + ' 圈' : '';
  }

  function setMode(mode, announce) {
    S.mode = mode;
    $('mode-practice').classList.toggle('active', mode === 'practice');
    $('mode-enjoy').classList.toggle('active', mode === 'enjoy');
    if (mode === 'enjoy') { S.rate = 1.0; S.mirror = false; $('ctl-challenge').classList.add('hidden'); }
    else if (S.rate === 1.0 && !S.current) S.rate = 0.75;
    applyRate(true);
    applyMirror();
    updateControlLabels();
    if (announce !== false) toast(mode === 'practice' ? '練舞模式：鏡像＋慢速＋副歌循環' : '享受模式：原速連播');
  }

  function nextSong() {
    var pool = allSongs();
    var favs = pool.filter(function (s) { return S.favs.has(s.id); });
    if (S.mode === 'enjoy' && favs.length) pool = favs;
    var others = pool.filter(function (s) { return !S.current || s.id !== S.current.id; });
    if (!others.length) others = pool;
    if (!others.length) return;
    var pick = others[Math.floor(Math.random() * others.length)];
    openSong(pick, true);
  }

  function backToLobby(fromPop) {
    if (!fromPop && history.state && history.state.view === 'player') { history.back(); return; }
    clearCountdown();
    if (S.player && S.playing) S.player.pauseVideo();
    saveSettings();
    store.set('stats', S.stats);
    showView(S.role === 'remote' ? 'remote' : 'lobby');
    renderLobby();
    publishState();
  }

  function requestWakeLock() {
    if (!navigator.wakeLock || S.wakeLock) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      S.wakeLock = lock;
      lock.addEventListener('release', function () { S.wakeLock = null; });
    }).catch(function () { /* 不支援時忽略 */ });
  }

  /* ===== MQTT 配對 ===== */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function topic(kind) { return 'kj/' + S.pairCode + '/' + kind; }

  function disconnectMqtt() {
    if (S.mqttReconnectTimer) { clearTimeout(S.mqttReconnectTimer); S.mqttReconnectTimer = null; }
    if (S.remoteHuntTimer) { clearTimeout(S.remoteHuntTimer); S.remoteHuntTimer = null; }
    if (S.tvHeartbeat) { clearInterval(S.tvHeartbeat); S.tvHeartbeat = null; }
    if (S.mqtt) {
      var old = S.mqtt;
      S.mqtt = null;
      old._kjDead = true;
      try { old.end(true); } catch (e) { /* 忽略 */ }
    }
    S.mqttConnecting = false;
  }

  function connectMqtt() {
    if (S.mqttConnecting) return Promise.resolve(false);
    S.mqttConnecting = true;
    var load = window.mqtt ? Promise.resolve() : MQTT_CDNS.reduce(function (p, url) {
      return p.catch(function () { return loadScript(url); });
    }, Promise.reject(new Error('start')));
    return load.then(function () {
      return new Promise(function (resolve) {
        disconnectMqtt();
        S.mqttConnecting = true;
        S.currentBrokerIdx = S.mqttBrokerIdx % BROKERS.length;
        var broker = BROKERS[S.currentBrokerIdx];
        if (S.role === 'tv') $('tv-status').textContent = '正在連接配對中繼（' + (S.currentBrokerIdx + 1) + '/' + BROKERS.length + '）…';
        if (S.role === 'remote') $('remote-status').textContent = '連接中…正在連接中繼（' + (S.currentBrokerIdx + 1) + '/' + BROKERS.length + '）';
        var client = window.mqtt.connect(broker, {
          connectTimeout: 4000, reconnectPeriod: 0, clean: true,
          clientId: 'kj-' + S.role + '-' + Math.random().toString(16).slice(2, 10)
        });
        S.mqtt = client;
        var settled = false;
        var timer = setTimeout(function () {
          if (!settled) { settled = true; client._kjDead = true; if (S.mqtt === client) S.mqtt = null; try { client.end(true); } catch (e) {} failoverMqtt(resolve); }
        }, 4500);
        client.on('connect', function () {
          if (settled || client._kjDead) return;
          settled = true; clearTimeout(timer);
          S.mqttConnecting = false;
          S.mqttBackoff = 2000;
          client.subscribe(topic('cmd')); client.subscribe(topic('state')); client.subscribe(topic('hello'));
          onMqttConnected();
          resolve(true);
        });
        client.on('message', function (t, payload) {
          if (client._kjDead) return;
          var msg;
          try { msg = JSON.parse(payload.toString()); } catch (e) { return; }
          if (!msg || typeof msg.type !== 'string') return;
          if (t === topic('cmd') && S.role === 'tv') handleCmd(msg);
          else if (t === topic('state') && S.role === 'remote') onRemoteState(msg);
          else if (t === topic('hello') && S.role === 'tv') {
            $('tv-status').textContent = '手機已連接！可以用手機選歌和控制了。';
            publishState();
          }
        });
        client.on('error', function () {
          if (!settled) { settled = true; clearTimeout(timer); client._kjDead = true; if (S.mqtt === client) S.mqtt = null; failoverMqtt(resolve); }
        });
        client.on('close', function () {
          if (!client._kjDead && S.mqtt === client && S.pairCode) scheduleReconnect();
        });
      });
    }).catch(function () {
      S.mqttConnecting = false;
      toast('配對服務載入失敗，先用電視遙控器操作');
      return false;
    });
  }

  function failoverMqtt(resolve) {
    S.mqttConnecting = false;
    S.mqttBrokerIdx++;
    if (S.mqttBrokerIdx >= BROKERS.length * 2) {
      S.mqttBrokerIdx = 0;
      toast('配對中繼連不上，先用電視遙控器操作');
      if (S.role === 'tv') $('tv-status').textContent = '中繼連不上（電視網路問題），可先按下方「開始選歌」用電視遙控器操作';
      if (S.role === 'remote') $('remote-status').textContent = '中繼連不上，請確認手機網路，正在重試…';
      scheduleReconnect();
      if (resolve) resolve(false);
      return;
    }
    connectMqtt().then(resolve);
  }

  function huntTvBroker() {
    if (S.remoteHuntTimer) clearTimeout(S.remoteHuntTimer);
    S.remoteHuntTimer = setTimeout(function () {
      S.remoteHuntTimer = null;
      if (S.role !== 'remote' || S.remoteGotState || !S.pairCode) return;
      $('remote-status').textContent = '連接中…正在找電視（換一個中繼試試）';
      S.mqttBrokerIdx = ((S.currentBrokerIdx || 0) + 1) % BROKERS.length;
      disconnectMqtt();
      connectMqtt();
    }, 6000);
  }

  function scheduleReconnect() {
    if (S.mqttReconnectTimer) clearTimeout(S.mqttReconnectTimer);
    var wait = S.mqttBackoff;
    S.mqttBackoff = Math.min(S.mqttBackoff * 2, 30000);
    S.mqttReconnectTimer = setTimeout(function () {
      S.mqttReconnectTimer = null;
      if (S.pairCode) connectMqtt();
    }, wait);
  }

  function onMqttConnected() {
    if (S.role === 'tv') {
      $('tv-status').textContent = '中繼已連上，等待手機掃碼連接…（也可以直接用電視遙控器選歌）';
      publishState();
      if (S.tvHeartbeat) clearInterval(S.tvHeartbeat);
      S.tvHeartbeat = setInterval(publishState, 4000);
    } else if (S.role === 'remote') {
      S.remoteGotState = false;
      $('remote-status').textContent = '連接中…正在找電視';
      S.mqtt.publish(topic('hello'), JSON.stringify({ type: 'hello' }));
      sendCmd({ type: 'syncRequest' });
      huntTvBroker();
    }
  }

  function publishState() {
    if (S.role !== 'tv' || !S.mqtt || !S.mqtt.connected) return;
    var muted = false, pstate = -1, volume = 0, time = 0;
    if (S.player && S.playerReady) {
      try { muted = !!S.player.isMuted(); } catch (e) { /* 忽略 */ }
      try { pstate = S.player.getPlayerState(); } catch (e) { /* 忽略 */ }
      try { volume = S.player.getVolume(); } catch (e) { /* 忽略 */ }
      try { time = Math.round(S.player.getCurrentTime()); } catch (e) { /* 忽略 */ }
    }
    var st = {
      type: 'state',
      songId: S.current ? S.current.id : null,
      title: S.current ? S.current.title : null,
      playing: S.playing, rate: S.rate, mirror: S.mirror, loop: S.loopOn,
      muted: muted, pstate: pstate, volume: volume,
      loops: S.loops, mode: S.mode, time: time
    };
    S.mqtt.publish(topic('state'), JSON.stringify(st), { retain: true });
  }

  function sendCmd(cmd) {
    if (!S.mqtt || !S.mqtt.connected) { toast('還沒連上電視，請稍等'); return; }
    if (S.role === 'remote' && !S.remoteGotState && cmd.type !== 'syncRequest') toast('還在找電視，連上後就能控制了');
    S.mqtt.publish(topic('cmd'), JSON.stringify(cmd));
  }

  function handleCmd(cmd) {
    if (CMD_WHITELIST.indexOf(cmd.type) < 0) return;
    if (cmd.type === 'play') {
      var song = findSong(cmd.songId);
      if (!song && cmd.youtubeId) {
        song = makeTempSong(cmd.youtubeId, cmd.title);
        song.artist = cmd.artist || song.artist;
        song.aspect = cmd.aspect || 'landscape';
        song.chorusStart = Number(cmd.chorusStart) || 0;
        song.chorusEnd = Number(cmd.chorusEnd) || 0;
        song.difficulty = Number(cmd.difficulty) || 2;
      }
      if (song) openSong(song, true);
    } else if (cmd.type === 'playpause') togglePlay();
    else if (cmd.type === 'rate') { S.rate = nextRate(S.rate); applyRate(true); updateControlLabels(); saveSettings(); }
    else if (cmd.type === 'mirror') { S.mirror = !S.mirror; applyMirror(); updateControlLabels(); saveSettings(); }
    else if (cmd.type === 'loop') { S.loopOn = !S.loopOn; updateControlLabels(); saveSettings(); }
    else if (cmd.type === 'countdown') { var r = loopRange(S.current, S.ab, S.duration); countdownThenPlay(r[0], 600); }
    else if (cmd.type === 'seek') {
      var delta = Number(cmd.delta);
      if (S.player && S.playerReady && isFinite(delta)) S.player.seekTo(Math.max(0, S.player.getCurrentTime() + delta), true);
    }
    else if (cmd.type === 'next') nextSong();
    else if (cmd.type === 'lobby') backToLobby();
    else if (cmd.type === 'mode') setMode(cmd.mode === 'enjoy' ? 'enjoy' : 'practice');
    else if (cmd.type === 'loadCustom') {
      var id = parseYouTubeId(cmd.youtubeId || '');
      if (id) openSong(makeTempSong(id, cmd.title), true);
    } else if (cmd.type === 'unmute') {
      S.soundUnlocked = true;
      S.startedMuted = false;
      try { S.player.unMute(); S.player.setVolume(100); } catch (e) { /* 忽略 */ }
      var ust = S.playerReady ? S.player.getPlayerState() : -1;
      if (ust !== YT.PlayerState.PLAYING && ust !== YT.PlayerState.BUFFERING) resumePlay();
    } else if (cmd.type === 'syncRequest') { publishState(); return; }
    publishState();
  }

  function onRemoteState(st) {
    S.remoteState = st;
    S.remoteGotState = true;
    if (S.remoteHuntTimer) { clearTimeout(S.remoteHuntTimer); S.remoteHuntTimer = null; }
    $('remote-status').textContent = '已連接電視，可以選歌了';
    $('remote-now').textContent = '電視目前：' + (st.title ? st.title + '（' + stateName(st.pstate) + '）' + (st.muted ? '（靜音，點「開聲音」）' : '') + '・第 ' + (st.loops || 0) + ' 圈' : '還沒選歌');
    $('r-play').textContent = st.playing ? '⏸ 暫停' : '▶ 播放';
    $('r-rate').textContent = '🐢 速度：' + st.rate;
    $('r-mirror').textContent = '🪞 鏡像：' + (st.mirror ? '開' : '關');
    $('r-loop').textContent = '🔁 循環：' + (st.loop ? '開' : '關');
  }

  function makeTempSong(youtubeId, title) {
    return {
      id: 'tmp-' + youtubeId, title: title || '自訂連結', artist: 'YouTube',
      youtubeId: youtubeId, difficulty: 2, chorusStart: 0, chorusEnd: 0,
      addedDate: new Date().toISOString().slice(0, 10), type: 'challenge',
      aspect: 'landscape', custom: false, temp: true
    };
  }

  /* ===== 電視模式 ===== */
  function enterTvMode() {
    S.role = 'tv';
    if (S.player && !S.playerWithControls) {
      try { S.player.destroy(); } catch (e) { /* 忽略 */ }
      S.player = null; S.playerReady = false;
    }
    showView('tv');
    $('tv-unlock').classList.remove('hidden');
    $('tv-pair').classList.add('hidden');
    setTimeout(function () { $('btn-tv-unlock').focus(); }, 50);
  }

  function unlockTv() {
    S.unlocked = true;
    ensureAudio();
    S.pairCode = makePairCode();
    ensurePlayer().then(function () {
      /* 靜音暖機解鎖媒體播放 */
      var first = allSongs()[0];
      if (first) {
        S.player.mute();
        S.player.loadVideoById({ videoId: first.youtubeId, startSeconds: first.chorusStart || 0 });
        var warmTries = 0;
        var warmPoll = setInterval(function () {
          warmTries++;
          var st = S.player ? S.player.getPlayerState() : -1;
          if (st === YT.PlayerState.PLAYING || warmTries > 10) {
            clearInterval(warmPoll);
            try { S.player.pauseVideo(); } catch (e) { /* 忽略 */ }
          }
        }, 300);
      }
    });
    $('tv-unlock').classList.add('hidden');
    $('tv-pair').classList.remove('hidden');
    var code = S.pairCode;
    $('pair-code').textContent = code.slice(0, 4) + '-' + code.slice(4);
    var url = window.location.origin + window.location.pathname + '?remote=' + code;
    $('pair-url').textContent = url;
    renderQr(url);
    connectMqtt();
  }

  function renderQr(url) {
    var box = $('qr-box');
    box.innerHTML = '';
    loadScript('https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js').then(function () {
      try {
        new window.QRCode(box, { text: url, width: 320, height: 320, correctLevel: window.QRCode.CorrectLevel.M });
      } catch (e) { qrFallback(box, url); }
    }).catch(function () { qrFallback(box, url); });
  }

  function qrFallback(box, url) {
    var img = document.createElement('img');
    img.alt = '配對 QR Code';
    img.width = 320; img.height = 320;
    img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=' + encodeURIComponent(url);
    box.innerHTML = '';
    box.appendChild(img);
  }

  /* ===== 遙控模式 ===== */
  function enterRemoteMode(code) {
    S.role = 'remote';
    S.pairCode = String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    showView('remote');
    renderRemoteGrid();
    connectMqtt();
  }

  function renderRemoteGrid() {
    var grid = $('remote-grid');
    grid.innerHTML = '';
    allSongs().forEach(function (song) { grid.appendChild(songCard(song, true)); });
  }

  /* ===== 閒置與護螢幕 ===== */
  function resetIdle() {
    $('dim-overlay').classList.add('hidden');
    clearTimeout(S.idleTimer);
    S.idleTimer = setTimeout(function () { $('dim-overlay').classList.remove('hidden'); }, 120000);
    showControls();
  }

  function showControls() {
    var c = $('controls');
    c.classList.remove('controls-hidden');
    clearTimeout(S.controlsTimer);
    if (!$('view-player').classList.contains('hidden')) {
      S.controlsTimer = setTimeout(function () { c.classList.add('controls-hidden'); }, 5000);
    }
  }

  ['pointerdown', 'touchstart', 'keydown', 'mousemove'].forEach(function (evt) {
    document.addEventListener(evt, resetIdle, { passive: true });
  });

  /* ===== 事件綁定 ===== */
  function bindEvents() {
    $('mode-practice').addEventListener('click', function () { setMode('practice'); saveSettings(); });
    $('mode-enjoy').addEventListener('click', function () { setMode('enjoy'); saveSettings(); });
    $('btn-continue').addEventListener('click', function () {
      var s = findSong(S.lastSongId);
      if (s) openSong(s, true);
    });
    $('btn-tv').addEventListener('click', enterTvMode);
    $('btn-tv-unlock').addEventListener('click', unlockTv);
    $('btn-tv-cancel').addEventListener('click', function () { disconnectMqtt(); S.pairCode = null; S.role = 'solo'; showView('lobby'); });
    $('btn-tv-lobby').addEventListener('click', function () { showView('lobby'); renderLobby(); focusFirstCard(); });

    document.querySelectorAll('.filter-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.filter-btn').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        S.filter = b.dataset.filter;
        renderLobby();
      });
    });

    $('btn-paste-play').addEventListener('click', function () {
      var id = parseYouTubeId($('paste-input').value);
      if (!id) { toast('看不懂這個連結，請貼 YouTube 影片或 Shorts 連結'); return; }
      openSong(makeTempSong(id, $('paste-title').value.trim()), true);
    });
    $('btn-paste-add').addEventListener('click', function () {
      var id = parseYouTubeId($('paste-input').value);
      if (!id) { toast('看不懂這個連結，請貼 YouTube 影片或 Shorts 連結'); return; }
      addCustomSong(id, $('paste-title').value.trim());
    });
    $('btn-cast-help').addEventListener('click', function () { $('cast-modal').classList.remove('hidden'); });
    $('btn-cast-close').addEventListener('click', function () { $('cast-modal').classList.add('hidden'); });
    $('btn-pair-join').addEventListener('click', function () {
      var code = $('pair-input').value.replace(/[^A-Za-z0-9]/g, '');
      if (code.length < 8) { toast('配對碼是 8 碼，請看電視畫面輸入'); return; }
      enterRemoteMode(code);
    });

    $('ctl-play').addEventListener('click', togglePlay);
    $('ctl-mirror').addEventListener('click', function () { S.mirror = !S.mirror; applyMirror(); updateControlLabels(); saveSettings(); });
    $('ctl-rate').addEventListener('click', function () { S.rate = nextRate(S.rate); applyRate(true); updateControlLabels(); saveSettings(); });
    $('ctl-loop').addEventListener('click', function () { S.loopOn = !S.loopOn; updateControlLabels(); saveSettings(); });
    $('ctl-countdown').addEventListener('click', function () { var r = loopRange(S.current, S.ab, S.duration); countdownThenPlay(r[0], 600); });
    $('ctl-challenge').addEventListener('click', function () {
      S.rate = 1.0; applyRate(true); updateControlLabels(); saveSettings();
      $('ctl-challenge').classList.add('hidden');
      toast('原速挑戰開始，帥起來！');
    });
    $('ctl-back').addEventListener('click', backToLobby);
    $('ctl-next').addEventListener('click', nextSong);
    $('ctl-fs').addEventListener('click', toggleFullscreen);
    $('btn-tap-play').addEventListener('click', function () {
      ensureAudio();
      S.wantUnmute = false;
      try { S.player.unMute(); S.player.setVolume(100); S.player.playVideo(); } catch (e) { /* 忽略 */ }
      hideTapPlay();
    });
    $('ctl-more').addEventListener('click', function () { $('more-panel').classList.toggle('hidden'); });
    $('ctl-fav').addEventListener('click', function () {
      if (!S.current) return;
      if (S.favs.has(S.current.id)) S.favs.delete(S.current.id); else S.favs.add(S.current.id);
      store.set('favs', Array.from(S.favs));
      updateControlLabels();
    });
    $('ctl-set-a').addEventListener('click', function () {
      if (!S.player) return;
      S.ab.a = Math.floor(S.player.getCurrentTime());
      if (S.ab.b != null && S.ab.b <= S.ab.a) S.ab.b = null;
      updateControlLabels(); toast('A 點設在 ' + fmtTime(S.ab.a));
    });
    $('ctl-set-b').addEventListener('click', function () {
      if (!S.player) return;
      var t = Math.floor(S.player.getCurrentTime());
      if (S.ab.a != null && t <= S.ab.a) { toast('B 點要在 A 點之後'); return; }
      S.ab.b = t;
      updateControlLabels(); toast('B 點設在 ' + fmtTime(S.ab.b));
    });
    $('ctl-ab-loop').addEventListener('click', function () {
      if (S.ab.a == null || S.ab.b == null) { toast('先設好 A 點和 B 點'); return; }
      S.ab.on = !S.ab.on; updateControlLabels();
    });
    $('ctl-ab-clear').addEventListener('click', function () { S.ab = { a: null, b: null, on: false }; updateControlLabels(); });
    $('ctl-beats').addEventListener('click', function () { S.beatsOn = !S.beatsOn; updateControlLabels(); });
    $('ctl-save-custom').addEventListener('click', function () {
      if (!S.current) return;
      var range = loopRange(S.current, S.ab, S.duration);
      addCustomSong(S.current.youtubeId, S.current.title, range);
    });
    document.querySelectorAll('.status-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!S.current) return;
        var st = S.settings[S.current.id] || {};
        st.status = b.dataset.status;
        S.settings[S.current.id] = st;
        store.set('settings', S.settings);
        updateControlLabels(); renderStats();
        if (st.status === '學會') toast('學會了，太帥了！');
      });
    });
    $('btn-error-next').addEventListener('click', nextSong);
    $('btn-error-lobby').addEventListener('click', backToLobby);

    /* 雙擊快退/快轉 */
    [['tap-left', -5], ['tap-right', 5]].forEach(function (pair) {
      var last = 0;
      $(pair[0]).addEventListener('click', function () {
        var now = Date.now();
        if (now - last < 350 && S.player) {
          S.player.seekTo(Math.max(0, S.player.getCurrentTime() + pair[1]), true);
          toast(pair[1] < 0 ? '快退 5 秒' : '快轉 5 秒');
        }
        last = now;
      });
    });

    /* 遙控端 */
    $('r-play').addEventListener('click', function () { sendCmd({ type: 'playpause' }); });
    $('r-mirror').addEventListener('click', function () { sendCmd({ type: 'mirror' }); });
    $('r-rate').addEventListener('click', function () { sendCmd({ type: 'rate' }); });
    $('r-loop').addEventListener('click', function () { sendCmd({ type: 'loop' }); });
    $('r-countdown').addEventListener('click', function () { sendCmd({ type: 'countdown' }); });
    $('r-unmute').addEventListener('click', function () { sendCmd({ type: 'unmute' }); toast('已送出開聲音指令'); });
    $('r-seek-back').addEventListener('click', function () { sendCmd({ type: 'seek', delta: -3 }); });
    $('r-seek-fwd').addEventListener('click', function () { sendCmd({ type: 'seek', delta: 3 }); });
    $('r-next').addEventListener('click', function () { sendCmd({ type: 'next' }); });
    $('r-lobby').addEventListener('click', function () { sendCmd({ type: 'lobby' }); });
    $('r-paste-send').addEventListener('click', function () {
      var id = parseYouTubeId($('r-paste-input').value);
      if (!id) { toast('看不懂這個連結'); return; }
      sendCmd({ type: 'loadCustom', youtubeId: id, title: '自訂連結' });
      toast('已送到電視');
    });
    $('r-exit').addEventListener('click', function () { disconnectMqtt(); S.role = 'solo'; S.pairCode = null; showView('lobby'); renderLobby(); });

    /* 鍵盤與電視遙控器 */
    document.addEventListener('keydown', function (ev) {
      var code = ev.keyCode || ev.which;
      var inPlayer = !$('view-player').classList.contains('hidden');
      if (code === 461 || ev.key === 'Escape' || ev.key === 'GoBack') {
        ev.preventDefault();
        if (!$('cast-modal').classList.contains('hidden')) { $('cast-modal').classList.add('hidden'); return; }
        if (inPlayer) backToLobby();
        return;
      }
      if (inPlayer) {
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); if (S.player && S.playerReady) S.player.seekTo(Math.max(0, S.player.getCurrentTime() - 3), true); }
        else if (ev.key === 'ArrowRight') { ev.preventDefault(); if (S.player && S.playerReady) S.player.seekTo(S.player.getCurrentTime() + 3, true); }
        else if (ev.key === 'ArrowUp') { ev.preventDefault(); S.rate = nextRate(S.rate); applyRate(true); updateControlLabels(); }
        else if (ev.key === 'ArrowDown') { ev.preventDefault(); S.rate = RATES[(RATES.indexOf(S.rate) + RATES.length - 1) % RATES.length]; applyRate(true); updateControlLabels(); }
        else if (ev.key === ' ' && document.activeElement === document.body) { ev.preventDefault(); togglePlay(); }
        else if (ev.key === 'Enter' && !$('tap-play').classList.contains('hidden')) { ev.preventDefault(); $('btn-tap-play').click(); }
        else if (ev.key === 'Enter' && document.activeElement === document.body) { ev.preventDefault(); togglePlay(); }
      } else if (!$('view-lobby').classList.contains('hidden')) {
        moveCardFocus(ev);
      }
    });
    window.addEventListener('popstate', function () {
      if (!$('view-player').classList.contains('hidden')) backToLobby(true);
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && S.playing) requestWakeLock();
    });
  }

  function focusFirstCard() {
    var first = document.querySelector('#song-grid .song-card');
    if (first) first.focus();
  }

  function moveCardFocus(ev) {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(ev.key) < 0) return;
    var cards = Array.from(document.querySelectorAll('#song-grid .song-card'));
    if (!cards.length) return;
    var idx = cards.indexOf(document.activeElement);
    if (idx < 0) { cards[0].focus(); ev.preventDefault(); return; }
    var grid = $('song-grid');
    var cols = Math.max(1, Math.round(grid.offsetWidth / (cards[0].offsetWidth + 16)));
    var next = idx;
    if (ev.key === 'ArrowRight') next = Math.min(cards.length - 1, idx + 1);
    if (ev.key === 'ArrowLeft') next = Math.max(0, idx - 1);
    if (ev.key === 'ArrowDown') next = Math.min(cards.length - 1, idx + cols);
    if (ev.key === 'ArrowUp') next = Math.max(0, idx - cols);
    cards[next].focus();
    ev.preventDefault();
  }

  function addCustomSong(youtubeId, title, range) {
    var exists = S.custom.filter(function (s) { return s.youtubeId === youtubeId; })[0];
    if (exists) { toast('這首已經在你的歌單了'); return; }
    var song = {
      id: 'custom-' + youtubeId, title: title || '自訂歌曲', artist: '我的歌單',
      youtubeId: youtubeId, difficulty: 2,
      chorusStart: range ? Math.floor(range[0]) : 0,
      chorusEnd: range ? Math.floor(range[1]) : 0,
      addedDate: new Date().toISOString().slice(0, 10),
      type: 'challenge', aspect: 'landscape', custom: true
    };
    S.custom.unshift(song);
    store.set('custom', S.custom);
    toast('已加入我的歌單：' + song.title);
    renderLobby();
    if (S.role === 'remote') renderRemoteGrid();
  }

  /* ===== 初始化 ===== */
  function init() {
    bindEvents();
    var params = new URLSearchParams(window.location.search);
    fetch('songs.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (data) {
      S.songs = Array.isArray(data) ? data : [];
      renderLobby();
      if (params.get('remote')) enterRemoteMode(params.get('remote'));
      else if (params.get('tv') === '1') { enterTvMode(); unlockTv(); }
    }).catch(function () {
      toast('歌單載入失敗，請重新整理');
      renderLobby();
    });
    setInterval(publishState, 1000);
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* 忽略 */ });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
}
