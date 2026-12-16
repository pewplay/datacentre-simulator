'use strict';
/* Datacentre Simulator — PewPlay original. Teal/amber/cream ops room:
   mode panel top-left, big score + Stable bar top-centre, red fullscreen
   top-right, no bars.
   Packet streams cross a server room; the player places angled patch
   cables that reflect packets into connections whose ping keeps rising.
   All code, graphics and sounds are generated here; no external assets. */
(function () {
  var SLUG = 'datacentre-simulator';
  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var els = {
    play: $('play'), start: $('start'), overlay: $('overlay'),
    score: $('stat-score'), best: $('stat-best'), repair: $('stat-repair'),
    cables: $('stat-cables'), stableBar: $('stable-bar'), banner: $('banner'),
    live: $('live'), record: $('record'),
    ovTitle: $('ov-title'), ovText: $('ov-text'),
    ovPrimary: $('ov-primary'), ovSecondary: $('ov-secondary'), ovTertiary: $('ov-tertiary'),
    btnPlay: $('btn-play'), btnPause: $('btn-pause'), btnSound: $('btn-sound'),
    btnEnd: $('btn-end'), btnUndo: $('btn-undo'), btnFs: $('btn-fullscreen'),
    hudModeName: $('hud-mode-name'), hudModeSub: $('hud-mode-sub')
  };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- storage ---------- */
  function load(key, fallback) {
    try { var v = localStorage.getItem(SLUG + ':' + key); return v === null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(SLUG + ':' + key, String(value)); } catch (e) { /* private mode */ }
  }
  function loadNum(key) { var v = parseFloat(load(key, '0')); return isFinite(v) ? v : 0; }

  /* ---------- modes ---------- */
  var MODES = {
    calm:    { label: 'Calm shift', speed: 0.8,  rise: 0.6,  stable: 4, lives: 3, mul: 1,   spawn: 1.15, extraCable: 1 },
    classic: { label: 'Classic',    speed: 1,    rise: 1,    stable: 5, lives: 1, mul: 1,   spawn: 1,    extraCable: 0 },
    rush:    { label: 'Rush hour',  speed: 1.3,  rise: 1.38, stable: 5, lives: 1, mul: 1.5, spawn: 0.85, extraCable: 0 }
  };
  var mode = MODES[load('mode', 'classic')] ? load('mode', 'classic') : 'classic';
  var muted = load('muted', '0') === '1';

  /* ---------- state ---------- */
  var state = 'menu'; /* menu | playing | between | paused | over */
  var W = 960, H = 600, view = { scale: 1, ox: 0, oy: 0, cw: 0, ch: 0 };
  var seed = 1, score = 0, repair = 1, repairsDone = 0, delivered = 0, lives = 1;
  var nodes = [], emitters = [], packets = [], cables = [], sparks = [], floaters = [];
  var stable = 0, betweenT = 0, elapsed = 0, shake = 0, chain = 0, chainT = 0;
  var aim = null;            /* {x,y,angle,dragging} preview cable */
  var aimAngle = -Math.PI / 4;
  var kbCursor = null;       /* keyboard placement cursor */
  var bannerT = null;

  function rngFactory(s) {
    var a = s >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function dist(x1, y1, x2, y2) { var dx = x2 - x1, dy = y2 - y1; return Math.sqrt(dx * dx + dy * dy); }
  function unit() { return Math.min(W, H) / 600; }
  function cableLen() { return 118 * unit(); }
  function nodeR() { return 38 * unit(); }
  function maxCables() { return Math.min(nodes.length + 1 + MODES[mode].extraCable, 6); }

  /* ---------- audio (synthesised) ---------- */
  var AC = null;
  function audio() {
    if (muted) return null;
    if (!AC) {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      AC = new Ctor();
    }
    if (AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, gain, slideTo) {
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(gain || 0.06, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  function sfx(name) {
    if (name === 'place') tone(340, 0.09, 'triangle', 0.07, 520);
    else if (name === 'bounce') tone(620, 0.05, 'sine', 0.025, 760);
    else if (name === 'deliver') tone(520 + Math.min(chain, 12) * 45, 0.11, 'sine', 0.06, 880 + Math.min(chain, 12) * 45);
    else if (name === 'surge') { tone(880, 0.14, 'triangle', 0.07, 1320); }
    else if (name === 'repair') { tone(523, 0.16, 'triangle', 0.07); setTimeout(function () { tone(659, 0.16, 'triangle', 0.07); }, 110); setTimeout(function () { tone(784, 0.22, 'triangle', 0.07); }, 220); }
    else if (name === 'fault') tone(220, 0.35, 'sawtooth', 0.05, 90);
    else if (name === 'over') tone(330, 0.5, 'triangle', 0.07, 110);
    else if (name === 'recycle') tone(300, 0.09, 'square', 0.03, 210);
    else if (name === 'bad') tone(180, 0.1, 'square', 0.035, 150);
  }

  /* ---------- layout / canvas ---------- */
  function resize() {
    var stage = $('stage');
    var cw = stage.clientWidth, ch = stage.clientHeight;
    if (!cw || !ch) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    var aspect = cw / ch, nW, nH;
    if (aspect >= 1.3) { nW = 960; nH = 600; }
    else if (aspect >= 0.85) { nW = 820; nH = 700; }
    else { nW = 600; nH = 940; }
    if (nW !== W || nH !== H) {
      var sx = nW / W, sy = nH / H, i;
      for (i = 0; i < packets.length; i++) { packets[i].x *= sx; packets[i].y *= sy; }
      for (i = 0; i < cables.length; i++) { cables[i].x *= sx; cables[i].y *= sy; }
      if (aim) { aim.x *= sx; aim.y *= sy; }
      if (kbCursor) { kbCursor.x *= sx; kbCursor.y *= sy; }
      W = nW; H = nH;
    }
    view.scale = Math.min(cw / W, ch / H);
    view.ox = (cw - W * view.scale) / 2;
    view.oy = (ch - H * view.scale) / 2;
    view.cw = cw; view.ch = ch; view.dpr = dpr;
  }
  window.addEventListener('resize', resize);

  function palette() {
    var dark = document.documentElement.getAttribute('data-theme') !== 'light';
    return dark ? {
      dark: true, floor: '#0d2b2b', floorEdge: '#07201f', grid: 'rgba(120,220,190,0.12)',
      tile: 'rgba(255,243,214,0.035)', rack: '#123c3a', rackLine: '#1f5a54', text: '#eef7ee', sub: '#9fc4b5',
      cable: '#fff3d6', cableCore: '#ffb020', ghost: 'rgba(255,243,214,0.85)',
      good: '#2fbf71', warn: '#ffb020', bad: '#ff5a4e', barBg: 'rgba(255,255,255,0.16)'
    } : {
      dark: false, floor: '#e2eed2', floorEdge: '#bcd3a2', grid: 'rgba(15,90,80,0.22)',
      tile: 'rgba(15,90,80,0.08)', rack: '#fffdf2', rackLine: '#7fa383', text: '#17352e', sub: '#57705f',
      cable: '#0f5a50', cableCore: '#ffb020', ghost: 'rgba(15,90,80,0.8)',
      good: '#128a4c', warn: '#b26a00', bad: '#d92d20', barBg: 'rgba(23,53,46,0.16)'
    };
  }
  var STREAM = [
    { color: '#12b5a5', shape: 'circle' },
    { color: '#ff8c42', shape: 'triangle' },
    { color: '#5b7a99', shape: 'square' },
    { color: '#3f8cff', shape: 'diamond' },
    { color: '#ff5a8a', shape: 'cross' }
  ];

  /* ---------- round generation ---------- */
  var NODE_SLOTS = [
    [0.24, 0.26], [0.76, 0.24], [0.5, 0.5], [0.24, 0.74], [0.76, 0.76],
    [0.5, 0.2], [0.18, 0.5], [0.82, 0.5], [0.5, 0.8], [0.36, 0.42], [0.64, 0.6]
  ];
  var NODE_NAMES = ['Atlas', 'Beacon', 'Cobalt', 'Delta', 'Ember', 'Fable', 'Garnet', 'Harbor'];
  function shuffled(rng, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function setupRepair() {
    var rng = rngFactory(seed + repair * 7919);
    var nCount = Math.min(2 + Math.floor((repair - 1) / 2), 5);
    var slots = shuffled(rng, NODE_SLOTS), picked = [], i, j;
    for (i = 0; i < slots.length && picked.length < nCount; i++) {
      var ok = true;
      for (j = 0; j < picked.length; j++) {
        if (Math.abs(slots[i][0] - picked[j][0]) < 0.3 && Math.abs(slots[i][1] - picked[j][1]) < 0.3) ok = false;
      }
      if (ok) picked.push(slots[i]);
    }
    while (picked.length < nCount) picked.push(slots[picked.length]);
    var names = shuffled(rng, NODE_NAMES);
    nodes = picked.map(function (s, k) {
      return { nx: s[0], ny: s[1], name: names[k], ping: 54 + rng() * 10, flash: 0, fed: 0 };
    });
    var eCount = Math.min(nCount + 1, 5);
    var sides = shuffled(rng, [0, 1, 2, 3, 0, 1, 2, 3]).slice(0, eCount);
    emitters = sides.map(function (side, k) {
      var along = 0.18 + rng() * 0.64, tilt = (rng() - 0.5) * 0.36;
      var nx, ny, ang;
      if (side === 0) { nx = 0; ny = along; ang = tilt; }
      else if (side === 1) { nx = 1; ny = along; ang = Math.PI + tilt; }
      else if (side === 2) { nx = along; ny = 0; ang = Math.PI / 2 + tilt; }
      else { nx = along; ny = 1; ang = -Math.PI / 2 + tilt; }
      return { nx: nx, ny: ny, side: side, ang: ang, timer: 0.25 + k * 0.22, stream: k % STREAM.length };
    });
    packets = []; cables = []; sparks = []; floaters = [];
    stable = 0; aim = null; kbCursor = null;
    updateHud();
  }
  function nodePos(n) { return { x: n.nx * W, y: n.ny * H }; }
  function emitterPos(e) { return { x: e.nx * W, y: e.ny * H }; }
  function packetSpeed() { return Math.min(245 + repair * 14, 430) * MODES[mode].speed; }
  function riseRate() { return Math.min(3.1 + repair * 0.38, 7.2) * MODES[mode].rise; }

  /* ---------- HUD / banners ---------- */
  function best() { return loadNum('best-' + mode); }
  function updateHud() {
    els.score.textContent = String(Math.round(score));
    els.best.textContent = String(Math.round(Math.max(best(), score)));
    els.repair.textContent = String(repair);
    els.cables.textContent = cables.length + '/' + maxCables();
    els.hudModeName.textContent = MODES[mode].label;
    els.hudModeSub.textContent = 'Repair ' + repair + ' · ' + nodes.length + ' connections' +
      (MODES[mode].lives > 1 ? ' · ' + '♥'.repeat(Math.max(0, lives)) : '');
    var need = MODES[mode].stable;
    els.stableBar.style.transform = 'scaleX(' + clamp(stable / need, 0, 1) + ')';
    canvas.setAttribute('aria-label',
      'Datacentre room, repair ' + repair + ', score ' + Math.round(score) + '. ' +
      nodes.map(function (n) { return n.name + ' ping ' + Math.round(n.ping); }).join(', ') +
      '. Place angled patch cables so packets bounce into every connection.');
  }
  function banner(text, ms) {
    els.banner.textContent = text;
    els.banner.classList.add('show');
    if (bannerT) clearTimeout(bannerT);
    bannerT = setTimeout(function () { els.banner.classList.remove('show'); }, ms || 1600);
  }
  function say(text) { els.live.textContent = text; }
  function floater(x, y, text, color) {
    floaters.push({ x: x, y: y, text: text, color: color, t: 0 });
  }
  function burst(x, y, color, n) {
    if (reduced) n = Math.min(n, 4);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, sp = 40 + Math.random() * 130;
      sparks.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0, life: 0.45 + Math.random() * 0.3, color: color });
    }
  }

  /* ---------- flow ---------- */
  function syncChrome() {
    var inGame = state !== 'menu';
    [els.btnUndo, els.btnPause, els.btnEnd].forEach(function (b) {
      b.classList.toggle('hidden', !inGame);
    });
  }
  function showStart() {
    state = 'menu';
    syncChrome();
    els.play.classList.add('hidden');
    els.overlay.classList.add('hidden');
    els.start.classList.remove('hidden');
    refreshStart();
  }
  function refreshStart() {
    var btns = document.querySelectorAll('[data-mode]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-mode') === mode ? 'true' : 'false');
    }
    var b = best(), r = loadNum('repairs-' + mode);
    els.record.textContent = b > 0
      ? MODES[mode].label + ' best: ' + Math.round(b) + ' points · ' + r + ' repair' + (r === 1 ? '' : 's') + ' in one shift'
      : 'No shift on record yet — the servers are waiting.';
    updateSoundBtn();
  }
  function start(m, s) {
    if (m && MODES[m]) { mode = m; save('mode', mode); }
    seed = (typeof s === 'number' ? s : Math.floor(Math.random() * 1e9)) >>> 0;
    score = 0; repair = 1; repairsDone = 0; delivered = 0; elapsed = 0;
    lives = MODES[mode].lives; chain = 0; shake = 0;
    els.start.classList.add('hidden');
    els.overlay.classList.add('hidden');
    els.play.classList.remove('hidden');
    resize();
    setupRepair();
    state = 'playing';
    syncChrome();
    banner('Repair 1 — pings under 50!', 2200);
    say('Shift started. Repair 1 with ' + nodes.length + ' connections. Place patch cables in the packet streams.');
    updateHud();
  }
  function pause() {
    if (state !== 'playing' && state !== 'between') return;
    state = 'paused';
    showPanel('Paused', 'The packets are holding still.\nScore ' + Math.round(score) + ' · repair ' + repair + ' · ' + delivered + ' packets delivered.',
      'Resume', 'Restart shift', 'Main menu');
  }
  function resume() {
    if (state !== 'paused') return;
    els.overlay.classList.add('hidden');
    state = 'playing';
  }
  function showPanel(eyebrow, text, primary, secondary, tertiary) {
    els.ovTitle.textContent = eyebrow;
    els.ovText.textContent = text;
    els.ovPrimary.textContent = primary;
    els.ovSecondary.textContent = secondary;
    els.ovTertiary.textContent = tertiary;
    els.overlay.classList.remove('hidden');
    els.ovPrimary.focus();
  }
  function gameOver(reason) {
    state = 'over';
    sfx('over');
    if (!reduced) shake = 10;
    var isBest = score > best();
    if (isBest || load('best-' + mode, null) === null) save('best-' + mode, Math.round(Math.max(score, best())));
    if (repairsDone > loadNum('repairs-' + mode)) save('repairs-' + mode, repairsDone);
    save('games', loadNum('games') + 1);
    showPanel('Datacentre offline',
      reason + '\n\nScore ' + Math.round(score) + (isBest ? ' — new ' + MODES[mode].label + ' best!' : ' · best ' + Math.round(best())) +
      '\nRepairs finished: ' + repairsDone + ' · packets delivered: ' + delivered,
      'Play again', 'Change mode', 'Main menu');
    say('Game over. ' + reason + ' Score ' + Math.round(score) + '.');
    updateHud();
  }
  function repairDone() {
    repairsDone++;
    var bonus = Math.round((150 + repair * 25) * MODES[mode].mul);
    score += bonus;
    sfx('repair');
    banner('Repair ' + repair + ' complete! +' + bonus, 1800);
    say('Repair ' + repair + ' complete. Bonus ' + bonus + ' points.');
    nodes.forEach(function (n) { var p = nodePos(n); burst(p.x, p.y, '#2fbf71', 16); });
    state = 'between'; betweenT = 1.5;
    updateHud();
  }
  function fault(node) {
    lives--;
    sfx('fault');
    if (!reduced) shake = 8;
    var p = nodePos(node);
    burst(p.x, p.y, '#ff5a4e', 22);
    if (lives > 0) {
      node.ping = 42; stable = 0;
      banner(node.name + ' dropped! Integrity ' + lives + ' left', 2000);
      say(node.name + ' timed out. ' + lives + ' integrity left; its ping was reset.');
      updateHud();
    } else {
      gameOver(node.name + ' hit 100 ms and the whole datacentre went offline on repair ' + repair + '.');
    }
  }

  /* ---------- cables ---------- */
  function segEnds(c) {
    var hl = cableLen() / 2, dx = Math.cos(c.angle) * hl, dy = Math.sin(c.angle) * hl;
    return { x1: c.x - dx, y1: c.y - dy, x2: c.x + dx, y2: c.y + dy };
  }
  function placementError(x, y) {
    var m = 26 * unit();
    if (x < m || x > W - m || y < m || y > H - m) return 'Too close to the wall — place the cable inside the room.';
    for (var i = 0; i < nodes.length; i++) {
      var p = nodePos(nodes[i]);
      if (dist(x, y, p.x, p.y) < nodeR() + 16 * unit()) return 'Too close to ' + nodes[i].name + ' — bounce packets in from a stream.';
    }
    return null;
  }
  function placeCable(x, y, angle) {
    if (state !== 'playing') return false;
    var err = placementError(x, y);
    if (err) { sfx('bad'); banner(err, 1500); say(err); return false; }
    var recycled = false;
    if (cables.length >= maxCables()) { cables.shift(); recycled = true; }
    cables.push({ x: x, y: y, angle: angle, born: elapsed });
    aimAngle = angle;
    sfx(recycled ? 'recycle' : 'place');
    if (recycled) { banner('Oldest cable recycled', 1200); say('Cable placed; your oldest cable was recycled.'); }
    else say('Cable placed. ' + cables.length + ' of ' + maxCables() + ' cables used.');
    updateHud();
    return true;
  }
  function undoCable() {
    if (state !== 'playing' || !cables.length) return false;
    cables.pop(); sfx('recycle'); say('Newest cable removed.');
    updateHud();
    return true;
  }
  /* Angle for a mirror at (x,y) that sends direction `incoming` toward (tx,ty). */
  function mirrorAngle(x, y, incoming, tx, ty) {
    var ox = tx - x, oy = ty - y, ol = Math.sqrt(ox * ox + oy * oy) || 1;
    ox /= ol; oy /= ol;
    var nx = Math.cos(incoming) - ox, ny = Math.sin(incoming) - oy;
    if (Math.abs(nx) < 1e-6 && Math.abs(ny) < 1e-6) return incoming + Math.PI / 2;
    return Math.atan2(ny, nx) + Math.PI / 2;
  }

  /* ---------- simulation ---------- */
  function spawn(e) {
    var p = emitterPos(e), sp = packetSpeed();
    var surge = Math.random() < 0.06;
    packets.push({
      x: p.x + Math.cos(e.ang) * 14, y: p.y + Math.sin(e.ang) * 14,
      vx: Math.cos(e.ang) * sp, vy: Math.sin(e.ang) * sp,
      stream: e.stream, surge: surge, r: (surge ? 10 : 8) * unit(),
      cool: 0, trail: []
    });
  }
  function reflect(p, c) {
    var nx = -Math.sin(c.angle), ny = Math.cos(c.angle);
    var dot = p.vx * nx + p.vy * ny;
    if (Math.abs(dot) < 1) return false;
    p.vx -= 2 * dot * nx; p.vy -= 2 * dot * ny;
    /* push the packet out of the cable so it cannot stick */
    var s = segEnds(c);
    var dx = s.x2 - s.x1, dy = s.y2 - s.y1, len2 = dx * dx + dy * dy;
    var t = clamp(((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2, 0, 1);
    var qx = s.x1 + dx * t, qy = s.y1 + dy * t;
    var push = (p.r + 5 * unit()) - dist(p.x, p.y, qx, qy);
    if (push > 0) {
      var sign = (p.vx * nx + p.vy * ny) >= 0 ? 1 : -1;
      p.x += nx * sign * push; p.y += ny * sign * push;
    }
    p.cool = 0.12;
    return true;
  }
  function pointSegDist(px, py, s) {
    var dx = s.x2 - s.x1, dy = s.y2 - s.y1, len2 = dx * dx + dy * dy;
    var t = len2 ? clamp(((px - s.x1) * dx + (py - s.y1) * dy) / len2, 0, 1) : 0;
    return dist(px, py, s.x1 + dx * t, s.y1 + dy * t);
  }
  function deliver(p, node) {
    delivered++; chain++; chainT = 2.5;
    var drop = p.surge ? 40 : 20;
    node.ping = Math.max(0, node.ping - drop);
    node.flash = 0.35; node.fed++;
    var pts = Math.round((p.surge ? 25 : 10) * MODES[mode].mul);
    score += pts;
    var pos = nodePos(node);
    floater(pos.x, pos.y - nodeR() - 14 * unit(), '+' + pts, p.surge ? '#ffb020' : '#2fbf71');
    burst(pos.x, pos.y, p.surge ? '#ffb020' : STREAM[p.stream].color, p.surge ? 18 : 9);
    sfx(p.surge ? 'surge' : 'deliver');
    if (node.ping < 50 && nodes.every(function (n) { return n.ping < 50; })) {
      say('All connections under 50. Keep them there until the Stable bar fills.');
    }
    updateHud();
  }
  function step(dt) {
    elapsed += dt;
    if (chainT > 0) { chainT -= dt; if (chainT <= 0) chain = 0; }
    var i, j;
    for (i = sparks.length - 1; i >= 0; i--) {
      var sp = sparks[i]; sp.t += dt; sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.vy += 160 * dt;
      if (sp.t > sp.life) sparks.splice(i, 1);
    }
    for (i = floaters.length - 1; i >= 0; i--) {
      floaters[i].t += dt; floaters[i].y -= 34 * dt;
      if (floaters[i].t > 0.9) floaters.splice(i, 1);
    }
    if (state === 'between') {
      betweenT -= dt;
      if (betweenT <= 0) {
        repair++; setupRepair(); state = 'playing';
        banner('Repair ' + repair + ' — ' + nodes.length + ' connections', 2000);
        say('Repair ' + repair + ' started with ' + nodes.length + ' connections and ' + maxCables() + ' cables.');
      }
      return;
    }
    if (state !== 'playing') return;

    for (i = 0; i < emitters.length; i++) {
      emitters[i].timer -= dt;
      if (emitters[i].timer <= 0) {
        spawn(emitters[i]);
        emitters[i].timer = 0.68 * MODES[mode].spawn * (0.9 + Math.random() * 0.25);
      }
    }
    /* packets, sub-stepped so fast ones cannot tunnel through cables */
    for (i = packets.length - 1; i >= 0; i--) {
      var p = packets[i];
      if (p.cool > 0) p.cool -= dt;
      var steps = 3, sdt = dt / steps, gone = false;
      for (var s = 0; s < steps && !gone; s++) {
        p.x += p.vx * sdt; p.y += p.vy * sdt;
        if (p.cool <= 0) {
          for (j = 0; j < cables.length; j++) {
            if (pointSegDist(p.x, p.y, segEnds(cables[j])) < p.r + 4 * unit()) {
              if (reflect(p, cables[j])) { sfx('bounce'); burst(p.x, p.y, STREAM[p.stream].color, 3); }
              break;
            }
          }
        }
        for (j = 0; j < nodes.length; j++) {
          var np = nodePos(nodes[j]);
          if (dist(p.x, p.y, np.x, np.y) < nodeR()) { deliver(p, nodes[j]); gone = true; break; }
        }
      }
      if (!reduced) {
        p.trail.push({ x: p.x, y: p.y });
        if (p.trail.length > 7) p.trail.shift();
      }
      if (gone || p.x < -40 || p.x > W + 40 || p.y < -40 || p.y > H + 40) packets.splice(i, 1);
    }
    /* ping pressure */
    var rise = riseRate() * dt, worst = null;
    for (i = 0; i < nodes.length; i++) {
      nodes[i].ping += rise;
      if (nodes[i].flash > 0) nodes[i].flash -= dt;
      if (nodes[i].ping >= 100 && !worst) worst = nodes[i];
    }
    if (worst) { fault(worst); return; }
    if (nodes.every(function (n) { return n.ping < 50; })) {
      stable += dt;
      if (stable >= MODES[mode].stable) { repairDone(); return; }
    } else {
      stable = Math.max(0, stable - dt * 0.5);
    }
    updateHud();
  }

  /* ---------- drawing ---------- */
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawShape(shape, x, y, r, color) {
    ctx.fillStyle = color; ctx.strokeStyle = color;
    ctx.beginPath();
    if (shape === 'circle') { ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
    else if (shape === 'triangle') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); ctx.closePath(); ctx.fill(); }
    else if (shape === 'square') { ctx.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); ctx.fill(); }
    else if (shape === 'diamond') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill(); }
    else { ctx.lineWidth = r * 0.55; ctx.lineCap = 'round'; ctx.moveTo(x - r * 0.8, y); ctx.lineTo(x + r * 0.8, y); ctx.moveTo(x, y - r * 0.8); ctx.lineTo(x, y + r * 0.8); ctx.stroke(); }
  }
  function drawCable(c, pal, ghost) {
    var s = segEnds(c), u = unit();
    ctx.lineCap = 'round';
    if (ghost) ctx.setLineDash([8 * u, 6 * u]);
    ctx.strokeStyle = ghost ? pal.ghost : pal.cable;
    ctx.lineWidth = 11 * u;
    ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = pal.cableCore; ctx.lineWidth = 4.5 * u;
    ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    [ [s.x1, s.y1], [s.x2, s.y2] ].forEach(function (e) {
      ctx.fillStyle = pal.cableCore;
      ctx.beginPath(); ctx.arc(e[0], e[1], 6.5 * u, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = pal.floor;
      ctx.beginPath(); ctx.arc(e[0], e[1], 2.6 * u, 0, Math.PI * 2); ctx.fill();
    });
  }
  /* Dashed preview: where packets that are about to hit the ghost cable will go. */
  function drawGuides(c, pal) {
    var s = segEnds(c), hits = [], i;
    for (i = 0; i < packets.length; i++) {
      var p = packets[i];
      var dx = s.x2 - s.x1, dy = s.y2 - s.y1;
      var den = p.vx * dy - p.vy * dx;
      if (Math.abs(den) < 1e-6) continue;
      var t = ((s.x1 - p.x) * dy - (s.y1 - p.y) * dx) / den;
      var u = ((s.x1 - p.x) * p.vy - (s.y1 - p.y) * p.vx) / den;
      if (t > 0 && u >= 0 && u <= 1) hits.push({ t: t, p: p, hx: p.x + p.vx * t, hy: p.y + p.vy * t });
    }
    hits.sort(function (a, b) { return a.t - b.t; });
    var nx = -Math.sin(c.angle), ny = Math.cos(c.angle), u2 = unit();
    for (i = 0; i < Math.min(hits.length, 3); i++) {
      var h = hits[i], dot = h.p.vx * nx + h.p.vy * ny;
      var rx = h.p.vx - 2 * dot * nx, ry = h.p.vy - 2 * dot * ny;
      var rl = Math.sqrt(rx * rx + ry * ry) || 1;
      ctx.strokeStyle = STREAM[h.p.stream].color;
      ctx.lineWidth = 2.5 * u2; ctx.setLineDash([7 * u2, 6 * u2]); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(h.hx, h.hy);
      ctx.lineTo(h.hx + (rx / rl) * 280 * u2, h.hy + (ry / rl) * 280 * u2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(h.hx, h.hy, 5 * u2, 0, Math.PI * 2);
      ctx.fillStyle = STREAM[h.p.stream].color; ctx.fill();
    }
  }
  function pingColor(pal, ping) { return ping < 50 ? pal.good : (ping < 78 ? pal.warn : pal.bad); }
  function draw() {
    var pal = palette(), u = unit(), i;
    ctx.setTransform(view.dpr || 1, 0, 0, view.dpr || 1, 0, 0);
    ctx.fillStyle = pal.floorEdge;
    ctx.fillRect(0, 0, view.cw, view.ch);
    ctx.translate(view.ox, view.oy);
    ctx.scale(view.scale, view.scale);
    if (shake > 0) { ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake); shake *= 0.86; if (shake < 0.4) shake = 0; }
    /* floor */
    ctx.fillStyle = pal.floor;
    roundRect(0, 0, W, H, 18 * u); ctx.fill();
    /* checker floor tiles */
    ctx.fillStyle = pal.tile;
    for (var tx = 0; tx < 12; tx++) for (var ty = 0; ty < 8; ty++)
      if ((tx + ty) % 2 === 0) ctx.fillRect((W / 12) * tx, (H / 8) * ty, W / 12, H / 8);
    ctx.strokeStyle = pal.grid; ctx.lineWidth = 1;
    ctx.beginPath();
    for (i = 1; i < 12; i++) { ctx.moveTo((W / 12) * i, 0); ctx.lineTo((W / 12) * i, H); }
    for (i = 1; i < 8; i++) { ctx.moveTo(0, (H / 8) * i); ctx.lineTo(W, (H / 8) * i); }
    ctx.stroke();
    /* decorative racks in the corners */
    ctx.fillStyle = pal.rack; ctx.strokeStyle = pal.rackLine;
    [[14, 108 * u], [W - 74 * u, 108 * u], [14, H - 94 * u], [W - 74 * u, H - 94 * u]].forEach(function (pos) {
      roundRect(pos[0], pos[1], 60 * u, 80 * u, 8 * u); ctx.fill(); ctx.stroke();
      for (var r = 0; r < 4; r++) {
        ctx.fillStyle = STREAM[r % STREAM.length].color;
        roundRect(pos[0] + 9 * u, pos[1] + (10 + r * 17) * u, 42 * u, 7 * u, 3.5 * u); ctx.fill();
        ctx.fillStyle = pal.dark ? '#0d2b2b' : '#17352e';
        ctx.beginPath(); ctx.arc(pos[0] + 45 * u, pos[1] + (13.5 + r * 17) * u, 2.2 * u, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = pal.rackLine;
        for (var v = 0; v < 3; v++) ctx.fillRect(pos[0] + (13 + v * 7) * u, pos[1] + (12 + r * 17) * u, 4 * u, 3 * u);
      }
      ctx.fillStyle = pal.rack;
    });
    /* stream guides */
    emitters.forEach(function (e) {
      var p = emitterPos(e);
      ctx.strokeStyle = STREAM[e.stream].color;
      ctx.globalAlpha = 0.16; ctx.lineWidth = 3 * u; ctx.setLineDash([4 * u, 10 * u]);
      ctx.beginPath(); ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + Math.cos(e.ang) * (W + H), p.y + Math.sin(e.ang) * (W + H)); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      /* emitter port */
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(e.ang);
      ctx.fillStyle = pal.rack; ctx.strokeStyle = STREAM[e.stream].color; ctx.lineWidth = 2.5 * u;
      roundRect(-6 * u, -16 * u, 22 * u, 32 * u, 6 * u); ctx.fill(); ctx.stroke();
      ctx.restore();
      drawShape(STREAM[e.stream].shape, p.x + Math.cos(e.ang) * 30 * u, p.y + Math.sin(e.ang) * 30 * u, 6 * u, STREAM[e.stream].color);
    });
    /* cables (oldest pulses when the next placement would recycle it) */
    cables.forEach(function (c, idx) {
      if (idx === 0 && cables.length >= maxCables() && state === 'playing') {
        var s = segEnds(c);
        ctx.strokeStyle = pal.warn; ctx.lineWidth = 3 * u;
        ctx.setLineDash([6 * u, 6 * u]); ctx.lineDashOffset = reduced ? 0 : -elapsed * 30;
        ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
        ctx.setLineDash([]); ctx.lineDashOffset = 0;
      }
      drawCable(c, pal, false);
    });
    /* packets */
    packets.forEach(function (p) {
      if (!reduced && p.trail.length > 1) {
        ctx.strokeStyle = p.surge ? '#ffb020' : STREAM[p.stream].color;
        ctx.globalAlpha = 0.3; ctx.lineWidth = 3 * u; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(p.trail[0].x, p.trail[0].y);
        p.trail.forEach(function (t) { ctx.lineTo(t.x, t.y); }); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (p.surge) {
        ctx.fillStyle = '#ffb020';
        ctx.beginPath();
        for (var k = 0; k < 10; k++) {
          var a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? p.r * 0.55 : p.r * 1.25;
          var px = p.x + Math.cos(a) * rr, py = p.y + Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.fill();
      } else {
        drawShape(STREAM[p.stream].shape, p.x, p.y, p.r, STREAM[p.stream].color);
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath(); ctx.arc(p.x - p.r * 0.25, p.y - p.r * 0.25, p.r * 0.28, 0, Math.PI * 2); ctx.fill();
      }
    });
    /* connections */
    nodes.forEach(function (n) {
      var p = nodePos(n), r = nodeR(), col = pingColor(pal, n.ping);
      if (n.flash > 0) {
        ctx.strokeStyle = col; ctx.globalAlpha = n.flash * 1.6; ctx.lineWidth = 3 * u;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + (0.35 - n.flash) * 46 * u, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      /* server stack */
      ctx.fillStyle = pal.rack; ctx.strokeStyle = col; ctx.lineWidth = 3 * u;
      roundRect(p.x - r * 0.78, p.y - r * 0.92, r * 1.56, r * 1.84, 9 * u); ctx.fill(); ctx.stroke();
      for (var k = 0; k < 3; k++) {
        ctx.fillStyle = k === 0 ? col : pal.rackLine;
        roundRect(p.x - r * 0.55, p.y - r * 0.68 + k * r * 0.5, r * 1.1, r * 0.3, 4 * u); ctx.fill();
      }
      /* status ring: fill = ping, with a tick at the 50 target */
      ctx.strokeStyle = pal.barBg; ctx.lineWidth = 6 * u; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(p.x, p.y, r + 9 * u, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = col;
      ctx.beginPath(); ctx.arc(p.x, p.y, r + 9 * u, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(n.ping / 100, 0, 1)); ctx.stroke();
      ctx.strokeStyle = pal.text; ctx.lineWidth = 2.5 * u;
      ctx.beginPath();
      ctx.moveTo(p.x + Math.cos(0) * (r + 4 * u), p.y + Math.sin(0) * (r + 4 * u));
      ctx.lineTo(p.x + Math.cos(0) * (r + 14 * u), p.y + Math.sin(0) * (r + 14 * u)); ctx.stroke();
      /* danger stripes + bang (never colour alone) */
      if (n.ping >= 78) {
        ctx.fillStyle = col;
        ctx.font = '900 ' + Math.round(26 * u) + 'px system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('!', p.x + r * 0.95, p.y - r * 0.95);
      }
      ctx.fillStyle = pal.text;
      ctx.font = '800 ' + Math.round(17 * u) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(n.ping)), p.x, p.y + r + 26 * u);
      ctx.fillStyle = pal.sub;
      ctx.font = '700 ' + Math.round(13 * u) + 'px system-ui, sans-serif';
      ctx.fillText(n.name, p.x, p.y + r + 44 * u);
    });
    /* aim preview + keyboard cursor */
    var ghost = aim || (kbCursor ? { x: kbCursor.x, y: kbCursor.y, angle: aimAngle } : null);
    if (ghost && state === 'playing') {
      drawGuides(ghost, pal);
      drawCable(ghost, pal, true);
      ctx.strokeStyle = pal.ghost; ctx.lineWidth = 2 * u;
      ctx.beginPath(); ctx.arc(ghost.x, ghost.y, 5 * u, 0, Math.PI * 2); ctx.stroke();
    }
    /* sparks + floaters */
    sparks.forEach(function (s) {
      ctx.globalAlpha = 1 - s.t / s.life; ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(s.x, s.y, 3.2 * u, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
    floaters.forEach(function (f) {
      ctx.globalAlpha = 1 - f.t / 0.9; ctx.fillStyle = f.color;
      ctx.font = '900 ' + Math.round(19 * u) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(f.text, f.x, f.y);
    });
    ctx.globalAlpha = 1;
  }

  /* ---------- main loop ---------- */
  var lastT = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    if (!lastT) lastT = t;
    var dt = Math.min((t - lastT) / 1000, 0.05);
    lastT = t;
    if (state === 'playing' || state === 'between' || state === 'over') step(dt);
    if (state !== 'menu') draw();
  }
  requestAnimationFrame(frame);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state === 'playing') pause();
  });
  window.addEventListener('pewplay-theme', function () { if (state !== 'menu') draw(); });

  /* ---------- input ---------- */
  function toLogical(ev) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left - view.ox) / view.scale,
      y: (ev.clientY - rect.top - view.oy) / view.scale
    };
  }
  canvas.addEventListener('pointerdown', function (ev) {
    if (state !== 'playing') return;
    ev.preventDefault();
    try { canvas.setPointerCapture(ev.pointerId); } catch (err) {}
    var p = toLogical(ev);
    kbCursor = null;
    aim = { x: clamp(p.x, 0, W), y: clamp(p.y, 0, H), angle: aimAngle, dragging: true };
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (state !== 'playing') return;
    var p = toLogical(ev);
    if (aim && aim.dragging) {
      var dx = p.x - aim.x, dy = p.y - aim.y;
      if (Math.sqrt(dx * dx + dy * dy) > 16 * unit()) aim.angle = Math.atan2(dy, dx);
    } else if (ev.pointerType === 'mouse') {
      aim = { x: clamp(p.x, 0, W), y: clamp(p.y, 0, H), angle: aimAngle, dragging: false };
    }
  });
  function endPointer(ev) {
    if (!aim || !aim.dragging) return;
    var c = aim; aim = null;
    placeCable(c.x, c.y, c.angle);
    if (ev.pointerType === 'mouse') aim = { x: c.x, y: c.y, angle: aimAngle, dragging: false };
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', function () { aim = null; });
  canvas.addEventListener('pointerleave', function () { if (aim && !aim.dragging) aim = null; });
  canvas.addEventListener('wheel', function (ev) {
    if (state !== 'playing') return;
    ev.preventDefault();
    aimAngle += (ev.deltaY > 0 ? 1 : -1) * Math.PI / 24;
    if (aim) aim.angle = aimAngle;
  }, { passive: false });
  canvas.addEventListener('contextmenu', function (ev) { ev.preventDefault(); undoCable(); });

  document.addEventListener('keydown', function (ev) {
    var k = ev.key;
    if (k === 'm' || k === 'M') { toggleMute(); return; }
    if (state === 'menu') {
      if (k === 'Enter' || k === ' ') { ev.preventDefault(); start(); }
      return;
    }
    if (state === 'paused') {
      if (k === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no resume */
      if (k === 'Escape' || k === 'p' || k === 'P') { ev.preventDefault(); resume(); }
      return;
    }
    if (state !== 'playing') return;
    if (k === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no pause */
    if (k === 'Escape' || k === 'p' || k === 'P') { ev.preventDefault(); pause(); return; }
    if (k === 'x' || k === 'X' || k === 'Backspace') { ev.preventDefault(); undoCable(); return; }
    if (k === 'q' || k === 'Q' || k === 'e' || k === 'E') {
      ev.preventDefault();
      aimAngle += (k.toLowerCase() === 'e' ? 1 : -1) * (ev.shiftKey ? Math.PI / 72 : Math.PI / 24);
      if (aim) aim.angle = aimAngle;
      if (!kbCursor && !aim) kbCursor = { x: W / 2, y: H / 2 };
      return;
    }
    var stepPx = (ev.shiftKey ? 7 : 26) * unit();
    var moved = true;
    if (!kbCursor) kbCursor = { x: W / 2, y: H / 2 };
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') kbCursor.x -= stepPx;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') kbCursor.x += stepPx;
    else if (k === 'ArrowUp' || k === 'w' || k === 'W') kbCursor.y -= stepPx;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') kbCursor.y += stepPx;
    else moved = false;
    if (moved) {
      ev.preventDefault(); aim = null;
      kbCursor.x = clamp(kbCursor.x, 0, W); kbCursor.y = clamp(kbCursor.y, 0, H);
      return;
    }
    if (k === ' ' || k === 'Enter') {
      ev.preventDefault();
      if (kbCursor) placeCable(kbCursor.x, kbCursor.y, aimAngle);
    }
  });

  /* ---------- buttons ---------- */
  function blurBtn(b) { if (b && b.blur) b.blur(); }
  function updateSoundBtn() {
    els.btnSound.setAttribute('aria-pressed', muted ? 'false' : 'true');
    els.btnSound.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleMute() {
    muted = !muted; save('muted', muted ? '1' : '0'); updateSoundBtn();
    say(muted ? 'Sound off.' : 'Sound on.');
  }
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.getAttribute('data-mode'); save('mode', mode); refreshStart(); blurBtn(b);
    });
  });
  els.btnPlay.addEventListener('click', function () { blurBtn(els.btnPlay); start(); });
  els.btnPause.addEventListener('click', function () { blurBtn(els.btnPause); pause(); });
  els.btnSound.addEventListener('click', function () { blurBtn(els.btnSound); toggleMute(); });
  els.btnUndo.addEventListener('click', function () { blurBtn(els.btnUndo); undoCable(); });
  els.btnEnd.addEventListener('click', function () {
    blurBtn(els.btnEnd);
    if (state === 'playing' || state === 'between') gameOver('You called the shift early on repair ' + repair + '.');
  });
  els.ovPrimary.addEventListener('click', function () {
    blurBtn(els.ovPrimary);
    if (state === 'paused') resume();
    else if (state === 'over') start();
  });
  els.ovSecondary.addEventListener('click', function () {
    blurBtn(els.ovSecondary);
    if (state === 'paused') start();
    else if (state === 'over') showStart();
  });
  els.ovTertiary.addEventListener('click', function () { blurBtn(els.ovTertiary); showStart(); });


  /* fullscreen: red button in-game, also in the menu. Safari iPhone has no
     element fullscreen: button hidden; a refused request hides it too. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { els.btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) els.btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', function () { syncFs(); setTimeout(resize, 60); });
  document.addEventListener('webkitfullscreenchange', function () { syncFs(); setTimeout(resize, 60); });
  els.btnFs.addEventListener('click', function () {
    blurBtn(els.btnFs);
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { els.btnFs.classList.add('hidden'); });
    } catch (err) { els.btnFs.classList.add('hidden'); }
  });

  /* ---------- test / screenshot hooks ---------- */
  function arrange() {
    /* Deterministic, photogenic scene: one solved cable per connection,
       placed in a stream and angled to bounce packets straight home. */
    cables = []; packets = [];
    nodes.forEach(function (n, i) {
      var e = emitters[i % emitters.length];
      var ep = emitterPos(e), np = nodePos(n);
      var t = 0.34 + (i % 3) * 0.1;
      var cx = ep.x + Math.cos(e.ang) * (W + H) * 0.32 * t + (np.x - ep.x) * 0.12;
      var cy = ep.y + Math.sin(e.ang) * (W + H) * 0.32 * t + (np.y - ep.y) * 0.12;
      cx = clamp(cx, 90 * unit(), W - 90 * unit());
      cy = clamp(cy, 90 * unit(), H - 90 * unit());
      if (!placementError(cx, cy)) {
        cables.push({ x: cx, y: cy, angle: mirrorAngle(cx, cy, e.ang, np.x, np.y), born: elapsed });
      }
      n.ping = 34 + i * 9;
    });
    emitters.forEach(function (e, i) {
      for (var k = 0; k < 3; k++) {
        spawn(e);
        var p = packets[packets.length - 1];
        var d = (0.16 + k * 0.17 + i * 0.05) * Math.min(W, H);
        p.x += Math.cos(e.ang) * d; p.y += Math.sin(e.ang) * d;
        p.surge = (i === 0 && k === 1);
        if (p.surge) p.r = 10 * unit();
      }
      e.timer = 0.5;
    });
    stable = MODES[mode].stable * 0.55;
    updateHud();
  }
  window.DatacentreSimulator = {
    start: start,
    arrange: arrange,
    place: placeCable,
    undo: undoCable,
    pause: pause,
    resume: resume,
    mirrorAngle: mirrorAngle,
    setPing: function (i, v) { if (nodes[i]) nodes[i].ping = v; },
    setStable: function (v) { stable = v; },
    state: function () {
      return {
        state: state, mode: mode, score: Math.round(score), repair: repair,
        repairsDone: repairsDone, delivered: delivered, lives: lives,
        cables: cables.length, maxCables: maxCables(), packets: packets.length,
        stable: stable, stableNeed: MODES[mode].stable,
        nodes: nodes.map(function (n) { var p = nodePos(n); return { name: n.name, ping: n.ping, x: p.x, y: p.y, fed: n.fed }; }),
        emitters: emitters.map(function (e) { var p = emitterPos(e); return { x: p.x, y: p.y, ang: e.ang }; }),
        cableList: cables.map(function (c) { return { x: c.x, y: c.y, angle: c.angle }; }),
        W: W, H: H
      };
    }
  };

  resize();
  showStart();
})();
