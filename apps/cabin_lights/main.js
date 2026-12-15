'use strict';
/**
 * Cabin lights — BMW ambient for iDrive 7/8.
 * OEM colour slots + LIN overlays (turn glow / door red / hazard red).
 * No exterior strobe.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const AmbientMod = require('./ambient');
const { startFx } = require('./fx');

const PAGES = ['now', 'mode', 'slots', 'fx', 'safety'];
const PAGE_TITLE = {
  now: 'Сейчас',
  mode: 'Режим',
  slots: 'Цвета',
  fx: 'Эффекты',
  safety: 'Безопасность',
};
const APP_MODES = [
  { id: 'off', title: 'Выкл (штатно)' },
  { id: 'manual', title: 'Ручной цвет' },
  { id: 'drive', title: 'По режиму езды' },
  { id: 'rpm', title: 'По оборотам' },
];
const FX_TOGGLES = [
  { key: 'turnGlow', title: 'Поворотник — зелёное свечение' },
  { key: 'doorRed', title: 'Открытая дверь — красный миг' },
  { key: 'hazardRed', title: 'Аварийка — красный пульс' },
  { key: 'blinkBoth', title: 'Мигать обеими полосами двери' },
  { key: 'footwellDoor', title: 'Ноги: белый свет при открытой двери' },
];

function setPref(settings, log, key, value) {
  try { settings.set(key, value, 'user'); } catch (e) {
    try { settings.set(key, value); } catch (e2) {
      log.warn('settings.set: ' + (e2 && e2.message || e2));
    }
  }
}

mgu.run({
  async background(bg) {
    const amb = new AmbientMod.Ambient({
      settings: bg.settings,
      signals: bg.signals,
      log: bg.log,
    });
    await amb.start();
    amb.applyMode();

    const fx = await startFx(bg);

    let lastRpm = 0;
    bg.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
      statusEngineSpeed2: function (v) {
        const raw = v && v.actualValueRPMEngineCrankshaft;
        if (raw == null || raw === 65535) return;
        const rpm = raw * 0.25;
        const use = rpm < 400 ? 0 : rpm;
        lastRpm = use;
        if (bg.settings.get('mode') === 'rpm') amb.setRpmSlot(use);
      },
    }, bg.log).catch(function (e) { bg.log.warn('rpm bg: ' + e); });

    bg.onPanic(function (on) {
      amb.hold(on);
      if (fx && fx.hold) fx.hold(on);
      if (!on) amb.applyMode();
    });

    bg.log.info('cabin_lights background: OEM ambient + LIN fx');
    return { amb: amb, fx: fx, getRpm: function () { return lastRpm; } };
  },

  async start(ctx) {
    const { ui, settings, log, signals: sig } = ctx;
    const guard = function (name, fn) {
      return function () {
        try { return fn.apply(this, arguments); } catch (e) {
          log.error('error in ' + name + ': ' + (e && e.stack || e));
        }
      };
    };

    let shared = ctx.background;
    if (!shared) {
      const amb = new AmbientMod.Ambient({ settings: settings, signals: sig, log: log });
      await amb.start();
      const fx = await startFx({ settings: settings, signals: sig, log: log, dataDir: null });
      shared = { amb: amb, fx: fx, getRpm: function () { return 0; } };
      amb.applyMode();
    }
    const amb = shared.amb;
    const fx = shared.fx || {};

    let page = 'now';
    let modeIdx = 0;
    let slotIdx = Math.max(0, (Number(settings.get('manualSlot')) || 1) - 1);
    let fxIdx = 0;
    let flash = '';
    let flashAt = 0;
    let tick = 0;
    let demoRpm = 800;

    for (let i = 0; i < APP_MODES.length; i++) {
      if (APP_MODES[i].id === (settings.get('mode') || 'off')) { modeIdx = i; break; }
    }

    function say(msg) { flash = msg; flashAt = Date.now(); }

    function pageList() { return PAGES.slice(); }

    function cyclePage() {
      const list = pageList();
      let i = list.indexOf(page);
      if (i < 0) i = 0;
      page = list[(i + 1) % list.length];
    }

    function applyAppMode(id) {
      setPref(settings, log, 'mode', id);
      amb.applyMode();
      say(APP_MODES.filter(function (m) { return m.id === id; })[0].title);
    }

    function toggleFx(key) {
      const next = settings.get(key) !== true;
      setPref(settings, log, key, next);
      say((FX_TOGGLES.filter(function (t) { return t.key === key; })[0] || { title: key }).title
        + ': ' + (next ? 'вкл' : 'выкл'));
    }

    ctx.onPanic(guard('panic', function (on) {
      amb.hold(on);
      if (fx && fx.hold) fx.hold(on);
      say(on ? 'Stop all — подсветка отдана машине' : 'Stop all снят');
      if (!on) amb.applyMode();
    }));

    function doSelect() {
      if (page === 'mode') {
        modeIdx = (modeIdx + 1) % APP_MODES.length;
      } else if (page === 'slots') {
        slotIdx = (slotIdx + 1) % AmbientMod.SLOTS;
      } else if (page === 'fx') {
        fxIdx = (fxIdx + 1) % FX_TOGGLES.length;
      } else if (page === 'now') {
        modeIdx = (modeIdx + 1) % APP_MODES.length;
        applyAppMode(APP_MODES[modeIdx].id);
      }
    }

    function doAdj() {
      if (page === 'mode' || page === 'now') {
        applyAppMode(APP_MODES[modeIdx].id);
        return;
      }
      if (page === 'slots') {
        const n = slotIdx + 1;
        setPref(settings, log, 'manualSlot', n);
        setPref(settings, log, 'mode', 'manual');
        for (let i = 0; i < APP_MODES.length; i++) {
          if (APP_MODES[i].id === 'manual') modeIdx = i;
        }
        amb.setSlot(n);
        say('Цвет BMW #' + n);
        return;
      }
      if (page === 'fx') {
        toggleFx(FX_TOGGLES[fxIdx].key);
        return;
      }
      if (page === 'safety') {
        setPref(settings, log, 'restore', settings.get('restore') === 'off' ? 'on' : 'off');
        say('Возврат цвета: ' + (settings.get('restore') === 'off' ? 'выкл' : 'вкл'));
      }
    }

    function doGo() {
      if (page === 'mode') {
        applyAppMode(APP_MODES[modeIdx].id);
        return;
      }
      if (page === 'slots') {
        doAdj();
        return;
      }
      if (page === 'fx') {
        toggleFx(FX_TOGGLES[fxIdx].key);
        return;
      }
      if (page === 'now' || page === 'safety') {
        setPref(settings, log, 'mode', 'off');
        modeIdx = 0;
        amb.applyMode();
        say('Штатная подсветка');
      }
    }

    ui.onClick('BTN_PAGE', guard('page', cyclePage));
    ui.onClick('BTN_SELECT', guard('select', doSelect));
    ui.onClick('BTN_ADJ', guard('adj', doAdj));
    ui.onClick('BTN_GO', guard('go', doGo));
    ctx.onTab(guard('tab', function (i) {
      const list = pageList();
      if (i >= 0 && i < list.length) page = list[i];
    }));

    function header(cv, t, title) {
      const tabs = pageList().map(function (p) { return PAGE_TITLE[p]; });
      const idx = Math.max(0, pageList().indexOf(page));
      G.frame(cv, t, tabs, idx, flash && Date.now() - flashAt < 2500 ? [{ text: flash }] : []);
      cv.text(title, 40, 100, 28, t.dim || t.text, { font: 'label' });
    }

    function liveRpm() {
      if (settings.get('demo') === 'on') return demoRpm;
      return shared.getRpm() || 0;
    }

    function fxStatusLine() {
      if (!fx || !fx.ready) return 'LIN: нет diag / не готово';
      const n = fx.count || 0;
      if (!n) return 'LIN: поиск модулей…';
      return 'LIN: ' + n + ' ламп' + (fx.blind ? ' (blind)' : '')
        + (fx.away ? ' · parked' : '');
    }

    function drawNow(cv, t) {
      header(cv, t, 'Состояние');
      const mode = settings.get('mode') || 'off';
      const slot = amb.slot();
      const drive = amb.mode();
      const rpm = liveRpm();
      cv.text(APP_MODES.filter(function (m) { return m.id === mode; })[0].title, 800, 170, 44, t.text, { align: 'center', font: 'bold' });
      cv.text('Слот BMW  ' + (slot != null ? ('#' + slot) : '—')
        + (amb.own() != null ? ('   ·  свой #' + amb.own()) : ''), 800, 235, 28, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text('Режим езды  ' + (drive || '—')
        + '     Об/мин  ' + (rpm ? Math.round(rpm) : '—'), 800, 290, 28, t.text, { align: 'center', font: 'label' });
      cv.text(fxStatusLine(), 800, 345, 24, t.dim || t.text, { align: 'center', font: 'label' });
      const fxOn = [];
      if (settings.get('turnGlow') === true) fxOn.push('поворотник');
      if (settings.get('doorRed') === true) fxOn.push('дверь');
      if (settings.get('hazardRed') === true) fxOn.push('аварийка');
      cv.text(fxOn.length ? ('Эффекты: ' + fxOn.join(', ')) : 'Эффекты LIN выкл — вкладка «Эффекты»', 800, 395, 22,
        fxOn.length ? (t.ok || t.dim) : (t.warn || t.dim), { align: 'center', font: 'label' });
      if (!amb.available) {
        cv.text('Нет ответа ComfortFunctionIuK — OEM-цвет может не меняться', 800, 450, 20, t.warn || t.dim, { align: 'center', font: 'label' });
      }
      cv.text('Выбор — режим · Изменить — применить · Действие — выкл', 800, 500, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawMode(cv, t) {
      header(cv, t, 'Режим приложения');
      for (let i = 0; i < APP_MODES.length; i++) {
        const y = 160 + i * 70;
        if (i === modeIdx) cv.fillRect(80, y - 30, 1440, 58, 'rgba(255,255,255,0.08)');
        cv.text(APP_MODES[i].title, 120, y, 32, t.text, { font: 'bold' });
        if (APP_MODES[i].id === (settings.get('mode') || 'off')) {
          cv.text('активно', 1480, y, 24, t.ok || t.dim, { align: 'right', font: 'label' });
        }
      }
      cv.text('Выбор — строка · Изменить / Действие — включить', 800, 500, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawSlots(cv, t) {
      header(cv, t, 'Цвета меню BMW (1–12)');
      const cur = amb.slot();
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
          const n = row * 4 + col + 1;
          const x = 200 + col * 320;
          const y = 170 + row * 90;
          const on = (n - 1) === slotIdx;
          if (on) cv.fillRect(x - 20, y - 36, 280, 70, 'rgba(255,255,255,0.10)');
          cv.text('#' + n, x + 100, y, 36, t.text, { align: 'center', font: 'num' });
          if (cur === n) cv.text('сейчас', x + 100, y + 28, 18, t.ok || t.dim, { align: 'center', font: 'label' });
        }
      }
      cv.text('Выбор — слот · Изменить — применить как ручной', 800, 500, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawFx(cv, t) {
      header(cv, t, 'Анимации LIN (BDC)');
      cv.text(fxStatusLine(), 800, 140, 22, t.dim || t.text, { align: 'center', font: 'label' });
      for (let i = 0; i < FX_TOGGLES.length; i++) {
        const y = 185 + i * 52;
        if (i === fxIdx) cv.fillRect(80, y - 26, 1440, 48, 'rgba(255,255,255,0.08)');
        const on = settings.get(FX_TOGGLES[i].key) === true;
        cv.text(FX_TOGGLES[i].title, 120, y, 26, t.text, { font: 'label' });
        cv.text(on ? 'ВКЛ' : 'выкл', 1480, y, 24, on ? (t.ok || t.text) : (t.dim || t.text), { align: 'right', font: 'bold' });
      }
      cv.text('Без стробоскопа фар · Не запускайте вместе с Ambient Config', 800, 470, 20, t.warn || t.dim, { align: 'center', font: 'label' });
      cv.text('Выбор — строка · Изменить / Действие — вкл/выкл', 800, 505, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawSafety(cv, t) {
      header(cv, t, 'Правила безопасности');
      const lines = [
        '• Цвет: только слоты FARBAUSWAHL_1…12 штатного меню BMW',
        '• Эффекты: запись в BDC LIN (как Ambient Config) — поворотник / дверь / аварийка',
        '• Стробоскоп фар и light show — не включены',
        '• При locked & left эффекты гасятся, чтобы машина засыпала',
        '• Stop all и «Выкл» возвращают ваш цвет (если включено)',
        '• Не вместе с Ambient Config / Iterio Comfort на ту же LIN',
      ];
      for (let i = 0; i < lines.length; i++) {
        cv.text(lines[i], 80, 155 + i * 40, 22, t.text, { font: 'label' });
      }
      cv.text('Возврат цвета: ' + (settings.get('restore') === 'off' ? 'выкл' : 'вкл')
        + '  ·  Изменить — переключить', 800, 480, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    ctx.loop('MAIN', 8, guard('draw', async function () {
      tick++;
      if (settings.get('demo') === 'on') {
        demoRpm = 800 + Math.round((Math.sin(tick / 20) * 0.5 + 0.5) * 5000);
        if ((settings.get('mode') || 'off') === 'rpm') amb.setRpmSlot(demoRpm);
      }
      const t = ctx.theme();
      const cv = ctx.canvas(1600, 520).clear(t.bg);
      if (page === 'now') drawNow(cv, t);
      else if (page === 'mode') drawMode(cv, t);
      else if (page === 'slots') drawSlots(cv, t);
      else if (page === 'fx') drawFx(cv, t);
      else drawSafety(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    log.info('cabin_lights started v0.2.0 OEM + LIN fx');
  },
});
