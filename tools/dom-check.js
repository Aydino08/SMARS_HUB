#!/usr/bin/env node
'use strict';
/*
 * Dev-only: saytın frontend-ini (public/app.js) jsdom-da real server + virtual robotlarla işlədir.
 *   cd <jsdom olan qovluq> && npm i jsdom ws
 *   NODE_PATH=<o qovluq>/node_modules node tools/dom-check.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const PORT = 3991;
const KEY = 'test-robot-key-123';
const PW = '1234';                 // virtual robotların idarə parolu (ESP32-dəki CONTROL_PASSWORD kimi)
const root = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const errors = [];
let failed = 0;
const ok = (c, msg) => { console.log((c ? '  ✓ ' : '  ✗ ') + msg); if (!c) failed++; };

// robotun real vəziyyətini UI-dan asılı olmadan, ayrıca WebSocket ilə soruş
function robotMode(rid) {
  const WebSocket = require('ws');
  return new Promise((res) => {
    const s = new WebSocket(`ws://127.0.0.1:${PORT}/ws/ui`);
    s.on('open', () => s.send(JSON.stringify({ t: 'unlock', r: rid, pw: PW })));
    s.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'unlock' && m.ok) s.send(JSON.stringify({ t: 'req', id: 1, r: rid, p: '/status' }));
      if (m.t === 'res') { s.close(); res(typeof m.d === 'string' ? JSON.parse(m.d).mode : m.d.mode); }
    });
    setTimeout(() => res(null), 4000);
  });
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'hubdom-'));
  procs.push(spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: String(PORT), ROBOT_KEY: KEY, UI_PASSWORD: '', DATA_DIR: dataDir }, stdio: 'ignore' }));
  await sleep(600);
  procs.push(spawn(process.execPath, ['tools/sim-robot.js', '--url', `ws://127.0.0.1:${PORT}`, '--key', KEY, '--count', '3', '--name', 'SMARS', '--pw', PW], { cwd: root, stdio: 'ignore' }));
  await sleep(1500);

  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Could not load link|stylesheet|fonts\.googleapis/i.test(e.message)) errors.push('jsdomError: ' + e.message); });
  vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

  const base = `http://127.0.0.1:${PORT}`;
  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.CSS = w.CSS || {}; w.CSS.escape = w.CSS.escape || ((s) => String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c));
      w.scrollTo = () => {};
      // jsdom-da fetch yoxdur — Node-un fetch-i ilə əvəz et (yalnız test üçün)
      w.fetch = (u, o) => fetch(new URL(u, base), o);
      w.confirm = () => true;
      w.PointerEvent = w.PointerEvent || w.MouseEvent;
      w.HTMLFormElement.prototype.requestSubmit = w.HTMLFormElement.prototype.requestSubmit || function () { this.dispatchEvent(new w.Event('submit', { cancelable: true })); };
    },
  });
  const w = dom.window, d = w.document;
  const $ = (s) => d.querySelector(s);
  const $$ = (s) => [...d.querySelectorAll(s)];
  const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (_) { /* */ } await sleep(80); } return false; };
  const click = (el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const navTo = (href) => { const a = d.createElement('a'); a.href = href; a.setAttribute('data-link', ''); d.body.appendChild(a); click(a); a.remove(); };

  console.log('Ana səhifə');
  await waitFor(() => $('#app .hero'));
  ok(!!$('.hero h1'), 'hero render olundu');
  ok(await waitFor(() => $('#stOnline').textContent === '3'), 'onlayn robot sayı (/api/public) = ' + ($('#stOnline') || {}).textContent);
  ok($$('.links a[data-nav]').length === 5, 'nav linkləri (Simulyasiya daxil)');

  console.log('Robotlar (girişsiz siyahı)');
  navTo('/robots');
  ok(await waitFor(() => $$('.rcard').length === 3), 'siyahı parolsuz görünür: 3 robot kartı');
  ok(/3 robot onlayn/.test($('#connPill').textContent), 'nav pill: ' + $('#connPill').textContent);
  ok($('#logoutBtn').hidden, '"Kilidlə" düyməsi gizlidir (heç bir robot açılmayıb)');
  ok($$('.rcard .lock').length === 3 && $$('.rcard .lock.open').length === 0, 'hər kartda 🔒');
  const cardTxt = (id) => ($(`.rcard[href="/robot/${id}"]`) || {}).textContent || '';
  ok(/SMARS 1/.test(cardTxt('smars-sim-1')), 'kartda robotun nickname-i: SMARS 1');
  ok(/IR ×3/.test(cardTxt('smars-sim-1')) && /Kürək/.test(cardTxt('smars-sim-1')) && /Lazer/.test(cardTxt('smars-sim-1')), 'robot 1 sensorları: IR ×3, Kürək, Lazer');
  ok(!/Lazer/.test(cardTxt('smars-sim-2')), 'robot 2 kartında lazer yoxdur');
  ok(!/IR ×/.test(cardTxt('smars-sim-2')) && /HC-SR04/.test(cardTxt('smars-sim-2')) && !/Line following/.test(cardTxt('smars-sim-2')) && !/Arena/.test(cardTxt('smars-sim-2')),
    'robot 2 (IR yox): kartda line following və arena yoxdur');
  const q = $('#q'); q.value = 'sim-2'; q.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok($$('.rcard').length === 1, 'axtarış filtri');
  q.value = ''; q.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok(await waitFor(() => $$('.rcard .pill.mode').every((p) => p.textContent !== '…')), 'kartlarda rejim göstərilir');
  ok(await waitFor(() => $$('.rcard .pill.bat').length === 3), 'kartlarda batareya faizi göstərilir');
  ok($$('#diagBody tr').length === 4 && /instansiya/.test($('#diagBody').textContent) && /smars-sim-2/.test($('#diagBody').textContent),
    'diaqnostika: server instansiyası + hər robotun ID/MAC/qopma cədvəli');
  ok($$('.rcard .rwarn').length === 0, 'normal halda xəbərdarlıq yoxdur');
  ok(await waitFor(() => /🌡 \d+°C/.test(cardTxt('smars-sim-1')) && /3\.31 V/.test(cardTxt('smars-sim-1')), 6000), 'kartda ESP temperaturu və gərginliyi: ' + (cardTxt('smars-sim-1').match(/🌡 \d+°C/) || [''])[0]);
  ok(/gərginlik düşdü/.test(cardTxt('smars-sim-2')) && !/gərginlik düşdü/.test(cardTxt('smars-sim-1')), 'brownout olan robotun kartında "⚡ gərginlik düşdü"');

  console.log('Robotun kilidi');
  click($$('.rcard').find((c) => c.getAttribute('href') === '/robot/smars-sim-1'));
  ok(await waitFor(() => w.location.pathname === '/robot/smars-sim-1' && $('#ulForm')), 'robota basanda parol forması');
  ok(!$('#modeGrid'), 'kilid açılmadan idarə paneli yoxdur');
  $('#ulPw').value = 'səhv';
  $('#ulForm').requestSubmit();
  ok(await waitFor(() => /yanlış/i.test($('#ulMsg').textContent)), 'səhv parol: ' + $('#ulMsg').textContent);
  $('#ulPw').value = PW;
  $('#ulForm').requestSubmit();
  ok(await waitFor(() => $('#modeGrid')), 'düz parol → idarə paneli açıldı');
  ok(/smars-sim-1/.test(w.localStorage.getItem('smarsTok') || ''), 'sessiya bu cihazda yadda saxlanıldı (token, parol yox)');
  ok(!$('#logoutBtn').hidden && !$('#lockBtn').hidden, '"Kilidlə" düymələri görünür');

  console.log('İdarəetmə');
  ok(await waitFor(() => $('#cOn').textContent.includes('ONLAYN')), 'onlayn pill');
  ok(await waitFor(() => $$('[data-mode]').length === 5), '5 rejim düyməsi ("Şarja qayıt" daxil — firmware bat göndərir)');
  ok(await waitFor(() => $$('[data-group]').length === 4), 'robot ayarları yükləndi (4 qrup)');
  ok(await waitFor(() => /\d+/.test($('#distBig').textContent)), 'məsafə canlı: ' + $('#distBig').textContent.trim());
  ok(await waitFor(() => $$('#irRows .ir-row').length === 3), 'IR sətirləri');
  ok(await waitFor(() => !$('#cardBat').hidden && /\d+/.test($('#batBig').textContent) && /V$/.test($('#batV').textContent)),
    'batareya kartı: ' + $('#batBig').textContent.trim() + ' · ' + $('#batV').textContent);
  ok(await waitFor(() => !$('#cardEsp').hidden && /\d+\.\d °C/.test($('#espTemp').textContent) && /3\.31 V/.test($('#espKv').textContent)),
    'ESP32 kartı: ' + $('#espTemp').textContent.trim() + ', gərginlik 3.31 V, son başlama: ' + (($('#espKv').textContent.match(/elektrik verildi/) || ['?'])[0]));
  ok(await waitFor(() => !$('#cardLaser').hidden && /SÖNÜK/.test($('#laserState').textContent)), 'lazer kartı görünür (robotda lazer var): SÖNÜK');
  click($('#laserBtn'));
  ok(await waitFor(() => /YANIR/.test($('#laserState').textContent) && $('#laserBtn').textContent === 'SÖNDÜR'), 'YANDIR → lazer yanır');
  await sleep(1700);
  ok(/YANIR/.test($('#laserState').textContent), 'robotun statusu ilə təsdiqləndi (yanılı qalır)');
  click($('#laserBtn'));
  ok(await waitFor(() => /SÖNÜK/.test($('#laserState').textContent)), 'SÖNDÜR → lazer söndü');
  const F = $('[data-dir="F"]');
  F.dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
  ok(await waitFor(() => $('#tdir').textContent === 'İRƏLİ', 2000), 'F basılı → İRƏLİ');
  await sleep(900);
  ok($('#tdir').textContent === 'İRƏLİ', 'basılı saxlananda robot dayanmır (təkrar göndərilir)');
  F.dispatchEvent(new w.PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
  ok(await waitFor(() => $('#tdir').textContent === 'STOP', 2000), 'buraxanda STOP');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  ok(await waitFor(() => $('#tdir').textContent === 'SOL', 2000), 'klaviatura ← → SOL');
  d.dispatchEvent(new w.KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
  ok(await waitFor(() => $('#tdir').textContent === 'STOP', 2000), 'klaviatura buraxanda STOP');
  click($('[data-mode="2"]'));
  ok(await waitFor(() => $('#modeLabel').textContent === 'Line following' && !$('#autoBar').hidden), 'line following rejimi, avto panel görünür');
  ok($('#dpad').classList.contains('disabled'), 'avto rejimdə D-pad bağlıdır');
  const slider = $('[data-sk="obsDist"][data-kind="r"]');
  slider.value = '40'; slider.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok(await waitFor(() => $('[data-sk="obsDist"][data-kind="n"]').value === '40'), 'robot ayarı slider → rəqəm sahəsi');

  console.log('Fərdiləşdirmə');
  click($('[data-tab="custom"]'));
  ok(!$('[data-pane="custom"]').hidden && $('[data-pane="control"]').hidden, 'fərdiləşdirmə tabı');
  ok($('[data-pmode="manual"]').disabled, 'əl idarəsi həmişə açıq (söndürmək olmur)');
  ok(await waitFor(() => $$('[data-pgroup]').length === 4), 'ayar qrupu açarları');
  const ch = (sel, val) => { const el = $(sel); el.checked = val; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  ch('[data-pmode="line"]', false);
  ch('[data-pmod="servo"]', false);
  ch('[data-pmod="ir"]', false);
  ch('[data-pgroup="line"]', false);
  const n = $('#pName'); n.value = 'Kürək SMARS'; n.dispatchEvent(new w.Event('input', { bubbles: true }));
  click($('[data-color="#ff9f00"]'));
  ok(/saxlanmamış/.test($('#saveState').textContent), 'dəyişikliklər "saxlanmamış" kimi işarələnir');
  click($('#pSave'));
  ok(await waitFor(() => $('#cName').textContent === 'Kürək SMARS'), 'ad başlıqda yeniləndi');
  ok(await waitFor(() => $('#modeLabel').textContent === 'Əl idarəsi'), 'söndürülmüş rejimdəki robot əl idarəsinə qaytarıldı');
  ok(!$$('[data-mode]').some((b) => b.dataset.mode === '2'), 'line following düyməsi itdi');
  ok($('#cardServo').hidden && $('#cardIr').hidden && !$('#cardDist').hidden, 'servo + IR gizləndi, məsafə görünür');
  ok($('[data-group="line"]').hidden && !$('[data-group="obs"]').hidden, 'line ayar qrupu gizləndi');
  await sleep(600);
  const realMode = await robotMode('smars-sim-1');
  ok(realMode === 0, 'robotun özü də əl idarəsinə keçdi (status.mode=' + realMode + ')');
  click($('[data-preset="dozer"]'));
  ok($('[data-pmode="arena"]').checked && !$('[data-pmod="ir"]').checked, 'şablon formu doldurdu');
  click($('#pReset'));
  ok(!$('[data-pmode="line"]').checked, 'ləğv et → saxlanmış profilə qayıdır');

  console.log('IR-sız robot');
  navTo('/robot/smars-sim-2');
  ok(await waitFor(() => $('#ulForm')), 'robot 2: parol forması (hər robotun öz kilidi)');
  $('#ulPw').value = PW; $('#ulForm').requestSubmit();
  ok(await waitFor(() => $('#modeGrid') && $$('[data-mode]').length === 2), 'robot 2: yalnız əl idarəsi + maneədən qaçma (' + $$('[data-mode]').map((b) => b.textContent).join(', ') + ')');
  ok(await waitFor(() => $('#cardIr').hidden && $('#cardServo').hidden && !$('#cardDist').hidden), 'robot 2: IR və servo panelləri gizli, məsafə görünür');
  ok($('#cardLaser').hidden, 'robot 2: lazer yoxdur → lazer düyməsi də yoxdur');
  ok(await waitFor(() => /GƏRGİNLİK DÜŞDÜ/.test($('#espKv').textContent) && /3 dəfə/.test($('#espKv').textContent) && /ölçülmür/.test($('#espKv').textContent)),
    'robot 2 ESP kartı: brownout (3 dəfə), gərginlik ölçülmür');
  click($('[data-tab="custom"]'));
  ok($('[data-pmode="line"]').disabled && $('[data-pmode="arena"]').disabled && !$('[data-pmode="obstacle"]').disabled,
    'fərdiləşdirmədə line/arena söndürülüb (sensor yoxdur)');
  click($('[data-tab="info"]'));
  ok(/IR sensor|HC-SR04/.test($('#infoKv').textContent) && /parolla qorunur/.test($('#infoKv').textContent), 'məlumat tabında sensorlar və kilid');

  console.log('Siyahı / kilidləmə');
  click($('a[href="/robots"][data-link]'));
  ok(await waitFor(() => $$('.rcard').length === 3), 'robotlar səhifəsinə qayıdış');
  ok(await waitFor(() => ($('.rcard[href="/robot/smars-sim-1"] .pill.mode') || {}).textContent === 'Əl idarəsi', 1200),
    'kartdakı rejim 1.2 san ərzində "Əl idarəsi"-nə yeniləndi');
  ok($$('.rcard .lock.open').length === 2, 'açılmış 2 robotda 🔓');
  const card = $('.rcard[href="/robot/smars-sim-1"]');
  const chips = card ? [...card.querySelectorAll('.chip')].map((c) => c.textContent) : [];
  ok(card && card.textContent.includes('Kürək SMARS') && !chips.includes('Line following'),
    'kartda yeni ad və rejimlər: ' + (card ? card.querySelector('.rname').textContent + ' · ' + chips.join(', ') + ' · pill=' + (card.querySelector('.pill.mode') || {}).textContent : '?'));
  navTo('/guide'); ok(await waitFor(() => /Qoşulma bələdçisi/.test($('#app').textContent)), 'bələdçi səhifəsi');
  navTo('/about'); ok(await waitFor(() => /SMARS nədir/.test($('#app').textContent)), 'haqqında səhifəsi');
  navTo('/blabla'); ok(await waitFor(() => /404/.test($('#app').textContent)), '404 səhifəsi');
  navTo('/robots');
  click($('#logoutBtn'));
  ok(await waitFor(() => $$('.rcard .lock.open').length === 0 && $('#logoutBtn').hidden), '"Kilidlə" → bütün robotlar yenidən 🔒');
  ok(!/smars-sim/.test(w.localStorage.getItem('smarsTok') || ''), 'saxlanmış sessiyalar silindi');
  navTo('/robot/smars-sim-1');
  ok(await waitFor(() => $('#ulForm')), 'robot səhifəsi yenidən parol istəyir');

  console.log('Simulyasiya səhifəsi (girişsiz)');
  {
    // sim3d.js Node-da headless işləyir (jsdom WebGL/ES modul dəstəkləmir); səhifənin qalanı realdır
    const nodeFetch = globalThis.fetch;
    globalThis.fetch = (u, o) => nodeFetch(new URL(u, base), o);
    globalThis.localStorage = w.localStorage;
    const { createCanvas } = require('@napi-rs/canvas');
    const mod = await import(path.join(root, 'public', 'sim3d.js'));
    const hook = { load: async () => mod, opts: { headless: true, createCanvas } };
    w.__smarsSimTest = hook;
    navTo('/sim');
    ok(await waitFor(() => hook.instance && !$('#simLoading'), 8000), '3D simulyator yükləndi (CAD modelləri: smars.bin)');
    const sim = hook.instance;
    // real tempdə: panel əmri real vaxtla 150 ms-dən bir təkrarlayır, ölü-adam taymeri isə sim vaxtı ilə işləyir
    const run = async (sec) => { for (let t = 0; t < sec; t += 0.05) { sim.step(0.05); await sleep(50); } };
    ok(await waitFor(() => $('#cOn').textContent.includes('SİMULYASİYA')), 'panel simulyasiyaya qoşuldu');
    ok(await waitFor(() => $$('[data-mode]').length === 5), '5 rejim (konfiqurasiya A, "Şarja qayıt" daxil)');
    ok(await waitFor(() => $$('[data-group]').length === 7), 'simulyasiya ayarları yükləndi (7 qrup, "Batareya / şarj" daxil)');
    ok(await waitFor(() => $$('#irRows .ir-row').length === 3), 'IR sensorlar göstərilir');
    const p0 = sim.state();
    const F = $('[data-dir="F"]');
    F.dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true, pointerId: 2 }));
    await run(1.2);
    ok(await waitFor(() => $('#tdir').textContent === 'İRƏLİ', 2000), 'D-pad F → İRƏLİ');
    F.dispatchEvent(new w.PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));
    const p1 = sim.state();
    ok(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 150, `robot 3D səhnədə irəli getdi (${Math.hypot(p1.x - p0.x, p1.z - p0.z).toFixed(0)} mm)`);
    await run(1);
    ok(await waitFor(() => $('#tdir').textContent === 'STOP', 2000), 'buraxanda STOP');
    click($('[data-mode="2"]'));
    await run(3);
    ok(await waitFor(() => /XƏTT/.test($('#autoStat').textContent), 3000), 'line following: ' + $('#autoStat').textContent);
    ok(await waitFor(() => $$('#irRows .ir-tag.black').length >= 1, 3000), 'IR sensor qara xətti görür');
    click($('[data-mode="0"]'));
    ok(await waitFor(() => /\d/.test($('#simStats').textContent)), 'HUD statistikası: ' + $('#simStats').textContent.slice(0, 50));
    // fərdiləşdirmə simulyasiyada da işləyir
    click($('[data-tab="custom"]'));
    const ch = (sel, val) => { const el = $(sel); el.checked = val; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
    ch('[data-pmode="arena"]', false);
    click($('#pSave'));
    click($('[data-tab="control"]'));
    ok(await waitFor(() => !$$('[data-mode]').some((b) => b.dataset.mode === '3')), 'fərdiləşdirmə: arena düyməsi gizləndi');
    // şarj stansiyası səhnəsi: "Şarja qayıt" → robot oturur, şarj gedir, panel və HUD bunu göstərir
    const sc0 = $('#simScene'); sc0.value = 'station'; sc0.dispatchEvent(new w.Event('change', { bubbles: true }));
    await run(0.2);
    ok(sim.state().dockPose && sim.info().bat === 30, 'stansiya səhnəsi qurulub (batareya 30%)');
    click($('[data-mode="4"]'));
    await run(0.2);
    for (let i = 0; i < 60 && sim.state().dock !== 'docked'; i++) sim.step(0.25);
    ok(sim.state().dock === 'docked' && sim.state().det, `"Şarja qayıt": robot stansiyaya oturdu (DET=1, ${sim.state().dock})`);
    await run(0.6);
    ok(await waitFor(() => /GEDİR/.test($('#batChg').textContent), 3000), 'batareya kartı: şarj ⚡ GEDİR');
    ok(await waitFor(() => /ŞARJ OLUNUR/.test($('#autoStat').textContent), 3000), 'vəziyyət paneli: ' + $('#autoStat').textContent);
    ok(/⚡/.test($('#simStats').textContent), 'HUD-da şarj işarəsi');
    const bIn = $('#simBat'); bIn.value = '12'; bIn.dispatchEvent(new w.Event('input', { bubbles: true }));
    ok(sim.info().bat === 12, '🔋 sürgüsü batareyanı dəyişir');
    click($('[data-mode="0"]'));
    await run(0.2);
    // konfiqurasiya B (IR-sız) + arena səhnəsi
    const cfg = $('#simCfg'); cfg.value = 'B'; cfg.dispatchEvent(new w.Event('change', { bubbles: true }));
    ok(await waitFor(() => $('#cardIr').hidden && !$$('[data-mode]').some((b) => b.dataset.mode === '2' || b.dataset.mode === '4')),
      'konfiqurasiya B: IR paneli, line following və "Şarja qayıt" yoxdur');
    const sc = $('#simScene'); sc.value = 'arena'; sc.dispatchEvent(new w.Event('change', { bubbles: true }));
    await run(0.5);
    ok(await waitFor(() => /kub çıxarılıb: 0\/6/.test($('#simStats').textContent), 2000), 'arena səhnəsi: 6 kub');
    sc.value = 'line'; sc.dispatchEvent(new w.Event('change', { bubbles: true }));
    cfg.value = 'A'; cfg.dispatchEvent(new w.Event('change', { bubbles: true }));
    navTo('/');
    ok(await waitFor(() => $('.hero')), 'simulyasiyadan çıxış (destroy) xətasızdır');
    globalThis.fetch = nodeFetch;
  }

  ok(errors.length === 0, 'JS xətası yoxdur' + (errors.length ? ': ' + errors.join(' | ') : ''));
  dom.window.close();
  procs.forEach((p) => p.kill());
  console.log(failed ? `\n${failed} yoxlama UĞURSUZ` : '\nBütün frontend yoxlamaları keçdi ✓');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); process.exit(1); });
