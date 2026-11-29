/* SMARS Control Hub — frontend (vanilla JS, build addımı yoxdur) */
'use strict';
(() => {
  // ================================================================ helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const initials = (name) => (String(name || '?').replace(/[^A-Za-z0-9ƏəÖöÜüĞğÇçŞşİı ]/g, ' ').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || '?').toUpperCase();

  function ago(ts) {
    if (!ts) return '—';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return s + ' san əvvəl';
    if (s < 3600) return Math.round(s / 60) + ' dəq əvvəl';
    if (s < 86400) return Math.round(s / 3600) + ' saat əvvəl';
    return Math.round(s / 86400) + ' gün əvvəl';
  }
  function dur(ts) {
    if (!ts) return '—';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h} saat ${m} dəq` : m ? `${m} dəq` : `${s} san`;
  }

  function toast(msg, level) {
    const el = document.createElement('div');
    el.className = 'toast ' + (level || '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  const MODES_FALLBACK = [
    { id: 0, key: 'manual', name: 'Əl idarəsi' },
    { id: 1, key: 'obstacle', name: 'Maneədən qaçma' },
    { id: 2, key: 'line', name: 'Line following' },
    { id: 3, key: 'arena', name: 'Arena (kub çıxar)' },
    { id: 4, key: 'dock', name: 'Şarja qayıt' },
  ];
  const MODE_DESC = {
    manual: 'D-pad və klaviatura ilə birbaşa sürmə. Həmişə açıqdır — robotu dayandırmaq üçün lazımdır.',
    obstacle: 'Ultrasəs sensoru ilə qarşıdakı maneələrdən avtomatik yayınma.',
    line: 'IR sensorlarla qara xətt üzrə hərəkət.',
    arena: 'Arenadakı kubları kənara itələmək (sumo/kürək rejimi).',
    dock: 'Xətt və T üzrə şarj stansiyasına qayıdır, 180° dönüb arxası ilə oturur və şarj olunur (IR sensorlar + şarj quyruğu lazımdır).',
  };
  const MODULES = [
    { key: 'distance', name: 'Ultrasəs məsafə', desc: 'HC-SR04 məsafə göstəricisi' },
    { key: 'ir', name: 'IR sensorlar', desc: 'Xətt sensorlarının canlı dəyərləri' },
    { key: 'servo', name: 'Servo / qısqac', desc: 'Gripper və elbow servoları (söndürüləndə serverdə də bloklanır)' },
    { key: 'esp', name: 'ESP32 sağlamlığı', desc: 'Çipin temperaturu, gərginlik düşməsi (brownout), son başlama səbəbi' },
    { key: 'laser', name: 'Lazer', desc: 'Lazerin YANDIR / SÖNDÜR düyməsi (yalnız robotda lazer varsa görünür)' },
    { key: 'settings', name: 'Robot ayarları', desc: 'Robotun öz parametrləri paneli' },
    { key: 'battery', name: 'Batareya / şarj', desc: 'Faiz, gərginlik və şarj vəziyyəti (robot “bat” göndərirsə)' },
  ];
  const PRESETS = {
    all: { label: 'Hamısı açıq', modes: { obstacle: true, line: true, arena: true, dock: true }, modules: { ir: true, distance: true, servo: true, laser: true, esp: true, settings: true, battery: true } },
    manual: { label: 'Yalnız əl idarəsi', modes: { obstacle: false, line: false, arena: false, dock: false }, modules: { ir: false, distance: true, servo: false, laser: true, esp: true, settings: true, battery: true } },
    dozer: { label: 'Kürək + HC-SR04', modes: { obstacle: true, line: false, arena: true, dock: false }, modules: { ir: false, distance: true, servo: false, laser: true, esp: true, settings: true, battery: true } },
    line: { label: 'Line follower', modes: { obstacle: false, line: true, arena: false, dock: true }, modules: { ir: true, distance: false, servo: false, laser: true, esp: true, settings: true, battery: true } },
  };
  const COLORS = ['#00e5ff', '#39ff14', '#ffcc00', '#ff9f00', '#ff2244', '#b44fff', '#4d8dff', '#ff5fd2', '#e8f6fa'];

  // sensorlara görə rejimlər (server.js capsAllowMode ilə eyni). caps yoxdursa (köhnə firmware) hamısı açıqdır
  function capsAllow(caps, key) {
    if (!caps) return true;
    switch (key) {
      case 'obstacle': return !!caps.us;
      case 'line': return caps.ir > 0;
      case 'arena': return caps.ir > 0 && !!caps.us;
      case 'dock': return caps.ir > 0 && !!caps.dock;
      default: return true;
    }
  }
  const CAPS_WHY = { obstacle: 'HC-SR04 yoxdur', line: 'IR sensor yoxdur', arena: 'IR sensor və ya HC-SR04 yoxdur', dock: 'IR sensor və ya şarj quyruğu yoxdur' };
  function capsChips(c) {
    if (!c) return '<span class="chip muted">sensorlar bilinmir</span>';
    const out = [];
    if (c.ir > 0) out.push(`IR ×${c.ir}`);
    if (c.us) out.push('HC-SR04');
    if (c.shovel) out.push('Kürək');
    if (c.servo) out.push('Servo qolu');
    if (c.laser) out.push('Lazer');
    if (c.battery) out.push('Batareya');
    if (c.dock) out.push('Şarj quyruğu');
    return out.map((x) => `<span class="chip cap">${esc(x)}</span>`).join('') || '<span class="chip muted">sensor yoxdur</span>';
  }

  // ================================================================ Hub (WebSocket client)
  // Siyahı hamıya açıqdır (giriş yoxdur). Robotu idarə etmək üçün onun kilidi açılmalıdır:
  // parolu robot özü yoxlayır, server 12 saatlıq token verir (localStorage / sessionStorage).
  const TOK_KEY = 'smarsTok';
  const tokStore = (remember) => { try { return remember ? localStorage : sessionStorage; } catch (_) { return null; } };
  function readTok(store) { try { return JSON.parse((store && store.getItem(TOK_KEY)) || '{}') || {}; } catch (_) { return {}; } }
  function writeTok(store, o) { try { if (store) store.setItem(TOK_KEY, JSON.stringify(o)); } catch (_) { /* */ } }

  const Hub = {
    ws: null, open: false, ready: false, info: null,
    retryMs: 1000, retryT: null, robots: [], modes: MODES_FALLBACK, listReady: false,
    nextId: 1, pend: new Map(), subs: new Set(), watching: null,
    unlocked: new Set(), unlockWait: new Map(), tokenPending: new Set(),

    on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
    emit(type) { this.subs.forEach((f) => { try { f(type); } catch (e) { console.error(e); } }); },

    start() { this.connect(); },
    connect() {
      clearTimeout(this.retryT);
      const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      let s;
      try { s = new WebSocket(proto + location.host + '/ws/ui'); } catch (_) { this.retry(); return; }
      this.ws = s;
      s.onopen = () => { if (this.ws !== s) return; this.open = true; this.retryMs = 1000; this.emit('conn'); };
      s.onmessage = (e) => {
        if (this.ws !== s) return;
        let m; try { m = JSON.parse(e.data); } catch (_) { return; }
        this.onMsg(m);
      };
      s.onclose = () => {
        if (this.ws !== s) return;
        this.open = false; this.ready = false;
        this.unlocked.clear(); this.tokenPending.clear();   // server tərəfdə sessiya bağlantıya bağlıdır — token ilə bərpa olunur
        this.unlockWait.forEach((w) => { clearTimeout(w.t); w.rej(new Error('Server bağlantısı kəsildi')); });
        this.unlockWait.clear();
        this.failAll('closed');
        this.emit('conn');
        this.retry();
      };
      s.onerror = () => {};
    },
    retry() {
      clearTimeout(this.retryT);
      this.retryT = setTimeout(() => this.connect(), this.retryMs);
      this.retryMs = Math.min(Math.round(this.retryMs * 1.7), 8000);
    },
    failAll(msg) { this.pend.forEach((p) => { clearTimeout(p.t); p.rej(new Error(msg)); }); this.pend.clear(); },
    // ---- tokenlər
    tokenOf(id) { return readTok(tokStore(true))[id] || readTok(tokStore(false))[id] || null; },
    saveToken(id, tok, remember) {
      for (const rem of [true, false]) {
        const st = tokStore(rem), o = readTok(st);
        if (rem === !!remember) o[id] = tok; else delete o[id];
        writeTok(st, o);
      }
    },
    dropToken(id) { for (const rem of [true, false]) { const st = tokStore(rem), o = readTok(st); if (o[id]) { delete o[id]; writeTok(st, o); } } },
    resumeTokens() {
      const all = { ...readTok(tokStore(false)), ...readTok(tokStore(true)) };
      for (const [id, token] of Object.entries(all)) {
        if (typeof token !== 'string') continue;
        this.tokenPending.add(id);
        this.send({ t: 'unlock', r: id, token });
      }
    },
    onMsg(m) {
      if (m.t === 'hello') {
        this.ready = true; this.info = m;
        this.resumeTokens();
        if (this.watching) this.send({ t: 'watch', r: this.watching });
        this.emit('conn');
      } else if (m.t === 'robots') {
        this.robots = Array.isArray(m.list) ? m.list : [];
        if (Array.isArray(m.modes) && m.modes.length) this.modes = m.modes;
        this.listReady = true;
        this.emit('robots');
      } else if (m.t === 'unlock') {
        const w = this.unlockWait.get(m.r);
        this.tokenPending.delete(m.r);
        if (m.ok) {
          this.unlocked.add(m.r);
          if (m.token) {
            const remember = w ? w.remember : !!readTok(tokStore(true))[m.r];
            this.saveToken(m.r, m.token, remember);
          }
          if (w) { this.unlockWait.delete(m.r); clearTimeout(w.t); w.res(true); }
        } else {
          if (m.stale) this.dropToken(m.r);
          if (w) { this.unlockWait.delete(m.r); clearTimeout(w.t); w.rej(new Error(m.msg || 'Kilid açılmadı')); }
        }
        this.emit('unlock');
      } else if (m.t === 'locked') {
        this.unlocked.delete(m.r);
        this.dropToken(m.r);
        if (m.msg) toast(m.msg, 'warn');
        this.emit('unlock');
      } else if (m.t === 'res') {
        const p = this.pend.get(m.id);
        if (!p) return;
        this.pend.delete(m.id); clearTimeout(p.t);
        if (m.c >= 200 && m.c < 300) p.res(m.d);
        else p.rej(Object.assign(new Error(typeof m.d === 'string' ? m.d : 'xəta'), { code: m.c }));
      } else if (m.t === 'notice') {
        toast(m.msg, m.level);
        this.emit('notice');
      }
    },
    send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); },
    // ---- robotun kilidi
    unlock(id, pw, remember) {
      return new Promise((res, rej) => {
        if (!this.ready) { rej(new Error('Serverə qoşulma yoxdur')); return; }
        const old = this.unlockWait.get(id);
        if (old) { clearTimeout(old.t); old.rej(new Error('ləğv edildi')); }
        const t = setTimeout(() => { this.unlockWait.delete(id); rej(new Error('Cavab gəlmədi')); }, 10000);
        this.unlockWait.set(id, { res, rej, remember, t });
        this.send({ t: 'unlock', r: id, pw });
      });
    },
    lock(id) {
      this.send({ t: 'lock', r: id, token: this.tokenOf(id) || undefined });
      this.dropToken(id);
      this.unlocked.delete(id);
      this.emit('unlock');
    },
    lockAll() { [...this.unlocked].forEach((id) => this.lock(id)); },
    canControl(id) {
      if (this.unlocked.has(id)) return true;
      const r = this.robot(id);
      return !!(r && r.on && r.lock === false);
    },
    api(robotId, url) {
      return new Promise((res, rej) => {
        if (!this.ws || this.ws.readyState !== 1 || !this.ready) { rej(new Error('offline')); return; }
        const qi = url.indexOf('?');
        const p = qi < 0 ? url : url.slice(0, qi);
        const q = {};
        if (qi >= 0) new URLSearchParams(url.slice(qi + 1)).forEach((v, k) => { q[k] = v; });
        const id = this.nextId++;
        const t = setTimeout(() => { this.pend.delete(id); rej(new Error('timeout')); }, 6500);
        this.pend.set(id, { res, rej, t });
        this.send({ t: 'req', id, r: robotId, p, q });
      });
    },
    json(robotId, url) { return this.api(robotId, url).then((d) => (typeof d === 'string' ? JSON.parse(d) : d)); },
    text(robotId, url) { return this.api(robotId, url).then((d) => (typeof d === 'string' ? d : JSON.stringify(d))); },
    watch(id) { this.watching = id; this.send({ t: 'watch', r: id }); },
    robot(id) { return this.robots.find((r) => r.id === id) || null; },
    modeName(i) { const m = this.modes.find((x) => x.id === i); return m ? m.name : '—'; },
  };

  function updateChrome() {
    const pill = $('#connPill');
    let txt = '○ qoşulur…', ok = false;
    if (Hub.ready) { ok = true; txt = '● ' + Hub.robots.filter((r) => r.on).length + ' robot onlayn'; }
    pill.textContent = txt;
    pill.classList.toggle('ok', ok);
    const b = $('#logoutBtn');
    b.hidden = Hub.unlocked.size === 0;
    b.textContent = '🔒 Kilidlə';
    b.title = 'Bu cihazda açılmış bütün robot sessiyalarını bağla';
  }
  Hub.on(updateChrome);

  let publicInfo = null;
  function loadPublic() {
    return Promise.resolve().then(() => fetch('/api/public', { cache: 'no-store' }))
      .then((r) => r.json()).then((d) => { publicInfo = d; return d; }).catch(() => null);
  }

  // ================================================================ router
  let page = null;

  const routes = [
    [/^\/$/, HomePage, 'home'],
    [/^\/robots\/?$/, RobotsPage, 'robots'],
    [/^\/robot\/([A-Za-z0-9_-]{1,32})\/?$/, RobotGate, 'robots'],
    [/^\/sim\/?$/, SimPage, 'sim'],
    [/^\/guide\/?$/, GuidePage, 'guide'],
    [/^\/about\/?$/, AboutPage, 'about'],
  ];

  function render() {
    if (page && page.unmount) { try { page.unmount(); } catch (e) { console.error(e); } }
    const path = location.pathname;
    let P = NotFoundPage, args = [], nav = '';
    for (const [re, C, n] of routes) {
      const m = re.exec(path);
      if (m) { P = C; args = m.slice(1); nav = n; break; }
    }
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
    $('#links').classList.remove('open');
    page = P(...args);
    const app = $('#app');
    app.innerHTML = page.html;
    document.title = (page.title ? page.title + ' · ' : '') + 'SMARS Hub';
    if (page.mount) page.mount(app);
    updateChrome();
  }
  function go(href) {
    if (href === location.pathname) return;
    history.pushState(null, '', href);
    render();
    window.scrollTo(0, 0);
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && a.getAttribute('href').startsWith('/')) {
      e.preventDefault();
      go(a.getAttribute('href'));
    }
  });
  window.addEventListener('popstate', render);

  // ================================================================ pages
  const ROBOT_SVG = `
<svg viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16303f"/><stop offset="1" stop-color="#0b1823"/></linearGradient>
    <radialGradient id="g2" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#00e5ff" stop-opacity=".25"/><stop offset="1" stop-color="#00e5ff" stop-opacity="0"/></radialGradient>
  </defs>
  <circle cx="200" cy="210" r="180" fill="url(#g2)"/>
  <ellipse cx="200" cy="330" rx="150" ry="14" fill="#000" opacity=".45"/>
  <rect x="95" y="140" width="190" height="105" rx="14" fill="url(#g1)" stroke="#00e5ff" stroke-width="3"/>
  <rect x="150" y="98" width="88" height="50" rx="12" fill="#0d1520" stroke="#00e5ff" stroke-width="3"/>
  <circle cx="176" cy="123" r="14" fill="#04101a" stroke="#00e5ff" stroke-width="3"/>
  <circle cx="212" cy="123" r="14" fill="#04101a" stroke="#00e5ff" stroke-width="3"/>
  <circle cx="176" cy="123" r="5" fill="#00e5ff"/><circle cx="212" cy="123" r="5" fill="#00e5ff"/>
  <rect x="62" y="225" width="256" height="92" rx="46" fill="#0b1823" stroke="#ff9f00" stroke-width="5"/>
  <g fill="#ff9f00">${Array.from({ length: 11 }, (_, i) => `<rect x="${78 + i * 22}" y="309" width="12" height="11" rx="2"/>`).join('')}</g>
  <circle cx="108" cy="271" r="34" fill="#16303f" stroke="#00e5ff" stroke-width="4"/>
  <circle cx="272" cy="271" r="34" fill="#16303f" stroke="#00e5ff" stroke-width="4"/>
  <circle cx="108" cy="271" r="8" fill="#00e5ff"/><circle cx="272" cy="271" r="8" fill="#00e5ff"/>
  <path d="M300 205 q42 18 44 72 l-14 0 q-6 -40 -36 -52z" fill="#39ff14" opacity=".85"/>
  <path d="M120 165 h60 M120 182 h40" stroke="#00e5ff" stroke-width="3" opacity=".5" stroke-linecap="round"/>
</svg>`;

  function HomePage() {
    return {
      title: 'Ana səhifə',
      html: `
<section class="hero">
  <div>
    <div class="tag">SMARS · ESP32 · WEBSOCKET</div>
    <h1>SMARS robotlarını <span>internetdən</span> canlı idarə et</h1>
    <p>SMARS Control Hub bir neçə SMARS robotunu eyni yerdə birləşdirir. Robotlar özü serverə qoşulur,
       sən isə brauzerdən istənilən birini seçib sürürsən, avtonom rejimlərə keçirirsən və hər robot üçün
       lazım olan funksiyaları özün seçirsən.</p>
    <div class="row">
      <a class="btn" href="/robots" data-link>Robotlara bax →</a>
      <a class="btn-ghost" href="/sim" data-link>🕹 3D simulyasiyanı sına</a>
      <a class="btn-ghost" href="/guide" data-link>Robotu necə qoşum?</a>
    </div>
    <div class="stats">
      <div class="stat"><b id="stOnline">—</b><span>onlayn robot</span></div>
      <div class="stat"><b id="stKnown">—</b><span>tanınan robot</span></div>
      <div class="stat"><b>5</b><span>sürüş rejimi</span></div>
    </div>
    <div class="msg" id="cfgWarn" hidden></div>
  </div>
  <div class="hero-art">${ROBOT_SVG}</div>
</section>

<section class="section">
  <h2>Nə edə bilərsən?</h2>
  <p class="lead">Bütün idarəetmə bir səhifədədir — telefondan da, kompüterdən də.</p>
  <div class="grid g4">
    <div class="card feat"><div class="ico">📡</div><h4>Canlı robot siyahısı</h4><p>WebSocket ilə qoşulan bütün SMARS-lar real vaxtda görünür: rejim, batareya, məsafə, Wi-Fi siqnalı, gecikmə.</p></div>
    <div class="card feat"><div class="ico">🎮</div><h4>Uzaqdan idarəetmə</h4><p>D-pad, klaviatura (↑↓←→ / WASD), sürət, servo. Əlaqə qopsa robot özü dayanır.</p></div>
    <div class="card feat"><div class="ico">🧩</div><h4>Fərdiləşdirmə</h4><p>Hər robot üçün line following, maneədən qaçma, arena, şarja qayıt və modulları ayrıca aç-söndür.</p></div>
    <div class="card feat"><div class="ico">🔒</div><h4>Təhlükəsiz</h4><p>Siyahını hamı görür, amma robotu yalnız onun parolunu bilən idarə edir. Parol robotun öz firmware-indədir.</p></div>
  </div>
</section>

<section class="section">
  <h2>Necə işləyir?</h2>
  <p class="lead">Robotun olduğu şəbəkədə port açmaq lazım deyil — robot çölə doğru serverə qoşulur.</p>
  <div class="flow">
    <div class="node"><b>BRAUZER</b><span class="muted small">telefon / kompüter</span></div>
    <div class="arrow">⇄ WSS ⇄</div>
    <div class="node"><b>SMARS HUB</b><span class="muted small">Railway serveri</span></div>
    <div class="arrow">⇄ WSS ⇄</div>
    <div class="node"><b>SMARS × N</b><span class="muted small">ESP32 robotlar</span></div>
  </div>
</section>

<section class="section">
  <h2>3 addımda başla</h2>
  <div class="steps">
    <div class="step"><div><b>Serveri Railway-ə yerləşdir</b><br><span class="muted">ROBOT_KEY dəyişənini əlavə et (UI_PASSWORD — istəyə bağlı admin parolu).</span></div></div>
    <div class="step"><div><b>Robotu qoş</b><br><span class="muted">ESP32 kodunda server ünvanını, açarı, robotun ID-sini, nickname-ini, parolunu və hansı sensorların taxıldığını yaz.</span></div></div>
    <div class="step"><div><b>Robotu seç və sür</b><br><span class="muted">Robotlar səhifəsində robotu seç, onun parolunu daxil et — yalnız robotda olan rejimlər görünəcək.</span></div></div>
  </div>
</section>

<section class="section cta">
  <h2>Hazırsan?</h2>
  <p class="muted" style="margin:8px 0 18px">Onlayn robotları gör; idarə etmək istədiyin robotun parolunu daxil et.</p>
  <a class="btn" href="/robots" data-link>Robotlar səhifəsinə keç</a>
</section>`,
      mount() {
        loadPublic().then((d) => {
          if (!d) return;
          $('#stOnline') && ($('#stOnline').textContent = d.online);
          $('#stKnown') && ($('#stKnown').textContent = d.known);
          const w = $('#cfgWarn');
          if (w && !d.configured) { w.hidden = false; w.textContent = '⚠ Server hələ tənzimlənməyib: Railway-də ROBOT_KEY dəyişənini əlavə et.'; }
        });
      },
    };
  }

  // Robot səhifəsi: kilid açılmayıbsa parol formu, açılıbsa idarə paneli (ControlPage)
  function RobotGate(id) {
    let inner = null, root = null, unsub = null, state = '';
    const want = () => {
      if (!Hub.listReady) return 'wait';
      if (Hub.canControl(id)) return 'ctrl';
      if (Hub.tokenPending.has(id)) return state === 'ctrl' ? 'ctrl' : 'wait';
      if (!Hub.ready && state) return state;                     // bağlantı bərpa olunur — ekranı dəyişmə
      return 'lock';
    };
    function swap() {
      const s = want();
      if (s === state) return;
      state = s;
      if (inner && inner.unmount) { try { inner.unmount(); } catch (e) { console.error(e); } }
      inner = s === 'ctrl' ? ControlPage(id) : s === 'lock' ? UnlockView(id) : WaitView();
      root.innerHTML = inner.html;
      if (inner.mount) inner.mount(root);
      const r = Hub.robot(id);
      document.title = ((r && r.name) || id) + ' · SMARS Hub';
    }
    return {
      title: id,
      html: '<div id="gate"></div>',
      mount(app) { root = $('#gate', app); unsub = Hub.on(swap); swap(); },
      unmount() { if (unsub) unsub(); if (inner && inner.unmount) inner.unmount(); },
    };
  }

  function WaitView() {
    return { html: '<div class="empty" style="margin-top:40px"><div class="big">⏳</div>Serverə qoşulur…</div>' };
  }

  function UnlockView(id) {
    let unsub = null, busy = false;
    return {
      html: `
<div class="crumbs"><a href="/robots" data-link>Robotlar</a> / <span id="ulCrumb">${esc(id)}</span></div>
<div class="login-wrap">
  <div class="card unlock">
    <h3>🔒 Robot kilidlidir</h3>
    <div class="rtop" style="margin:4px 0 10px">
      <div class="ravatar" id="ulAv">?</div>
      <div style="flex:1;min-width:0"><div class="rname" id="ulName">${esc(id)}</div><div class="rid" id="ulSub">${esc(id)}</div></div>
      <span class="pill off" id="ulOn">○</span>
    </div>
    <div class="chips" id="ulCaps" style="margin-bottom:12px"></div>
    <p class="muted small" id="ulInfo" style="margin-bottom:14px">Robotu idarə etmək üçün onun parolunu daxil et.
      Parol robotun öz firmware-indədir (<code>CONTROL_PASSWORD</code>) və onu robotun özü yoxlayır.</p>
    <form id="ulForm">
      <div class="field"><label for="ulPw">Robotun parolu</label>
        <input class="input" type="password" id="ulPw" autocomplete="current-password" maxlength="64" required></div>
      <label class="chk" style="margin-bottom:16px"><input type="checkbox" id="ulRem" checked> Bu cihazda 12 saat yadda saxla</label>
      <button class="btn" style="width:100%" type="submit" id="ulBtn">Kilidi aç</button>
    </form>
    <div class="msg" id="ulMsg"></div>
  </div>
</div>`,
      mount(app) {
        const draw = () => {
          const r = Hub.robot(id);
          const name = (r && r.name) || id;
          $('#ulCrumb', app).textContent = name;
          $('#ulName', app).textContent = name;
          $('#ulSub', app).textContent = id + (r && r.nick && r.nick !== name ? ' · ' + r.nick : '') + (r && r.fw ? ' · fw ' + r.fw : '');
          $('#ulAv', app).textContent = initials(name);
          if (r && r.profile && r.profile.color) { $('#ulAv', app).style.background = r.profile.color; }
          const on = !!(r && r.on);
          $('#ulOn', app).className = 'pill ' + (on ? 'on' : 'off');
          $('#ulOn', app).textContent = on ? '● ONLAYN' : '○ OFLAYN';
          $('#ulCaps', app).innerHTML = r ? capsChips(r.caps) : '';
          const admin = Hub.info && Hub.info.admin;
          let info = '';
          if (!r) info = 'Bu ID ilə robot tapılmadı. Robot qoşulan kimi burada görünəcək.';
          else if (!on) info = 'Robot hazırda oflayndır. Parolu robotun özü yoxlayır — robot qoşulandan sonra cəhd et' + (admin ? ' (və ya admin parolu ilə aç).' : '.');
          else if (r.lock === true) info = 'Robotu idarə etmək üçün onun parolunu daxil et. Parol robotun öz firmware-indədir (CONTROL_PASSWORD) və onu robotun özü yoxlayır.';
          else info = 'Bu robotun firmware-i parolu dəstəkləmir — yeni firmware yüklə' + (admin ? ' və ya admin parolu ilə aç.' : '.');
          $('#ulInfo', app).textContent = info;
        };
        $('#ulForm', app).addEventListener('submit', (e) => {
          e.preventDefault();
          if (busy) return;
          const pw = $('#ulPw', app).value;
          if (!pw) return;
          busy = true;
          $('#ulBtn', app).disabled = true;
          $('#ulMsg', app).textContent = 'Robot parolu yoxlayır…';
          Hub.unlock(id, pw, $('#ulRem', app).checked)
            .catch((er) => { const m = $('#ulMsg', app); if (m) m.textContent = er.message; })
            .then(() => { busy = false; const b = $('#ulBtn', app); if (b) b.disabled = false; });
        });
        unsub = Hub.on((t) => { if (t === 'robots' || t === 'conn') draw(); });
        draw();
        setTimeout(() => { const i = $('#ulPw', app); if (i) i.focus(); }, 50);
      },
      unmount() { if (unsub) unsub(); },
    };
  }

  // batareya göstəricisi (robot "bat" göndərirsə və modul söndürülməyibsə)
  function batClass(p, chg) { return chg ? 'chg' : p < 20 ? 'low' : p < 45 ? 'mid' : 'ok'; }
  function batPill(last, prof) {
    if (!last || typeof last.bat !== 'number' || (prof.modules && prof.modules.battery === false)) return '';
    return `<span class="pill bat ${batClass(last.bat, last.chg)}" title="${last.vbat != null ? esc(last.vbat) + ' V' : ''}">${last.chg ? '⚡' : '🔋'} ${esc(last.bat)}%</span>`;
  }

  // ESP32 sağlamlığı: temperatur rəngi və nişan
  const tempClass = (t) => (t == null ? '' : t >= 80 ? 'hot' : t >= 65 ? 'warm' : 'ok');
  function espPill(last, prof) {
    const e = last && last.esp;
    if (!e || (prof.modules && prof.modules.esp === false)) return '';
    let h = e.t != null ? `<span class="pill esp ${tempClass(e.t)}" title="ESP32 çipinin temperaturu">🌡 ${esc(Math.round(e.t))}°C</span>` : '';
    if (e.v != null) h += `<span class="pill esp" title="Gərginlik">${esc(e.v.toFixed(2))} V</span>`;
    if (e.bo) h += '<span class="pill esp hot" title="Son yenidən başlama gərginlik düşməsi səbəbindən olub">⚡ gərginlik düşdü</span>';
    return h;
  }

  // ID təkrarı və tez-tez qopma xəbərdarlıqları
  function robotWarn(r) {
    const w = [];
    if (r.dup) w.push(`⚠ Bu robot <b>${esc(r.dup)}</b> ID-si ilə qoşulmaq istədi, amma o ID-də başqa robot var. ESP kodunda <code>ROBOT_ID</code>-ni dəyiş (və ya boş qoy — MAC-dan avtomatik olur).`);
    else if (r.dupWarn) w.push('⚠ Başqa robot da bu ID ilə qoşulmaq istəyir — robotlardan birinin <code>ROBOT_ID</code>-sini dəyiş.');
    const c = r.conn || {};
    if (c.drops10 >= 3) w.push(`⚠ Son 10 dəqiqədə ${esc(c.drops10)} dəfə qopub${c.lastDrop ? ': ' + esc(c.lastDrop.why) : ''}.`);
    return w.length ? `<div class="rwarn">${w.join('<br>')}</div>` : '';
  }

  function robotCard(r) {
    const prof = r.profile || {};
    const color = prof.color || '#00e5ff';
    const last = r.last || {};
    const enabled = Hub.modes.filter((m) => m.id === 0 || ((!prof.modes || prof.modes[m.key] !== false) && capsAllow(r.caps, m.key)));
    const lockIco = r.lock === false ? '' : Hub.unlocked.has(r.id)
      ? '<span class="lock open" title="Bu cihazda kilidi açıqdır">🔓</span>' : '<span class="lock" title="İdarə üçün parol lazımdır">🔒</span>';
    const dist = last.dist != null && last.dist >= 0 && last.dist < 900 ? last.dist + ' sm' : '—';
    return `
<a class="card rcard ${r.on ? '' : 'off'}" href="/robot/${esc(r.id)}" data-link style="--rc:${esc(color)}">
  <div class="stripe"></div>
  <div class="rtop">
    <div class="ravatar">${esc(initials(r.name))}</div>
    <div style="flex:1;min-width:0">
      <div class="rname">${esc(r.name)} ${lockIco}</div>
      <div class="rid">${esc(r.id)}${r.nick && r.nick !== r.name ? ' · ' + esc(r.nick) : ''}${r.fw ? ' · fw ' + esc(r.fw) : ''}</div>
    </div>
    <span class="pill ${r.on ? 'on' : 'off'}">${r.on ? '● ONLAYN' : '○ OFLAYN'}</span>
  </div>
  ${r.on ? `
  <div class="row"><span class="pill mode">${esc(last.mode != null ? Hub.modeName(last.mode) : '…')}</span>
    ${batPill(last, prof)}
    ${last.laser ? '<span class="pill laser-on">🔴 LAZER</span>' : ''}
    ${espPill(last, prof)}
    ${last.status ? `<span class="muted small">${esc(last.status)}</span>` : ''}</div>
  <div class="rmeta">
    <div><span>Məsafə</span><b>${esc(dist)}</b></div>
    <div><span>Wi-Fi</span><b>${last.rssi != null ? esc(last.rssi) + ' dBm' : '—'}</b></div>
    <div><span>Gecikmə</span><b>${r.rtt != null ? esc(r.rtt) + ' ms' : '—'}</b></div>
  </div>` : `<div class="muted small">Son görülmə: ${esc(ago(r.lastSeen))}</div>`}
  ${robotWarn(r)}
  <div class="chips">${capsChips(r.caps)}</div>
  <div class="chips">${enabled.map((m) => `<span class="chip">${esc(m.name)}</span>`).join('')}
    ${r.viewers ? `<span class="chip">👁 ${r.viewers}</span>` : ''}</div>
</a>`;
  }

  function RobotsPage() {
    let unsub = null, tick = null;
    const ui = { q: '', onlyOn: false };
    return {
      title: 'Robotlar',
      html: `
<div class="page-head">
  <div><div class="crumbs">SMARS Hub</div><h1>Robotlar</h1>
    <p class="muted">Serverə WebSocket ilə qoşulan bütün SMARS-lar (adlar robotun öz kodundandır). Siyahı hamıya açıqdır —
      robotu idarə etmək üçün üzərinə bas və onun parolunu daxil et (🔒).</p></div>
</div>
<div class="toolbar">
  <input class="input" id="q" placeholder="Ad və ya ID ilə axtar…" style="flex:1;min-width:200px">
  <label class="chk"><input type="checkbox" id="onlyOn"> Yalnız onlayn</label>
</div>
<div id="grid"></div>
<details class="card diag" id="diag"><summary>🔧 Diaqnostika (robot görünmür / gah biri, gah digəri görünür)</summary>
  <div id="diagBody" class="small"></div>
</details>`,
      mount(app) {
        const grid = $('#grid', app);
        const drawDiag = () => {
          const i = Hub.info || {};
          const up = i.boot ? Math.round(((i.now || Date.now()) - i.boot) / 1000) : null;
          const rows = Hub.robots.map((r) => {
            const c = r.conn || {};
            return `<tr><td><b>${esc(r.id)}</b>${r.dup ? ' ⚠' : ''}</td><td>${esc(r.nick || '—')}</td><td><code>${esc(r.hw || '—')}</code></td>
              <td>${r.on ? '● onlayn' : '○ oflayn'}</td><td>${esc(c.drops10 || 0)}</td>
              <td>${c.lastDrop ? esc(ago(c.lastDrop.t)) + ' — ' + esc(c.lastDrop.why) : '—'}</td></tr>`;
          }).join('');
          $('#diagBody', app).innerHTML = `
            <p>Server: instansiya <code>${esc(i.inst || '?')}</code>, işləyir ${up != null ? esc(dur(Date.now() - up * 1000)) : '—'}.
              Səhifəni bir neçə dəfə yenilə: instansiya kodu <b>dəyişirsə</b>, Railway-də bir neçə replika işləyir —
              hər robot fərqli serverə düşür. Railway → servis → Settings → <b>Replicas = 1</b> et.
              İşləmə müddəti hər dəfə sıfırdan başlayırsa, server çökür — Railway → Logs-a bax.</p>
            <div class="tbl-wrap"><table><tr><th>ID</th><th>Ad</th><th>MAC (hw)</th><th>Vəziyyət</th><th>Qopma (10 dəq)</th><th>Son qopma</th></tr>${rows}</table></div>
            <p class="muted">Hər robotun ID-si fərqli olmalıdır. Köhnə firmware ID göndərmir — hamısı <code>smars-1</code> olur.
              ID-ni robotun Serial Monitor-unda (<code>Robot ID: …</code>) və ya kartın altındakı boz sətirdə görə bilərsən.</p>`;
        };
        const draw = () => {
          if (!Hub.listReady) {
            grid.innerHTML = '<div class="empty"><div class="big">⏳</div>Serverə qoşulur…</div>';
            return;
          }
          const q = ui.q.toLowerCase();
          const list = Hub.robots.filter((r) => (!ui.onlyOn || r.on) && (!q || r.name.toLowerCase().includes(q)
            || r.id.toLowerCase().includes(q) || String(r.nick || '').toLowerCase().includes(q)));
          if (!Hub.robots.length) {
            grid.innerHTML = `<div class="empty"><div class="big">🤖</div><b>Hələ heç bir robot qoşulmayıb</b>
              <p style="margin:8px 0 16px">Robot serverə qoşulan kimi burada avtomatik görünəcək.</p>
              <a class="btn-ghost" href="/guide" data-link>Robotu necə qoşum?</a></div>`;
            return;
          }
          if (!list.length) { grid.innerHTML = '<div class="empty">Axtarışa uyğun robot yoxdur.</div>'; return; }
          grid.innerHTML = `<div class="grid g3">${list.map(robotCard).join('')}</div>`;
        };
        $('#q', app).addEventListener('input', (e) => { ui.q = e.target.value; draw(); });
        $('#onlyOn', app).addEventListener('change', (e) => { ui.onlyOn = e.target.checked; draw(); });
        Hub.watch(null);
        unsub = Hub.on((t) => { if (t === 'robots' || t === 'unlock' || t === 'conn') { draw(); drawDiag(); } });
        tick = setInterval(() => { draw(); drawDiag(); }, 15000);       // "son görülmə" mətnləri üçün
        draw(); drawDiag();
      },
      unmount() { if (unsub) unsub(); clearInterval(tick); },
    };
  }

  // ---------------------------------------------------------------- transports
  // İdarə paneli robotla "transport" vasitəsilə danışır: real robot (Hub/WebSocket) və ya brauzer simulyasiyası.
  function hubTransport(id) {
    return {
      isSim: false, back: '/robots', backLabel: 'Robotlar',
      api: (url) => Hub.api(id, url),
      json: (url) => Hub.json(id, url),
      robot: () => Hub.robot(id),
      ready: () => Hub.ready,
      on: (fn) => Hub.on(fn),
      watch: (on) => Hub.watch(on ? id : null),
      saveProfile: (data) => Hub.send({ t: 'profile', r: id, data }),
      forget: () => Hub.send({ t: 'forget', r: id }),
      lockable: () => { const r = Hub.robot(id); return !(r && r.lock === false) && Hub.unlocked.has(id); },
      lock: () => Hub.lock(id),
    };
  }

  function simTransport(getSim) {
    const subs = new Set();
    const since = Date.now();
    let simRef = null;
    getSim().then((s) => { simRef = s; }).catch(() => {});
    const emit = (t) => subs.forEach((f) => { try { f(t); } catch (e) { console.error(e); } });
    const defProfile = (c) => ({
      name: '', color: c === 'B' ? '#ffcc00' : '#00e5ff',
      modes: { obstacle: true, line: c !== 'B', arena: true, dock: c !== 'B' },
      modules: { ir: c !== 'B', distance: true, servo: true, laser: true, esp: true, settings: true, battery: true },
      hiddenGroups: c === 'B' ? ['line'] : [], updated: 0,
    });
    const load = (c) => {
      try { const p = JSON.parse(localStorage.getItem('smarsSimProfile_' + c) || 'null'); if (p) return { ...defProfile(c), ...p }; } catch (_) { /* */ }
      return defProfile(c);
    };
    let cfg = 'A';
    let prof = load(cfg);
    // virtual robotun sensorları (konfiqurasiyaya görə) — real robotun hello/caps mesajı kimi
    const capsOf = (c) => ({ ir: c === 'B' ? 0 : 3, us: true, shovel: true, servo: true, battery: true, dock: c !== 'B' });
    const allowed = (m) => {
      const d = MODES_FALLBACK.find((x) => x.id === m);
      return !!d && (d.id === 0 || (prof.modes[d.key] !== false && capsAllow(capsOf(cfg), d.key)));
    };
    const deny = (msg) => Promise.reject(Object.assign(new Error(msg), { code: 403 }));
    const T = {
      isSim: true, back: '/', backLabel: 'Ana səhifə',
      api(url) {
        const qi = url.indexOf('?');
        const p = qi < 0 ? url : url.slice(0, qi);
        const q = {};
        if (qi >= 0) new URLSearchParams(url.slice(qi + 1)).forEach((v, k) => { q[k] = v; });
        // real serverdəki kimi: söndürülmüş rejim / modul bloklanır
        if (p === '/mode' && !allowed(parseInt(q.m, 10))) return deny('bu mod bu robot üçün söndürülüb');
        if (p === '/servo' && prof.modules.servo === false) return deny('servo modulu söndürülüb');
        return getSim().then((sim) => {
          const [c, d] = sim.handle(p, q);
          if (c >= 200 && c < 300) return d;
          throw Object.assign(new Error(String(d)), { code: c });
        });
      },
      json(url) { return T.api(url); },
      robot() {
        return {
          id: 'sim', on: true, name: prof.name || 'Virtual SMARS', nick: 'Virtual SMARS', fw: 'sim-3d · ' + cfg, since, rtt: 0, viewers: 1,
          lastSeen: Date.now(), last: { mode: simRef ? simRef.mode : 0 }, profile: prof, caps: capsOf(cfg), lock: false,
        };
      },
      ready: () => true,
      on(fn) { subs.add(fn); return () => subs.delete(fn); },
      watch() {},
      forget() {},
      lockable: () => false,
      lock() {},
      saveProfile(data) {
        prof = { ...prof, ...data, updated: Date.now() };
        try { localStorage.setItem('smarsSimProfile_' + cfg, JSON.stringify(prof)); } catch (_) { /* */ }
        getSim().then((sim) => { if (!allowed(sim.mode)) sim.handle('/mode', { m: '0' }); });
        toast('Fərdiləşdirmə yadda saxlanıldı (bu brauzerdə).', 'ok');
        emit('robots');
      },
      setConfig(c) { cfg = c; prof = load(c); emit('robots'); },
    };
    return T;
  }

  // ---------------------------------------------------------------- simulation page
  function SimPage() {
    let sim = null, statsT = null, ctrl = null, dead = false;
    let resolveSim, rejectSim;
    const simP = new Promise((res, rej) => { resolveSim = res; rejectSim = rej; });
    simP.catch(() => {});
    const T = simTransport(() => simP);
    const saved = (() => { try { return JSON.parse(localStorage.getItem('smarsSimUi') || '{}'); } catch (_) { return {}; } })();
    const ui = { scene: saved.scene || 'line', config: saved.config || 'A', cam: 'follow', helpers: saved.helpers !== false };
    const saveUi = () => { try { localStorage.setItem('smarsSimUi', JSON.stringify(ui)); } catch (_) { /* */ } };
    T.setConfig(ui.config);
    ctrl = ControlPage('sim', T);
    const SC = { line: 'Xətt trası', obstacle: 'Maneələr', arena: 'Arena (kub çıxar)', station: 'Şarj stansiyası' };
    const CAMS = { follow: 'İzlə', chase: 'Arxadan', top: 'Yuxarıdan', fpv: 'Sensor gözü' };
    return {
      title: 'Simulyasiya',
      html: `
<div class="page-head">
  <div><div class="crumbs">SMARS Hub</div><h1>3D simulyasiya</h1>
    <p class="muted">SMARS-ın CAD modeli (gövdə, təkərlər, tırtıl, TCRT5000 kaseti, kürək, ultrasəs korpusu) brauzerdə.
      Aşağıdakı panel real robotun paneli ilə eynidir — sür, rejimləri və ayarları sına. Giriş tələb olunmur.</p></div>
</div>
<div class="sim-view" id="simView">
  <div class="sim-loading" id="simLoading">3D model yüklənir…</div>
  <div class="sim-hud">
    <div class="hud-box">
      <select class="input sm" id="simScene">${Object.entries(SC).map(([k, v]) => `<option value="${k}" ${k === ui.scene ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
      <select class="input sm" id="simCfg"><option value="A" ${ui.config === 'A' ? 'selected' : ''}>TCRT5000 ×3 + kürək + HC-SR04</option>
        <option value="B" ${ui.config === 'B' ? 'selected' : ''}>Kürək + HC-SR04 (IR-sız)</option></select>
      <button class="btn-ghost sm" id="simReset" title="Səhnəni və robotu yenidən qur">⟲ Sıfırla</button>
      <label class="small sim-bat" title="Virtual batareyanın faizi (aşağı sal → robot avtomatik stansiyaya qayıdır)">🔋
        <input type="range" id="simBat" min="0" max="100" step="1" value="85"><output id="simBatO">85%</output></label>
    </div>
    <div class="hud-box seg" id="simCams">
      ${Object.entries(CAMS).map(([k, v]) => `<button class="btn-ghost sm ${k === ui.cam ? 'active' : ''}" data-cam="${k}">${esc(v)}</button>`).join('')}
      <label class="chk small"><input type="checkbox" id="simHelpers" ${ui.helpers ? 'checked' : ''}> sensorlar</label>
    </div>
  </div>
  <div class="sim-stats" id="simStats"></div>
</div>
<p class="muted small" style="margin:8px 2px 0">Kamera: siçanla fırlat / sağ düymə ilə sürüşdür / təkərlə yaxınlaşdır. Sürmək: ↑ ↓ ← → və ya WASD.
  Servo qolu və Arduino lövhəsi sxematikdir (CAD-də yoxdur).
  <b>Şarj stansiyası</b> səhnəsində “Şarja qayıt” rejimini seç və ya 🔋 sürgüsünü 25%-dən aşağı sal — robot xətt + T üzrə
  stansiyaya qayıdır, 180° dönüb şarj quyruğu ilə oturur, yaşıl LED yanır və batareya dolur.</p>
<div style="margin-top:22px">${ctrl.html}</div>`,
      mount(app) {
        ctrl.mount(app);
        const view = $('#simView', app);
        // window.__smarsSimTest — yalnız avtomatik testlər üçün (headless simulyator ötürmək)
        const hook = window.__smarsSimTest || null;
        const load = hook && hook.load ? hook.load : () => import('/sim3d.js');
        load().then((m) => m.createSim(view, { scene: ui.scene, config: ui.config, ...(hook ? hook.opts : {}) }))
          .then((s) => {
            if (dead) { s.destroy(); return; }
            sim = s; resolveSim(s);
            if (hook) hook.instance = s;
            $('#simLoading', app).remove();
            sim.setCamera(ui.cam);
            sim.setHelpers(ui.helpers);
          })
          .catch((e) => {
            console.error(e);
            rejectSim(e);
            const l = $('#simLoading', app);
            if (l) l.textContent = '3D başlamadı: ' + (e && e.message ? e.message : e) + ' (WebGL dəstəklənmir?)';
          });
        $('#simScene', app).addEventListener('change', (e) => { ui.scene = e.target.value; saveUi(); if (sim) sim.setScene(ui.scene); });
        $('#simCfg', app).addEventListener('change', (e) => {
          ui.config = e.target.value; saveUi();
          if (sim) sim.setConfig(ui.config);
          T.setConfig(ui.config);
        });
        $('#simReset', app).addEventListener('click', () => { if (sim) sim.reset(); });
        const batIn = $('#simBat', app);
        batIn.addEventListener('input', () => {
          $('#simBatO', app).textContent = batIn.value + '%';
          if (sim) sim.setBattery(Number(batIn.value));
        });
        $('#simCams', app).addEventListener('click', (e) => {
          const b = e.target.closest('[data-cam]');
          if (!b) return;
          ui.cam = b.dataset.cam;
          $$('[data-cam]', app).forEach((x) => x.classList.toggle('active', x === b));
          if (sim) sim.setCamera(ui.cam);
        });
        $('#simHelpers', app).addEventListener('change', (e) => { ui.helpers = e.target.checked; saveUi(); if (sim) sim.setHelpers(ui.helpers); });
        statsT = setInterval(() => {
          if (!sim) return;
          const i = sim.info();
          $('#simStats', app).innerHTML =
            `<span>${i.fps} fps</span><span>x ${i.x} · z ${i.z} mm</span><span>${i.h}°</span><span>${i.v} mm/s</span>` +
            `<span class="${i.bat < 20 && !i.chg ? 'warn' : ''}">${i.chg ? '⚡' : '🔋'} <b>${i.bat}%</b> · ${i.vbat.toFixed(2)} V</span>` +
            (i.mode === 4 && i.dock ? `<span>dok: <b>${esc(i.dock)}</b></span>` : '') +
            (i.stalled ? '<span class="warn">⛔ ilişib</span>' : '') +
            (i.cubes ? `<span>kub çıxarılıb: <b>${i.out}/${i.cubes}</b></span>` : '');
          if (document.activeElement !== batIn) { batIn.value = i.bat; $('#simBatO', app).textContent = i.bat + '%'; }
        }, 250);
      },
      unmount() {
        dead = true;
        clearInterval(statsT);
        if (ctrl) ctrl.unmount();
        if (sim) sim.destroy();
      },
    };
  }

  // ---------------------------------------------------------------- control page
  function ControlPage(id, T) {
    T = T || hubTransport(id);
    const st = {
      online: false, mode: 0, lastSwitch: 0, tLast: '', active: null, repT: null, pollT: null, pollBusy: false,
      BYK: {}, groups: [], settingsLoaded: false, settingsBusy: false, profKey: '', draft: null, dirty: false,
      thrT: {}, thrL: {}, setT: {}, cleanup: [],
    };
    const api = (url) => T.api(url);
    const robot = () => T.robot();
    const profile = () => { const r = robot(); return (r && r.profile) || { modes: {}, modules: {}, hiddenGroups: [], color: '#00e5ff', name: '' }; };
    const caps = () => { const r = robot(); return (r && r.caps) || null; };
    const modeAllowed = (m) => {
      const d = Hub.modes.find((x) => x.id === m);
      return !!d && (d.id === 0 || (profile().modes[d.key] !== false && capsAllow(caps(), d.key)));
    };
    const modOn = (k) => profile().modules[k] !== false;
    // panel: həm fərdiləşdirmədə açıq, həm də robotda həmin sensor var (caps)
    const CAP_OF = { ir: (c) => c.ir > 0, distance: (c) => c.us, servo: (c) => c.servo };
    // lazer yalnız robot özü "laser": true bildirəndə göstərilir (köhnə firmware-də yoxdur)
    const panelOn = (k) => (k === 'laser' ? modOn(k) && !!(caps() && caps().laser)
      : modOn(k) && (!caps() || !CAP_OF[k] || !!CAP_OF[k](caps())));
    const sideEmpty = () => !panelOn('distance') && !panelOn('ir') && !panelOn('servo') && !panelOn('laser')
      && $('#cardBat', app).hidden && $('#cardEsp', app).hidden;
    const listen = (target, ev, fn, opt) => { target.addEventListener(ev, fn, opt); st.cleanup.push(() => target.removeEventListener(ev, fn, opt)); };
    let app = null;

    function sendThrottled(key, url) {
      const now = Date.now();
      clearTimeout(st.thrT[key]);
      if (now - (st.thrL[key] || 0) >= 100) { st.thrL[key] = now; api(url).catch(() => {}); }
      else st.thrT[key] = setTimeout(() => { st.thrL[key] = Date.now(); api(url).catch(() => {}); }, 100);
    }
    const setRange = (el, v) => {
      if (!el) return;
      el.value = v;
      const mn = parseFloat(el.min), mx = parseFloat(el.max);
      el.style.setProperty('--p', (((v - mn) / (mx - mn || 1)) * 100).toFixed(1) + '%');
    };

    // ---------- header / profile
    function drawHeader() {
      const r = robot();
      const prof = profile();
      const name = (r && r.name) || id;
      const color = prof.color || '#00e5ff';
      app.style.setProperty('--rc', color);
      $('#cAvatar', app).textContent = initials(name);
      $('#cAvatar', app).style.background = color;
      $('#cName', app).textContent = name;
      $('#cCrumb', app).textContent = name;
      document.title = name + ' · SMARS Hub';
      const on = !!(r && r.on);
      const pill = $('#cOn', app);
      pill.className = 'pill ' + (on ? 'on' : 'off');
      pill.textContent = on ? (T.isSim ? '● SİMULYASİYA' : '● ONLAYN') : (T.ready() ? '○ OFLAYN' : '○ QOŞULUR');
      $('#cViewers', app).textContent = r && r.viewers > 1 ? `👁 ${r.viewers} nəfər baxır` : '';
      $('#cRtt', app).textContent = r && r.on && r.rtt != null ? r.rtt + ' ms' : '';
      $('#offBanner', app).hidden = on || !T.ready();
      $('#offBanner', app).innerHTML = r
        ? `Robot hazırda oflayndır (son görülmə: ${esc(ago(r.lastSeen))}). Qoşulan kimi panel avtomatik aktivləşəcək.`
        : 'Bu ID ilə robot tapılmadı. Robot qoşulan kimi burada görünəcək.';
      $('#forgetBtn', app).disabled = on || !r;
      $('#lockBtn', app).hidden = !T.lockable();
      drawInfo();
    }

    // "Şarja qayıt" yalnız firmware batareya/dok məlumatı göndərirsə göstərilir (köhnə firmware-də yoxdur)
    const dockCapable = () => { const d = st.lastStatus; return !!d && (typeof d.bat === 'number' || typeof d.dock === 'string'); };
    function drawModeGrid() {
      st.dockCap = dockCapable();
      const allowed = Hub.modes.filter((m) => modeAllowed(m.id) && (m.key !== 'dock' || caps() || st.dockCap || st.mode === m.id));
      $('#modeGrid', app).innerHTML = allowed.map((m) =>
        `<button class="mbtn ${m.id === st.mode ? 'active' : ''}" data-mode="${m.id}">${esc(m.name)}</button>`).join('');
    }
    function applyProfile() {
      const prof = profile();
      drawModeGrid();                      // mod düymələri
      if (!modeAllowed(st.mode)) applyModeUI(0);
      // modullar
      $('#cardDist', app).hidden = !panelOn('distance');
      $('#cardIr', app).hidden = !panelOn('ir');
      $('#cardServo', app).hidden = !panelOn('servo');
      $('#cardLaser', app).hidden = !panelOn('laser');
      $('#settingsWrap', app).hidden = !modOn('settings');
      drawBattery();
      drawEsp();
      const hidden = new Set(prof.hiddenGroups || []);
      $$('[data-group]', app).forEach((d) => { d.hidden = hidden.has(d.dataset.group); });
      $('#sideCol', app).hidden = sideEmpty();
      if (!st.dirty) loadDraft();
    }

    // ---------- modes
    function applyModeUI(m) {
      st.mode = m;
      $('#modeLabel', app).textContent = Hub.modeName(m);
      $('#autoBar', app).hidden = m === 0;
      $('#dpad', app).classList.toggle('disabled', m !== 0);
      $$('[data-mode]', app).forEach((b) => b.classList.toggle('active', Number(b.dataset.mode) === m));
      if (m !== 0) $('#tdir', app).textContent = 'AUTO';
    }
    function switchMode(m) {
      if (!modeAllowed(m)) return;
      const prev = st.mode;
      st.lastSwitch = Date.now();
      stopRepeat(); st.tLast = '';
      applyModeUI(m);
      api('/mode?m=' + m).catch((e) => {
        toast('Rejim dəyişmədi: ' + (e.code === 403 ? 'bu robotda söndürülüb' : e.message), 'error');
        applyModeUI(prev);
      });
    }

    // ---------- drive
    function stopRepeat() { if (st.repT) { clearInterval(st.repT); st.repT = null; } }
    function press(dir, el) {
      if (st.mode !== 0) return;
      if (dir === 'S') { stopRepeat(); st.tLast = ''; el.classList.add('on'); api('/tank?dir=S').catch(() => {}); return; }
      if (st.active && st.active !== el) st.active.classList.remove('on');
      el.classList.add('on'); st.active = el;
      if (dir === st.tLast) return;
      st.tLast = dir;
      stopRepeat();
      // robot ~700 ms əmr almasa özü dayanır — basılı olduqca təkrar göndər
      st.repT = setInterval(() => { api('/tank?dir=' + dir).catch(() => {}); }, 150);
      api('/tank?dir=' + dir).then((d) => { $('#tdir', app).textContent = String(d); }).catch(() => {});
    }
    function release(el) {
      el.classList.remove('on');
      if (el.dataset.dir === 'S') return;
      if (st.active === el) st.active = null;
      if (st.mode !== 0) return;
      stopRepeat(); st.tLast = '';
      api('/tank?dir=S').then((d) => { $('#tdir', app).textContent = String(d); }).catch(() => {});
    }
    function stopAll() {
      stopRepeat();
      if (st.active) { st.active.classList.remove('on'); st.active = null; }
      if (st.tLast !== '') { st.tLast = ''; api('/tank?dir=S').catch(() => {}); }
    }

    // ---------- servo
    function servoLimits() {
      const B = st.BYK;
      const lim = (lo, hi, el) => {
        if (!B[lo] || !B[hi] || !el) return;
        const a = Math.min(B[lo].v, B[hi].v), b = Math.max(B[lo].v, B[hi].v);
        el.min = a; el.max = b; setRange(el, clamp(Number(el.value), a, b));
      };
      lim('grpLo', 'grpHi', $('#grip', app));
      lim('elbLo', 'elbHi', $('#elbow', app));
    }
    function showServo(which, v) {
      $('#' + which + 'V', app).textContent = v + '°';
      $('#' + which + 'O', app).textContent = v;
    }

    // ---------- robot settings (robotun öz /settings siyahısı)
    const fmt = (s, v) => (s.t === 'f' ? String(parseFloat(Number(v).toFixed(2))) : String(Math.round(v)));
    function settingRow(s) {
      const k = esc(s.k);
      if (s.t === 'b') {
        return `<div class="srow bool"><div class="slabel">${esc(s.l)}</div>
          <label class="tgl"><input type="checkbox" data-sk="${k}" data-kind="b"><span></span></label>
          <button class="rst" title="Default" data-rst="${k}">↺</button></div>`;
      }
      return `<div class="srow"><div class="shead"><span class="slabel">${esc(s.l)}</span><span class="sdef">def ${esc(fmt(s, s.d))}</span>
          <button class="rst" title="Default" data-rst="${k}">↺</button></div>
        <div class="sctl"><input type="range" data-sk="${k}" data-kind="r" min="${esc(s.mn)}" max="${esc(s.mx)}" step="${esc(s.st)}">
          <input type="number" class="snum" data-sk="${k}" data-kind="n" min="${esc(s.mn)}" max="${esc(s.mx)}" step="${esc(s.st)}"></div></div>`;
    }
    function buildSettings(d) {
      st.BYK = {};
      st.groups = Array.isArray(d.g) ? d.g : [];
      (d.s || []).forEach((s) => { st.BYK[s.k] = s; });
      $('#settings', app).innerHTML = st.groups.map((g) => `
        <details class="card" data-group="${esc(g.i)}"><summary>${esc(g.t)}</summary>
          ${(d.s || []).filter((s) => s.g === g.i).map(settingRow).join('')}
          <button class="btn-ghost sm" data-rgroup="${esc(g.i)}">⟲ Bu qrupu default-a qaytar</button>
        </details>`).join('') || '<div class="muted small">Robot ayar siyahısı göndərmədi.</div>';
      (d.s || []).forEach((s) => reflect(s.k, s.v));
      st.settingsLoaded = true;
      applyProfile();
      drawGroupToggles();
    }
    function reflect(k, v) {
      const s = st.BYK[k];
      if (!s) return;
      s.v = v;
      $$(`[data-sk="${CSS.escape(k)}"]`, app).forEach((el) => {
        if (el.dataset.kind === 'b') el.checked = v >= 0.5;
        else if (el.dataset.kind === 'r') setRange(el, v);
        else el.value = v;
      });
      if (k === 'tankSpd') { setRange($('#spd', app), v); $('#spdO', app).textContent = v; $('#tspd', app).textContent = v; }
      if (/^(grp|elb)(Lo|Hi)$/.test(k)) servoLimits();
    }
    function setSet(k, v) {
      api('/set?k=' + encodeURIComponent(k) + '&v=' + encodeURIComponent(v)).then((t) => {
        const nv = parseFloat(t);
        if (!isNaN(nv)) reflect(k, nv);
        $('#svInd', app).textContent = '… saxlanılır';
      }).catch((e) => toast('Ayar yazılmadı: ' + e.message, 'error'));
    }
    function loadSettings() {
      if (st.settingsBusy) return;
      st.settingsBusy = true;
      T.json('/settings').then((d) => { st.settingsBusy = false; buildSettings(d); })
        .catch(() => { st.settingsBusy = false; if (st.online) setTimeout(loadSettings, 2000); });
    }

    // ---------- batareya kartı (yalnız robot "bat" göndərirsə görünür)
    function drawBattery() {
      const d = st.lastStatus || {};
      if (st.dockCap !== dockCapable()) drawModeGrid();
      const card = $('#cardBat', app);
      const has = typeof d.bat === 'number' && modOn('battery');
      const wasHidden = card.hidden;
      card.hidden = !has;
      if (wasHidden !== card.hidden) $('#sideCol', app).hidden = sideEmpty();
      if (!has) return;
      const p = clamp(Math.round(d.bat), 0, 100), chg = d.chg === 1 || d.chg === true;
      const cls = batClass(p, chg);
      $('#batBig', app).innerHTML = `${esc(p)} <small>%</small>`;
      $('#batBig', app).className = 'dist-big bat ' + cls;
      $('#batIco', app).className = 'bat-ico ' + cls;
      $('#batFill', app).style.width = Math.max(4, p) + '%';
      $('#batV', app).textContent = typeof d.vbat === 'number' ? d.vbat.toFixed(2) + ' V' : '—';
      $('#batChg', app).textContent = chg ? '⚡ GEDİR' : 'YOX';
      $('#batDock', app).textContent = d.dock ? 'Dok: ' + d.dock : (p < 20 && !chg ? 'Batareya azdır — “Şarja qayıt” rejimini seç.' : '');
    }

    // ---------- ESP32 sağlamlığı (status.esp göndərilirsə görünür)
    function drawEsp() {
      const e = (st.lastStatus || {}).esp;
      const card = $('#cardEsp', app);
      const was = card.hidden;
      card.hidden = !e || !modOn('esp');
      if (was !== card.hidden) $('#sideCol', app).hidden = sideEmpty();
      if (card.hidden) return;
      const t = typeof e.t === 'number' ? e.t : null;
      $('#espTemp', app).innerHTML = t != null ? `${esc(t.toFixed(1))} <small>°C</small>` : '— <small>°C</small>';
      $('#espTemp', app).className = 'dist-big esp ' + tempClass(t);
      $('#espBar', app).style.width = t != null ? clamp(t, 0, 100) + '%' : '0%';
      $('#espBar', app).className = tempClass(t);
      const up = typeof e.up === 'number' ? dur(Date.now() - e.up * 1000) : '—';
      $('#espKv', app).innerHTML = `
        <div><span>Gərginlik</span><b>${typeof e.v === 'number' ? esc(e.v.toFixed(2)) + ' V' : '<span class="muted">ölçülmür (bölücü yoxdur)</span>'}</b></div>
        <div><span>Son başlama</span><b class="${e.bo ? 'bad' : ''}">${esc(e.rst || '—')}</b></div>
        <div><span>Gərginlik düşməsi</span><b class="${e.bod ? 'bad' : ''}">${esc(e.bod || 0)} dəfə</b></div>
        <div><span>İşləyir</span><b>${esc(up)}</b></div>`;
    }

    // ---------- lazer
    function showLaser(on) {
      st.laser = !!on;
      const el = $('#laserState', app), b = $('#laserBtn', app);
      el.textContent = on ? '● YANIR' : '○ SÖNÜK';
      el.classList.toggle('on', !!on);
      b.textContent = on ? 'SÖNDÜR' : 'YANDIR';
      b.classList.toggle('warn', !!on);
    }
    function toggleLaser() {
      const want = !st.laser;
      st.laserBusy = Date.now() + 1500;
      showLaser(want);
      api('/laser?on=' + (want ? 1 : 0)).then((t) => showLaser(String(t) === '1'))
        .catch((e) => { showLaser(!want); toast('Lazer: ' + e.message, 'error'); });
    }

    // ---------- status poll
    function poll() {
      if (!st.online || st.pollBusy || document.hidden) return;
      st.pollBusy = true;
      T.json('/status').then((d) => {
        if (d.mode !== undefined && d.mode !== st.mode && Date.now() - st.lastSwitch > 1500) applyModeUI(d.mode);
        if (d.tankSpd !== undefined) { $('#tspd', app).textContent = d.tankSpd; if (document.activeElement !== $('#spd', app)) { setRange($('#spd', app), d.tankSpd); $('#spdO', app).textContent = d.tankSpd; } }
        $('#svInd', app).textContent = d.sv === 1 ? '✓ saxlanıldı' : d.sv === 0 ? '… saxlanılır' : '';
        if (st.mode === 0) { if (d.tankDir) $('#tdir', app).textContent = d.tankDir; }
        else {
          $('#tdir', app).textContent = d.status || 'AUTO';
          $('#autoStat', app).textContent = d.status || '—';
        }
        const okDist = typeof d.dist === 'number' && d.dist >= 0 && d.dist < 900;
        $('#autoDist', app).textContent = okDist ? d.dist + ' sm' : '—';
        $('#autoBar', app).classList.toggle('danger', st.mode === 1 && okDist && d.dist < 25);
        const big = $('#distBig', app);
        big.innerHTML = okDist ? `${esc(d.dist)} <small>sm</small>` : '— <small>sm</small>';
        big.classList.toggle('near', okDist && d.dist < 20);
        $('#distBar', app).style.width = okDist ? clamp(100 - (d.dist / 200) * 100, 2, 100) + '%' : '0%';
        if (Array.isArray(d.ir)) {
          $('#irRows', app).innerHTML = d.ir.map((p, i) => {
            const blk = Array.isArray(d.blk) ? d.blk[i] : null;
            const names = ['S1 · ORTA', 'S2 · SOL', 'S3 · SAĞ'];
            return `<div class="ir-row"><div class="ir-name">${esc(names[i] || 'S' + (i + 1))}</div>
              <div class="bar"><i style="width:${clamp(Number(p) || 0, 0, 100)}%"></i></div>
              <div class="ir-pct">${esc((Number(p) || 0).toFixed(1))}%</div>
              <div class="ir-tag ${blk == null ? '' : blk ? 'black' : 'white'}">${blk == null ? '—' : blk ? 'QARA' : 'AĞ'}</div></div>`;
          }).join('');
        }
        if (d.gripAngle !== undefined && document.activeElement !== $('#grip', app)) { setRange($('#grip', app), d.gripAngle); showServo('grip', d.gripAngle); }
        if (d.elbowAngle !== undefined && document.activeElement !== $('#elbow', app)) { setRange($('#elbow', app), d.elbowAngle); showServo('elbow', d.elbowAngle); }
        if (d.laser !== undefined && Date.now() > (st.laserBusy || 0)) showLaser(d.laser === 1 || d.laser === true);
        st.lastStatus = d;
        drawBattery();
        drawEsp();
      }).catch(() => {}).then(() => { st.pollBusy = false; });
    }

    function onOnline() {
      st.settingsLoaded = false;
      T.json('/status').then((d) => { if (d.mode !== undefined) applyModeUI(d.mode); }).catch(() => {});
      loadSettings();
    }

    // ---------- customization
    function loadDraft() {
      st.draft = JSON.parse(JSON.stringify(profile()));
      st.draft.modes = st.draft.modes || {};
      st.draft.modules = st.draft.modules || {};
      st.draft.hiddenGroups = st.draft.hiddenGroups || [];
      st.dirty = false;
      drawCustom();
    }
    function markDirty() { st.dirty = true; $('#saveState', app).textContent = 'Yadda saxlanmamış dəyişikliklər var'; }
    function opt(name, desc, attr, checked, disabled) {
      return `<div class="opt"><div class="txt"><b>${esc(name)}</b><span>${esc(desc)}</span></div>
        <label class="tgl"><input type="checkbox" ${attr} ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span></span></label></div>`;
    }
    function drawCustom() {
      const d = st.draft;
      if (!d) return;
      const r = robot();
      $('#pName', app).value = d.name || '';
      $('#pName', app).placeholder = (r && r.name) || id;
      $('#swatches', app).innerHTML = COLORS.map((c) =>
        `<button class="sw ${d.color === c ? 'sel' : ''}" data-color="${c}" style="--c:${c}" title="${c}"></button>`).join('');
      $('#pModes', app).innerHTML = Hub.modes.map((m) => {
        const can = capsAllow(caps(), m.key);
        return opt(m.name + (can ? '' : ' — ' + (CAPS_WHY[m.key] || 'sensor yoxdur')), MODE_DESC[m.key] || '', `data-pmode="${esc(m.key)}"`,
          m.id === 0 || (can && d.modes[m.key] !== false), m.id === 0 || !can);
      }).join('');
      $('#pModules', app).innerHTML = MODULES.map((m) => opt(m.name, m.desc, `data-pmod="${m.key}"`, d.modules[m.key] !== false)).join('');
      drawGroupToggles();
      $('#saveState', app).textContent = st.dirty ? 'Yadda saxlanmamış dəyişikliklər var' : (profile().updated ? 'Son dəyişiklik: ' + ago(profile().updated) : 'Default profil');
    }
    function drawGroupToggles() {
      const box = $('#pGroups', app);
      if (!box || !st.draft) return;
      if (!st.settingsLoaded || !st.groups.length) {
        box.innerHTML = '<div class="muted small">Robot onlayn olanda onun ayar qrupları burada görünəcək.</div>';
        return;
      }
      const hidden = new Set(st.draft.hiddenGroups);
      box.innerHTML = st.groups.map((g) => opt(g.t, 'Ayarlar panelində göstər', `data-pgroup="${esc(g.i)}"`, !hidden.has(g.i))).join('');
    }

    // ---------- info tab
    function drawInfo() {
      const r = robot();
      const s = st.lastStatus || {};
      const last = (r && r.last) || {};
      $('#infoKv', app).innerHTML = `
        <dt>ID</dt><dd>${esc(id)}</dd>
        <dt>Nickname</dt><dd>${esc((r && r.nick) || '—')}</dd>
        <dt>Sensorlar</dt><dd><div class="chips">${capsChips(r && r.caps)}</div></dd>
        <dt>Kilid</dt><dd>${T.isSim ? 'simulyasiya' : r && r.lock === false ? 'parolsuz robot' : 'parolla qorunur'}</dd>
        <dt>Vəziyyət</dt><dd>${r && r.on ? 'onlayn' : 'oflayn'}</dd>
        <dt>Firmware</dt><dd>${esc((r && r.fw) || '—')}</dd>
        <dt>Qoşulub</dt><dd>${r && r.on ? esc(dur(r.since)) + ' əvvəl' : '—'}</dd>
        <dt>Son görülmə</dt><dd>${r && !r.on ? esc(ago(r.lastSeen)) : 'indi'}</dd>
        <dt>Gecikmə</dt><dd>${r && r.rtt != null ? esc(r.rtt) + ' ms' : '—'}</dd>
        <dt>Wi-Fi</dt><dd>${esc(s.sta || '—')} · ${esc(s.rssi != null ? s.rssi : (last.rssi != null ? last.rssi : '—'))} dBm</dd>
        <dt>Rejim</dt><dd>${esc(last.mode != null ? Hub.modeName(last.mode) : '—')}</dd>
        <dt>ESP32</dt><dd>${s.esp ? (s.esp.t != null ? esc(s.esp.t.toFixed(1)) + ' °C' : '—') + (s.esp.v != null ? ' · ' + esc(s.esp.v.toFixed(2)) + ' V' : '') + ' · son başlama: ' + esc(s.esp.rst || '—') + (s.esp.bod ? ' · gərginlik düşməsi ' + esc(s.esp.bod) + ' dəfə' : '') : '—'}</dd>
        <dt>Batareya</dt><dd>${typeof s.bat === 'number' ? esc(s.bat) + '%' + (typeof s.vbat === 'number' ? ' · ' + esc(s.vbat.toFixed(2)) + ' V' : '') + (s.chg ? ' · ⚡ şarj olunur' : '') : '—'}</dd>
        <dt>Baxanlar</dt><dd>${r ? esc(r.viewers) : 0}</dd>`;
    }

    return {
      title: id,
      html: `
<div class="crumbs"><a href="${T.back}" data-link>${esc(T.backLabel)}</a> / <span id="cCrumb">${esc(id)}</span></div>
<div class="ctrl-head">
  <div class="ravatar" id="cAvatar">?</div>
  <div><h1 id="cName">${esc(id)}</h1>
    <div class="row" style="margin-top:4px"><span class="rid">${esc(id)}</span>
      <span class="pill off" id="cOn">○</span><span class="muted small" id="cRtt"></span><span class="muted small" id="cViewers"></span></div></div>
  <div class="right" ${T.isSim ? 'hidden' : ''}>
    <button class="btn-ghost sm" id="lockBtn" hidden title="Bu cihazda robotun sessiyasını bağla">🔒 Kilidlə</button>
    <a class="btn-ghost sm" href="/robots" data-link>← Bütün robotlar</a></div>
</div>
<div class="tabs" id="tabs">
  <button data-tab="control" class="active">🎮 İdarəetmə</button>
  <button data-tab="custom">🧩 Fərdiləşdirmə</button>
  <button data-tab="info">ℹ Məlumat</button>
</div>
<div class="offline-banner" id="offBanner" hidden></div>

<section data-pane="control">
  <div class="ctrl-grid">
    <div class="col">
      <div class="card">
        <h3>Sürüş rejimi</h3>
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <span class="muted small">Aktiv rejim</span><b id="modeLabel" style="font-family:var(--disp);font-size:.8rem;color:var(--acc);letter-spacing:1px">—</b></div>
        <div class="mode-grid" id="modeGrid"></div>
        <div class="auto-bar" id="autoBar" hidden>
          <div><div class="label">VƏZİYYƏT</div><div class="val" id="autoStat">—</div></div>
          <div style="text-align:right"><div class="label">MƏSAFƏ</div><div class="val" id="autoDist" style="color:var(--acc)">—</div></div>
        </div>
      </div>
      <div class="card">
        <h3>Tank drive</h3>
        <div class="sbar"><div>İSTİQAMƏT: <b id="tdir">STOP</b></div><div>SÜRƏT: <b id="tspd">—</b></div></div>
        <div class="slrow"><label>SÜRƏT</label><input type="range" id="spd" min="60" max="255" value="180"><output id="spdO">180</output></div>
        <div class="dpad" id="dpad">
          <div class="dbtn blank"></div><div class="dbtn" data-dir="F">▲</div><div class="dbtn blank"></div>
          <div class="dbtn" data-dir="L">◀</div><div class="dbtn stop" data-dir="S">STOP</div><div class="dbtn" data-dir="R">▶</div>
          <div class="dbtn blank"></div><div class="dbtn" data-dir="B">▼</div><div class="dbtn blank"></div>
        </div>
        <div class="hint">Klaviatura: ↑ ↓ ← → və ya W A S D · Boşluq = STOP · Esc = əl idarəsinə qayıt</div>
      </div>
    </div>
    <div class="col" id="sideCol">
      <div class="card" id="cardBat" hidden>
        <h3>Batareya / şarj</h3>
        <div class="bat-big"><div class="bat-ico" id="batIco"><i id="batFill"></i></div><div class="dist-big" id="batBig">— <small>%</small></div></div>
        <div class="sbar"><div>GƏRGİNLİK: <b id="batV">—</b></div><div>ŞARJ: <b id="batChg">—</b></div></div>
        <div class="hint" id="batDock"></div>
      </div>
      <div class="card" id="cardEsp" hidden>
        <h3>ESP32</h3>
        <div class="dist-big" id="espTemp">— <small>°C</small></div>
        <div class="bar"><i id="espBar"></i></div>
        <div class="kv esp-kv" id="espKv"></div>
        <div class="hint">Temperatur çipin daxili sensorundandır (otaqdan ~10–20 °C isti olur, 80 °C-dən yuxarı təhlükəlidir).
          ESP32-S3 öz gərginliyini əlavə hardware olmadan ölçə bilmir; gərginlik düşəndə robot yenidən başlayır və bu burada görünür.</div>
      </div>
      <div class="card" id="cardDist">
        <h3>Ultrasəs məsafə (HC-SR04)</h3>
        <div class="dist-big" id="distBig">— <small>sm</small></div>
        <div class="bar"><i id="distBar"></i></div>
        <div class="hint">Zolaq dolduqca maneə yaxınlaşır (0–200 sm)</div>
      </div>
      <div class="card" id="cardIr">
        <h3>IR sensorlar</h3>
        <div id="irRows"><div class="muted small">Məlumat gözlənilir…</div></div>
      </div>
      <div class="card" id="cardServo">
        <h3>Servo</h3>
        <div class="servo-vals"><div><span>GRIPPER</span><b id="gripV" style="color:var(--srv1)">90°</b></div>
          <div><span>ELBOW</span><b id="elbowV" style="color:var(--srv2)">90°</b></div></div>
        <div class="slrow"><label>GRIPPER</label><input type="range" id="grip" min="0" max="180" value="90" style="--c:var(--srv1)"><output id="gripO">90</output></div>
        <div class="slrow"><label>ELBOW</label><input type="range" id="elbow" min="0" max="180" value="90" style="--c:var(--srv2)"><output id="elbowO">90</output></div>
        <button class="btn-ghost sm" id="centerBtn" style="width:100%">⟲ Mərkəzə gətir (90°)</button>
      </div>
      <div class="card" id="cardLaser" hidden>
        <h3>Lazer</h3>
        <div class="laser-row"><div class="laser-state" id="laserState">○ SÖNÜK</div>
          <button class="btn-ghost laser-btn" id="laserBtn">YANDIR</button></div>
        <div class="hint">Robotun kodunda <code>HAS_LASER = true</code> olanda görünür. Lazeri gözə tutmayın.
          Sayt bağlantısı kəsiləndə robot lazeri özü söndürür.</div>
      </div>
    </div>
  </div>
  <div id="settingsWrap" style="margin-top:22px">
    <div class="page-head" style="margin-bottom:12px"><h2 style="font-family:var(--disp);font-size:1rem;letter-spacing:2px">⚙ Robot ayarları</h2>
      <span class="muted small" id="svInd"></span></div>
    <div class="grid g2" id="settings"><div class="muted small">Robot onlayn olanda ayarlar yüklənəcək.</div></div>
    <div class="row" style="margin-top:14px"><button class="btn-ghost sm warn" data-rgroup="all">⟲ Bütün ayarları default-a qaytar</button></div>
  </div>
</section>

<section data-pane="custom" hidden>
  <div class="grid g2">
    <div class="col">
      <div class="card">
        <h3>Görünüş</h3>
        <div class="field"><label for="pName">Görünən ad</label><input class="input" id="pName" maxlength="40"></div>
        <div class="field"><label>Rəng</label><div class="swatches" id="swatches"></div></div>
      </div>
      <div class="card">
        <h3>Hazır şablonlar</h3>
        <div class="row">${Object.entries(PRESETS).map(([k, p]) => `<button class="btn-ghost sm" data-preset="${k}">${esc(p.label)}</button>`).join('')}</div>
        <p class="muted small" style="margin-top:10px">Şablon yalnız formu doldurur — tətbiq etmək üçün “Yadda saxla” düyməsini bas.</p>
      </div>
      <div class="card">
        <h3>Ayar qrupları</h3>
        <div id="pGroups"></div>
      </div>
    </div>
    <div class="col">
      <div class="card"><h3>Sürüş rejimləri</h3><div id="pModes"></div></div>
      <div class="card"><h3>Modullar / panellər</h3><div id="pModules"></div></div>
    </div>
  </div>
  <div class="save-bar">
    <span class="muted small" id="saveState" style="margin-right:auto"></span>
    <button class="btn-ghost" id="pReset">Dəyişiklikləri ləğv et</button>
    <button class="btn" id="pSave">Yadda saxla</button>
  </div>
  <p class="muted small" style="margin-top:12px">Fərdiləşdirmə serverdə saxlanılır və bu robota baxan hər kəs üçün tətbiq olunur.
    Söndürülmüş rejimlər serverdə də bloklanır; robot hazırda söndürülmüş rejimdədirsə, avtomatik əl idarəsinə (STOP) keçirilir.</p>
</section>

<section data-pane="info" hidden>
  <div class="grid g2">
    <div class="card"><h3>Robot</h3><dl class="kv" id="infoKv"></dl></div>
    <div class="card" ${T.isSim ? 'hidden' : ''}><h3>Təhlükə zonası</h3>
      <p class="muted small" style="margin-bottom:12px">Oflayn robotu siyahıdan və profilini serverdən sil. Robot yenidən qoşulsa, default profillə geri gələcək.</p>
      <button class="btn-ghost warn" id="forgetBtn">Robotu siyahıdan sil</button></div>
  </div>
</section>`,

      mount(root) {
        app = root;
        T.watch(true);

        // tabs
        listen($('#tabs', app), 'click', (e) => {
          const b = e.target.closest('[data-tab]');
          if (!b) return;
          $$('[data-tab]', app).forEach((x) => x.classList.toggle('active', x === b));
          $$('[data-pane]', app).forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
          if (b.dataset.tab !== 'control') stopAll();
        });

        // modes
        listen($('#modeGrid', app), 'click', (e) => { const b = e.target.closest('[data-mode]'); if (b) switchMode(Number(b.dataset.mode)); });

        // d-pad (pointer events: mouse + touch + pen)
        $$('[data-dir]', app).forEach((el) => {
          el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) { /* */ } press(el.dataset.dir, el); });
          const up = () => release(el);
          el.addEventListener('pointerup', up);
          el.addEventListener('pointercancel', up);
          el.addEventListener('lostpointercapture', () => { if (el.classList.contains('on')) release(el); });
        });
        const KM = { ArrowUp: 'F', ArrowDown: 'B', ArrowLeft: 'L', ArrowRight: 'R', w: 'F', s: 'B', a: 'L', d: 'R', W: 'F', S: 'B', A: 'L', D: 'R', ' ': 'S' };
        const btnOf = (dir) => $(`[data-dir="${dir}"]`, app);
        listen(document, 'keydown', (e) => {
          if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
          if ($('[data-pane="control"]', app).hidden) return;
          if (e.key === 'Escape') { switchMode(0); return; }
          const dir = KM[e.key];
          if (!dir || st.mode !== 0) return;
          e.preventDefault();
          if (e.repeat) return;
          press(dir, btnOf(dir));
        });
        listen(document, 'keyup', (e) => {
          const dir = KM[e.key];
          if (!dir || dir === 'S') { if (dir === 'S') btnOf('S').classList.remove('on'); return; }
          const el = btnOf(dir);
          if (el.classList.contains('on')) release(el);
        });
        listen(window, 'blur', stopAll);
        listen(document, 'visibilitychange', () => { if (document.hidden) stopAll(); });

        // speed + servo
        listen($('#spd', app), 'input', (e) => {
          const v = e.target.value;
          setRange(e.target, v);
          $('#spdO', app).textContent = v; $('#tspd', app).textContent = v;
          sendThrottled('spd', '/tank?spd=' + v);
          if (st.BYK.tankSpd) st.BYK.tankSpd.v = Number(v);
        });
        ['grip', 'elbow'].forEach((w) => listen($('#' + w, app), 'input', (e) => {
          const v = Number(e.target.value);
          setRange(e.target, v); showServo(w, v);
          sendThrottled(w, '/servo?' + w + '=' + v);
        }));
        listen($('#centerBtn', app), 'click', () => {
          ['grip', 'elbow'].forEach((w) => { setRange($('#' + w, app), 90); showServo(w, 90); });
          api('/servo?grip=90').catch(() => {}); api('/servo?elbow=90').catch(() => {});
        });

        // robot settings (event delegation)
        const sbox = $('#settingsWrap', app);
        listen(sbox, 'input', (e) => {
          const el = e.target, k = el.dataset.sk;
          if (!k || el.dataset.kind !== 'r') return;
          const v = parseFloat(el.value);
          setRange(el, v);
          const n = $(`[data-sk="${CSS.escape(k)}"][data-kind="n"]`, app); if (n) n.value = v;
          clearTimeout(st.setT[k]);
          st.setT[k] = setTimeout(() => setSet(k, v), 200);
        });
        listen(sbox, 'change', (e) => {
          const el = e.target, k = el.dataset.sk;
          if (!k) return;
          if (el.dataset.kind === 'b') setSet(k, el.checked ? 1 : 0);
          else if (el.dataset.kind === 'n') { const v = parseFloat(el.value); if (!isNaN(v)) setSet(k, v); }
        });
        listen(sbox, 'click', (e) => {
          const r = e.target.closest('[data-rst]');
          if (r && st.BYK[r.dataset.rst]) { setSet(r.dataset.rst, st.BYK[r.dataset.rst].d); return; }
          const g = e.target.closest('[data-rgroup]');
          if (!g) return;
          const all = g.dataset.rgroup === 'all';
          if (!confirm(all ? 'Bütün ayarlar default-a qaytarılsın?' : 'Bu qrupun ayarları default-a qaytarılsın?')) return;
          api('/reset?g=' + encodeURIComponent(g.dataset.rgroup)).then(() => T.json('/settings'))
            .then((d) => (d.s || []).forEach((s) => reflect(s.k, s.v))).catch((er) => toast('Sıfırlanmadı: ' + er.message, 'error'));
        });

        // customization
        const cust = $('[data-pane="custom"]', app);
        listen($('#pName', app), 'input', (e) => { st.draft.name = e.target.value; markDirty(); });
        listen(cust, 'click', (e) => {
          const sw = e.target.closest('[data-color]');
          if (sw) { st.draft.color = sw.dataset.color; markDirty(); $$('.sw', app).forEach((x) => x.classList.toggle('sel', x === sw)); return; }
          const pr = e.target.closest('[data-preset]');
          if (pr) {
            const p = PRESETS[pr.dataset.preset];
            st.draft.modes = { ...p.modes }; st.draft.modules = { ...p.modules };
            markDirty(); drawCustom(); markDirty();
          }
        });
        listen(cust, 'change', (e) => {
          const el = e.target;
          if (el.dataset.pmode) { st.draft.modes[el.dataset.pmode] = el.checked; markDirty(); }
          else if (el.dataset.pmod) { st.draft.modules[el.dataset.pmod] = el.checked; markDirty(); }
          else if (el.dataset.pgroup) {
            const set = new Set(st.draft.hiddenGroups);
            if (el.checked) set.delete(el.dataset.pgroup); else set.add(el.dataset.pgroup);
            st.draft.hiddenGroups = [...set]; markDirty();
          }
        });
        listen($('#pSave', app), 'click', () => {
          T.saveProfile({ name: st.draft.name, color: st.draft.color, modes: st.draft.modes, modules: st.draft.modules, hiddenGroups: st.draft.hiddenGroups });
          st.dirty = false;
          $('#saveState', app).textContent = 'Göndərilir…';
        });
        listen($('#pReset', app), 'click', () => loadDraft());
        listen($('#lockBtn', app), 'click', () => { stopAll(); T.lock(); });
        listen($('#laserBtn', app), 'click', toggleLaser);
        listen($('#forgetBtn', app), 'click', () => {
          if (!confirm('Robot siyahıdan silinsin?')) return;
          T.forget();
          go('/robots');
        });

        // hub updates
        const sync = () => {
          const r = robot();
          const on = !!(r && r.on && T.ready());
          if (on && !st.online) { st.online = true; onOnline(); }
          if (!on && st.online) { st.online = false; stopRepeat(); st.tLast = ''; }
          $('#dpad', app).classList.toggle('disabled', !on || st.mode !== 0);
          const key = JSON.stringify(r ? [r.profile, r.caps] : null);
          if (key !== st.profKey) { st.profKey = key; applyProfile(); }
          drawHeader();
        };
        st.cleanup.push(T.on((t) => { if (t === 'robots' || t === 'unlock' || t === 'conn') sync(); }));
        st.pollT = setInterval(poll, 600);
        st.infoT = setInterval(() => { drawInfo(); }, 5000);
        applyModeUI(0);
        loadDraft();
        sync();
      },

      unmount() {
        stopAll();
        clearInterval(st.pollT); clearInterval(st.infoT);
        Object.values(st.thrT).forEach(clearTimeout);
        Object.values(st.setT).forEach(clearTimeout);
        st.cleanup.forEach((f) => f());
        T.watch(false);
      },
    };
  }

  function GuidePage() {
    return {
      title: 'Qoşulma bələdçisi',
      html: `
<div class="doc">
  <div class="crumbs">SMARS Hub</div>
  <h1 style="font-family:var(--disp);letter-spacing:2px;font-size:1.6rem;margin-bottom:10px">Qoşulma bələdçisi</h1>
  <p class="lead">Serveri Railway-ə yerləşdirmək və SMARS robotlarını ona qoşmaq üçün addımlar.</p>

  <h2>1. Serveri Railway-ə yerləşdir</h2>
  <ol>
    <li>Layihəni GitHub repozitoriyasına yüklə (<code>node_modules</code> və <code>data/</code> yüklənmir).</li>
    <li><a href="https://railway.com" target="_blank" rel="noopener">railway.com</a> → <b>New Project → Deploy from GitHub repo</b>.</li>
    <li>Servis → <b>Variables</b>:
      <table><tr><th>Ad</th><th>Dəyər</th></tr>
        <tr><td><code>ROBOT_KEY</code></td><td>robotların gizli açarı, min. 12 simvol (<code>openssl rand -hex 16</code>)</td></tr>
        <tr><td><code>UI_PASSWORD</code></td><td>istəyə bağlı <b>admin parolu</b> (min. 6): bütün robotların kilidini açır. Robotlar siyahısı onsuz da hamıya açıqdır</td></tr>
        <tr><td><code>DATA_DIR</code></td><td>istəyə bağlı: <code>/data</code> (aşağıdakı Volume ilə)</td></tr></table></li>
    <li><b>Fərdiləşdirmələr itməsin deyə:</b> servisə <b>Volume</b> əlavə et, mount path <code>/data</code>, və <code>DATA_DIR=/data</code> yaz. Volume olmasa, profillər hər deploy-da sıfırlanır.</li>
    <li><b>Settings → Networking → Generate Domain</b>. Yoxlama: <code>https://SƏNİN-DOMEN/healthz</code> → <code>{"ok":true,"configured":true}</code>.</li>
  </ol>

  <h2>2. Robotu qoş (ESP32 firmware)</h2>
  <p>ESP32 kodunun əvvəlində robotun kimliyini, parolunu və taxılmış modulları yaz:</p>
<pre>const char* const ROBOT_ID         = "smars-01";     // unikal: hərf, rəqəm, - _ (maks. 32)
const char* const ROBOT_NICK       = "Kürək SMARS";  // saytda görünən ad
const char* const CONTROL_PASSWORD = "parol123";     // saytdan idarə üçün parol ("" = parolsuz)

const bool HAS_IR         = true;   // 3 × IR — false: line following və arena görünmür
const bool HAS_ULTRASONIC = true;   // HC-SR04 — false: maneədən qaçma və arena görünmür
const bool HAS_SHOVEL     = true;   // kürək (shovel)
const bool HAS_SERVO_ARM  = true;   // gripper + elbow
const bool HAS_LASER      = false;  // lazer (GPIO5) — true: saytda YANDIR / SÖNDÜR düyməsi</pre>
  <p><b>Lazer GPIO5-dədir</b>, default kodda isə 3-cü IR sensor da GPIO5-dədir. Lazerli robotda ya <code>HAS_IR = false</code> et,
     ya da IR S3-ü başqa ADC pinə köçür — əks halda kod kompilyasiya olunmur (bilərəkdən).</p>
  <p>Robot serverə <code>wss://SƏNİN-DOMEN/ws/robot?id=smars-01</code> ünvanına <code>Authorization: Bearer &lt;ROBOT_KEY&gt;</code>
     başlığı ilə qoşulur və dərhal <code>hello</code> göndərir:</p>
<pre>{"t":"hello","fw":"2.1-hub","id":"smars-01","name":"Kürək SMARS","lock":true,"pwtag":"…",
 "caps":{"ir":0,"us":true,"shovel":true,"servo":true,"laser":true,"battery":false,"dock":false}}</pre>
  <ul>
    <li><b>Siyahı hamıya açıqdır</b>: nickname, sensorlar (caps), rejim, məsafə, Wi-Fi.</li>
    <li><b>İdarə üçün parol</b>: robotun üzərinə basanda parol soruşulur. Server parolu robota göndərir
      (<code>R|gid|/auth?pw=…</code>), robot <code>200</code> (düz) və ya <code>403</code> (səhv) qaytarır. Server parolu saxlamır;
      uğurlu girişdən sonra brauzerə 12 saatlıq sessiya verilir. Robotun parolu dəyişəndə (<code>pwtag</code> fərqli olur) köhnə sessiyalar bağlanır.</li>
    <li><b>Sensorlar</b>: IR yoxdursa line following, arena və şarja qayıt; HC-SR04 yoxdursa maneədən qaçma və arena;
      servo yoxdursa servo paneli; lazer yoxdursa lazer düyməsi saytda görünmür və serverdə də bloklanır (409).</li>
  </ul>
  <p>ID göndərməyən köhnə firmware <code>smars-1</code> adı ilə qeydə alınır; parolu dəstəkləmədiyi üçün onu yalnız admin parolu açır.</p>

  <h2>3. Protokol (firmware ilə eyni)</h2>
  <table>
    <tr><th>İstiqamət</th><th>Format</th></tr>
    <tr><td>Server → robot</td><td><code>R|&lt;gid&gt;|/yol?a=1&amp;b=2</code></td></tr>
    <tr><td>Robot → server</td><td><code>{"t":"res","id":&lt;gid&gt;,"c":200,"d":&lt;cavab&gt;}</code></td></tr>
    <tr><td>Robot → server</td><td><code>{"t":"hello","fw","id","name","lock","pwtag","caps"}</code></td></tr>
  </table>
  <p>Saytdan göndərilə bilən yollar: <code>/tank /mode /servo /laser /status /settings /set /reset</code>; <code>/auth</code>-u yalnız server özü çağırır.
     Server hər robotdan 4 saniyədən bir <code>/status</code> soruşur ki, siyahıda rejim, məsafə və Wi-Fi görünsün.</p>
  <table>
    <tr><th>Yol</th><th>Nümunə</th></tr>
    <tr><td><code>/mode</code></td><td><code>m=0</code> əl · <code>1</code> maneədən qaçma · <code>2</code> line following · <code>3</code> arena · <code>4</code> şarja qayıt (şarj stansiyası dəsti)</td></tr>
    <tr><td><code>/tank</code></td><td><code>dir=F|B|L|R|S</code>, <code>spd=60..255</code></td></tr>
    <tr><td><code>/servo</code></td><td><code>grip=0..180</code>, <code>elbow=0..180</code></td></tr>
    <tr><td><code>/laser</code></td><td><code>on=1</code> yandır · <code>on=0</code> söndür · arqumentsiz = vəziyyət; cavab <code>"1"</code>/<code>"0"</code>. Lazer yoxdursa 409</td></tr>
    <tr><td><code>/status</code></td><td>JSON: <code>mode, status, dist, rssi, sta, tankDir, tankSpd, ir[], blk[], gripAngle, elbowAngle, laser, sv, nick, caps, esp</code> (<code>esp</code>: <code>t</code> çip temperaturu °C, <code>v</code> gərginlik — bölücü varsa, <code>rst</code> son başlama səbəbi, <code>bo</code>/<code>bod</code> gərginlik düşməsi); istəyə bağlı batareya: <code>bat</code> (%), <code>vbat</code> (V), <code>chg</code> (0/1), <code>dock</code> (vəziyyət mətni)</td></tr>
    <tr><td><code>/settings</code></td><td>JSON: <code>{"g":[{"i","t"}],"s":[{"k","l","t","d","mn","mx","st","v","g"}]}</code></td></tr>
    <tr><td><code>/auth</code></td><td><code>pw=…</code> → <code>200 OK</code> / <code>403</code> / <code>429</code> (çox səhv cəhd)</td></tr>
  </table>

  <h2>4. Simulyatorla sınaq (robotsuz)</h2>
<pre>npm install
ROBOT_KEY=test-robot-key-123 npm start
# ikinci terminalda — 3 virtual SMARS (parol: 1234; 2-ci robotda IR yoxdur):
ROBOT_KEY=test-robot-key-123 npm run sim -- --count 3 --pw 1234</pre>
  <p>Brauzerdə <code>http://localhost:3000/robots</code> aç, robotu seç və <code>1234</code> parolunu daxil et.</p>

  <h2>Problemlər</h2>
  <table>
    <tr><th>Əlamət</th><th>Həll</th></tr>
    <tr><td>“Server tənzimlənməyib”</td><td><code>ROBOT_KEY</code> (≥12) Variables-də yoxdur.</td></tr>
    <tr><td>“Parol yanlışdır”</td><td>Parol ESP32 kodundakı <code>CONTROL_PASSWORD</code>-dur. 6 səhv cəhddən sonra 10 dəqiqə gözlə.</td></tr>
    <tr><td>Line following / arena düyməsi yoxdur</td><td>Robot <code>HAS_IR = false</code> göndərir (və ya HC-SR04 yoxdur). Sensoru taxıb kodda <code>true</code> et.</td></tr>
    <tr><td>Robot siyahıda görünmür</td><td>Wi-Fi 2.4 GHz olmalıdır; host-da <code>https://</code> yazma; açar <code>ROBOT_KEY</code> ilə eyni olsun.</td></tr>
    <tr><td>İki robot bir-birini “atır”</td><td>Hər robota ayrı <code>id</code> ver.</td></tr>
    <tr><td>Fərdiləşdirmə deploy-dan sonra itir</td><td>Volume + <code>DATA_DIR=/data</code> əlavə et.</td></tr>
    <tr><td>“Rejim dəyişmədi: söndürülüb”</td><td>Həmin rejim Fərdiləşdirmə bölməsində bağlıdır.</td></tr>
  </table>
</div>`,
    };
  }

  function AboutPage() {
    return {
      title: 'Haqqında',
      html: `
<div class="doc">
  <div class="crumbs">SMARS Hub</div>
  <h1 style="font-family:var(--disp);letter-spacing:2px;font-size:1.6rem;margin-bottom:10px">Haqqında</h1>
  <p class="lead">SMARS Control Hub — SMARS robotlarını brauzerdən, internet üzərindən idarə etmək üçün açıq veb platformadır.</p>

  <h2>SMARS nədir?</h2>
  <p><b>SMARS</b> (Screwless/Screwed Modular Assemblable Robotic System) — təhsil məqsədli, 3D çap olunan, modul tırtıllı robotdur.
     Az detaldan ibarətdir, vintsiz yığılır və üzərinə sensor və alət modulları (ultrasəs sensoru, xətt sensorları, kürək, qısqac) taxmaq olur.
     SMARS 3D modelləri öz müəllifinin lisenziyası (CC BY-NC-SA) ilə yayılır.</p>

  <h2>Bu platforma nə edir?</h2>
  <div class="grid g2" style="margin:14px 0">
    <div class="card"><h4>Çox robot, bir sayt</h4><p class="muted small">Hər robot öz ID-si və nickname-i ilə qoşulur və hansı sensorlarının olduğunu bildirir. Siyahını hamı görür; robotu onun parolu ilə açıb idarə edirsən.</p></div>
    <div class="card"><h4>Robot üzrə fərdiləşdirmə</h4><p class="muted small">Line following, maneədən qaçma, arena, şarja qayıt rejimlərini və IR / ultrasəs / servo / batareya panellərini hər robot üçün ayrıca aç-söndür.</p></div>
    <div class="card"><h4>Real vaxt</h4><p class="muted small">WebSocket üzərindən aşağı gecikmə ilə əmrlər; status 0.6 saniyədən bir yenilənir.</p></div>
    <div class="card"><h4>Təhlükəsizlik</h4><p class="muted small">Robotlar gizli açarla qoşulur; hər robotu onun öz parolu qoruyur (parolu robot özü yoxlayır), səhv cəhd limiti, icazəli yollar siyahısı, sorğu sürəti limiti, ölü-adam dayanması.</p></div>
  </div>

  <h2>Texnologiya</h2>
  <ul>
    <li>Server: Node.js + <code>ws</code> (bir asılılıq), Railway-də işləyir.</li>
    <li>Sayt: build addımı olmayan vanilla JavaScript SPA (Ana səhifə, Robotlar, İdarəetmə, Bələdçi, Haqqında).</li>
    <li>Robot: ESP32 + SMARS şassisi, Wi-Fi üzərindən TLS WebSocket (<code>wss://</code>).</li>
  </ul>

  <h2>Təhlükəsizlik qeydləri</h2>
  <ul>
    <li>Əl rejimində robot 0.7 san ərzində yeni əmr almasa dayanır; tab gizlənəndə və ya pəncərədən çıxanda sayt STOP göndərir.</li>
    <li>Wi-Fi, cloud ünvanı, açar və zavod sıfırlaması saytdan dəyişdirilə bilməz — yalnız robotun yerli panelindən.</li>
    <li>Söndürülmüş rejimə keçid serverdə rədd edilir (403).</li>
  </ul>
</div>`,
    };
  }

  function NotFoundPage() {
    return {
      title: 'Tapılmadı',
      html: `<div class="empty" style="margin-top:40px"><div class="big">🧭</div><h2 style="font-family:var(--disp)">404</h2>
        <p style="margin:8px 0 16px">Bu səhifə tapılmadı.</p><a class="btn" href="/" data-link>Ana səhifəyə qayıt</a></div>`,
    };
  }

  // ================================================================ boot
  $('#year').textContent = new Date().getFullYear();
  $('#burger').addEventListener('click', () => $('#links').classList.toggle('open'));
  $('#logoutBtn').addEventListener('click', () => { Hub.lockAll(); toast('Robot sessiyaları bağlandı.', 'ok'); });
  window.addEventListener('unhandledrejection', (e) => e.preventDefault());
  Hub.start();
  render();
})();
