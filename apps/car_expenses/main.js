'use strict';
/**
 * Car expenses for BMW iDrive 7 / 8 (MGU).
 * Control: header tabs + 4 HMI buttons; edits go through BMW-style sheets
 * (knob ±step, press OK) — not cryptic on-page Adj modes.
 * Node 8 only.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const StoreMod = require('./store');
const FuelMod = require('./fuel');
const Sheets = require('./sheets');

const PAGES = ['summary', 'add', 'journal', 'intervals', 'works'];
const PAGE_TITLE = {
  summary: 'Сводка',
  add: 'Добавить',
  journal: 'Журнал',
  intervals: 'Интервалы',
  works: 'Работы',
  draft: 'Заправка',
};
/** Amount steps for quick + on Add (double-tap Adj cycles). Default 1000. */
const ADJ_STEPS = [100, 500, 1000, 5000];
const L_STEPS = [1, 5, 10];
const TITLE_PRESETS = [
  'Диагностика',
  'Ремонт подвески',
  'Ремонт тормозов',
  'Замена ремня',
  'Замена АКБ',
  'Развал-схождение',
  'Детейлинг',
  'Полировка',
  'Антикор',
  'Прочее',
];
const KOMBI = 'de.bmw.infotainment.KombiInterface_2';
const KOMBI_IF = 'de.bmw.infotainment.KombiIF';

function money(n, cur) {
  const v = Math.round(Number(n) || 0);
  const s = String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  if (cur === 'EUR') return s + ' EUR';
  if (cur === 'USD') return s + ' USD';
  return s + ' руб';
}

function colourCbs(c) {
  if (c === 1 || c === 'GREEN' || c === 'green') return 'ok';
  if (c === 2 || c === 'YELLOW' || c === 'yellow') return 'soon';
  if (c === 3 || c === 'RED' || c === 'red') return 'due';
  return 'unknown';
}

function txt(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  if (typeof x === 'object') {
    if (typeof x.value === 'string') return x.value;
    if (typeof x.text === 'string') return x.text;
  }
  return String(x);
}

function find(obj, key) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj[key] !== undefined) return obj;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const v = obj[keys[i]];
    if (v && typeof v === 'object' && v[key] !== undefined) return v;
  }
  return null;
}

function shiftDate(iso, days) {
  const p = String(iso || StoreMod.todayStr()).split('-');
  const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) || 1);
  d.setDate(d.getDate() + days);
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}

function daysFromToday(iso) {
  const a = new Date(StoreMod.todayStr());
  const b = new Date(iso || StoreMod.todayStr());
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

mgu.run({
  async start(ctx) {
    const { ui, settings, log, signals: sig } = ctx;
    const guard = function (name, fn) {
      return function () {
        try { return fn.apply(this, arguments); } catch (e) {
          log.error('error in ' + name + ': ' + (e && e.stack || e));
          return undefined;
        }
      };
    };

    const store = new StoreMod.Store(ctx.dataDir, log);
    const cats = StoreMod.CATEGORIES;
    const workTypes = StoreMod.WORK_TYPES;
    let page = 'summary';
    let catIdx = 0;
    let amount = 0;
    let liters = 0;
    let adjMode = 2; // default +1000 руб
    let journalIdx = 0;
    let intervalIdx = 0;
    let worksIdx = 0;
    let cbsList = [];
    let cbsSba = null;
    let tankLive = { liters: null, odo: null, range: null };
    let flash = '';
    let flashAt = 0;
    let tick = 0;

    const fuel = new FuelMod.FuelWatch({
      store: store,
      settingsGet: function (k) { return settings.get(k); },
      log: log,
      onDraft: guard('onDraft', function () {
        page = 'draft';
        flash = 'Обнаружена заправка';
        flashAt = Date.now();
      }),
    });

    const curSym = function () { return settings.get('currency') || 'RUB'; };
    const liveOdo = function () {
      if (tankLive.odo != null) return tankLive.odo;
      const t = fuel.current();
      return t && t.odo != null ? t.odo : null;
    };

    function say(msg) {
      flash = msg;
      flashAt = Date.now();
    }

    function openSheet(sh) {
      if (!ctx.sheet(sh)) {
        say('Нужен GPU-рендерер для меню');
        return false;
      }
      return true;
    }

    function pageList() {
      const list = PAGES.slice();
      if (store.getDraft()) list.push('draft');
      return list;
    }

    function cyclePage() {
      const list = pageList();
      let i = list.indexOf(page);
      if (i < 0) i = 0;
      page = list[(i + 1) % list.length];
    }

    function recentTitles() {
      const seen = {};
      const out = [];
      store.works().forEach(function (w) {
        if (w.typeId === 'other' && w.title && !seen[w.title]) {
          seen[w.title] = true;
          out.push(w.title);
        }
      });
      return out;
    }

    /* ---- sheets ---- */
    function kmPeriodSheet(iv) {
      return Sheets.stepperSheet({
        title: iv.title + ' — каждые км',
        value: iv.everyKm || 10000,
        step: 1000,
        min: 0,
        max: 200000,
        unit: 'км',
        onDone: function (v) {
          store.setIntervalPeriod(iv.id, Math.round(v / 1000) * 1000, null);
          say(v ? ('Каждые ' + StoreMod.fmtKm(v) + ' км') : 'По км выкл');
        },
      });
    }

    function monthPeriodSheet(iv) {
      return Sheets.stepperSheet({
        title: iv.title + ' — каждые мес',
        value: iv.everyMonths || 12,
        step: 1,
        min: 0,
        max: 60,
        unit: 'мес',
        onDone: function (v) {
          store.setIntervalPeriod(iv.id, null, v);
          say(v ? ('Каждые ' + v + ' мес') : 'По мес выкл');
        },
      });
    }

    function openIntervalMenu(iv) {
      const odo = liveOdo();
      const st = StoreMod.intervalStatus(iv, odo);
      const card = Sheets.withChild(Sheets.intervalCardSheet({
        interval: iv,
        status: st,
        color: st.state === 'due' ? '#E74C3C' : (st.state === 'soon' ? '#F5A623' : undefined),
        onPeriodKm: function () { card.openChild(kmPeriodSheet(iv)); },
        onPeriodMonths: function () { card.openChild(monthPeriodSheet(iv)); },
        onMarkDone: function () {
          store.resetInterval(iv.id, odo, StoreMod.todayStr());
          say('Сброшено: ' + iv.title);
        },
        onWork: function () {
          const wt = workTypes.filter(function (x) { return x.intervalId === iv.id; })[0];
          openWorkMenu({
            typeId: wt ? wt.id : 'other',
            title: wt ? wt.title : iv.title,
            intervalId: iv.id,
          });
        },
      }));
      openSheet(card);
    }

    function makeWorkDraft(prefill) {
      const odo = liveOdo();
      const typeId = (prefill && prefill.typeId) || 'oil';
      const wt = StoreMod.workTypeById(typeId) || workTypes[0];
      return {
        id: prefill && prefill.id || null,
        typeId: wt.id,
        title: (prefill && prefill.title) || (wt.id === 'other' ? '' : wt.title),
        date: (prefill && prefill.date) || StoreMod.todayStr(),
        odometerKm: prefill && prefill.odometerKm != null
          ? prefill.odometerKm
          : (odo != null ? Math.round(odo) : 0),
        amount: prefill && prefill.amount != null ? prefill.amount : 0,
        intervalId: (prefill && prefill.intervalId) || wt.intervalId || null,
        skipExpense: !!(prefill && prefill.id),
      };
    }

    function openWorkMenu(prefill) {
      const d = makeWorkDraft(prefill);
      const card = Sheets.withChild(Sheets.workCardSheet({
        draft: d,
        onType: function () {
          card.openChild(Sheets.pickListSheet({
            title: 'Тип работы',
            selectedId: d.typeId,
            items: workTypes.map(function (wt) { return { id: wt.id, title: wt.title }; }),
            onPick: function (it) {
              const wt = StoreMod.workTypeById(it.id);
              d.typeId = it.id;
              d.intervalId = (wt && wt.intervalId) || null;
              if (it.id !== 'other') d.title = wt.title;
              else if (!d.title) d.title = '';
            },
          }));
        },
        onOdo: function () {
          const cur = d.odometerKm || liveOdo() || 0;
          card.openChild(Sheets.stepperSheet({
            title: 'Пробег',
            value: Math.round(cur / 1000) * 1000,
            step: 1000,
            min: 0,
            max: 2000000,
            unit: 'км',
            onDone: function (v) { d.odometerKm = v; },
          }));
        },
        onDate: function () {
          card.openChild(Sheets.stepperSheet({
            title: 'Дата',
            value: daysFromToday(d.date),
            step: 1,
            min: -3650,
            max: 365,
            unit: 'дн',
            format: function (v) { return shiftDate(StoreMod.todayStr(), v); },
            onDone: function (v) { d.date = shiftDate(StoreMod.todayStr(), v); },
          }));
        },
        onAmount: function () {
          card.openChild(Sheets.stepperSheet({
            title: 'Сумма',
            value: d.amount || 0,
            step: 500,
            min: 0,
            max: 5000000,
            unit: 'руб',
            onDone: function (v) { d.amount = v; },
          }));
        },
        onTitle: function () {
          const recent = recentTitles();
          const items = [];
          recent.forEach(function (t) { items.push({ id: 'r:' + t, title: t }); });
          TITLE_PRESETS.forEach(function (t) {
            if (recent.indexOf(t) < 0) items.push({ id: 'p:' + t, title: t });
          });
          card.openChild(Sheets.pickListSheet({
            title: 'Название (Другое)',
            items: items,
            onPick: function (it) {
              d.typeId = 'other';
              d.title = it.title;
              d.intervalId = null;
            },
          }));
        },
        onSave: function () {
          if (d.typeId === 'other' && !(d.title || '').trim()) {
            say('Выберите название');
            return null;
          }
          const saved = store.saveWork(d);
          say('Сохранено: ' + StoreMod.workTitleOf(saved));
          page = 'works';
          worksIdx = 0;
          return 'close';
        },
      }));
      openSheet(card);
    }

    /* ---- vehicle signals ---- */
    sig.watch(KOMBI_IF, '1', {
      statusRangeTankStatus: guard('tank', function (v) {
        const d = FuelMod.decodeTank(v);
        if (d.liters != null || d.odo != null) tankLive = d;
        fuel.ingest(v);
      }),
    }, log).then(function (r) {
      if (r && r.error) log.warn('KombiIF: ' + r.error);
      else log.info('KombiIF subscribed');
    }).catch(function (e) { log.warn('KombiIF watch: ' + e); });

    let kombiSub = null;
    function watchCbs(on) {
      if (on && !kombiSub) {
        kombiSub = sig.watch(KOMBI, '1', {
          cbsDataServiceList: guard('cbsList', function (v) {
            const arr = Array.isArray(v) ? v : (v && (v.cbsDataServiceList || v.value)) || [];
            cbsList = arr.map(function (e) {
              const s = find(e, 'cBSIdentifier') || {};
              return {
                id: s.cBSIdentifier,
                name: txt(s.cBSServcieName || s.cBSServiceName),
                way: txt(s.cBSServiceWay),
                date: txt(s.cBSServiceDate),
                state: colourCbs(s.cBSColor),
              };
            }).filter(function (e) { return e.name; });
          }),
          cbsDataSBA: guard('cbsSba', function (v) {
            const s = find(v, 'cBSDataSBAText') || {};
            cbsSba = {
              text: txt(s.cBSDataSBAText),
              way: txt(s.cBSDataSBADistance),
              date: txt(s.cBSDataSBADate),
              state: colourCbs(s.cBSDataSBAColor),
            };
          }),
        }, log, { pollMs: 60000 }).then(function (r) {
          if (r && r.error) log.warn('KombiInterface_2: ' + r.error);
          return r;
        });
      }
      if (!on && kombiSub) {
        const s = kombiSub;
        kombiSub = null;
        s.then(function (r) { if (r && r.shutdown) r.shutdown(); }).catch(function () {});
      }
    }

    /* ---- buttons ---- */
    function doSelect() {
      if (page === 'add') {
        catIdx = (catIdx + 1) % cats.length;
        if (cats[catIdx].id !== 'fuel') liters = 0;
      } else if (page === 'journal') {
        const list = store.entries();
        if (list.length) journalIdx = (journalIdx + 1) % list.length;
      } else if (page === 'draft') {
        const d = store.getDraft();
        if (d && d.suggestedAmount != null) amount = d.suggestedAmount;
      } else if (page === 'intervals') {
        const list = store.intervals();
        if (list.length) intervalIdx = (intervalIdx + 1) % list.length;
      } else if (page === 'works') {
        const list = store.works();
        if (list.length) worksIdx = (worksIdx + 1) % list.length;
      }
    }

    function doAdj() {
      if (page === 'add' || page === 'draft') {
        if (page === 'add' && cats[catIdx].id === 'fuel' && adjMode >= ADJ_STEPS.length) {
          liters += L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length];
          return;
        }
        amount += ADJ_STEPS[adjMode % ADJ_STEPS.length];
        return;
      }
      if (page === 'intervals') {
        const iv = store.intervals()[intervalIdx];
        if (iv) openSheet(kmPeriodSheet(iv));
        return;
      }
      if (page === 'works') {
        openWorkMenu(null);
        return;
      }
      if (page === 'summary') {
        adjMode = (adjMode + 1) % ADJ_STEPS.length;
        say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
      }
    }

    function longAdj() {
      if (page === 'add' && cats[catIdx].id === 'fuel') {
        adjMode = (adjMode + 1) % (ADJ_STEPS.length + L_STEPS.length);
        if (adjMode < ADJ_STEPS.length) say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        else say('Шаг: +' + L_STEPS[adjMode - ADJ_STEPS.length] + ' л');
        return;
      }
      if (page === 'add' || page === 'draft' || page === 'summary') {
        adjMode = (adjMode + 1) % ADJ_STEPS.length;
        say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        return;
      }
      if (page === 'intervals') {
        const iv = store.intervals()[intervalIdx];
        if (iv) openSheet(monthPeriodSheet(iv));
      }
    }

    function doGo() {
      const cur = curSym();
      if (page === 'add') {
        if (!(amount > 0)) {
          // open stepper instead of cryptic + clicks only
          openSheet(Sheets.stepperSheet({
            title: 'Сумма траты',
            value: amount || 0,
            step: 500,
            min: 0,
            max: 5000000,
            unit: 'руб',
            onDone: function (v) { amount = v; say(money(v, cur)); },
          }));
          return;
        }
        const cat = cats[catIdx];
        store.add({
          category: cat.id,
          amount: amount,
          liters: cat.id === 'fuel' && liters > 0 ? liters : null,
          odometerKm: liveOdo(),
        });
        say('Сохранено: ' + cat.title + ' ' + money(amount, cur));
        amount = 0;
        liters = 0;
        page = 'journal';
        journalIdx = 0;
        return;
      }
      if (page === 'draft') {
        const d = store.getDraft();
        if (!d) { page = 'summary'; return; }
        const pay = amount > 0 ? amount : (d.suggestedAmount || 0);
        if (!(pay > 0)) {
          openSheet(Sheets.stepperSheet({
            title: 'Сумма заправки',
            value: d.suggestedAmount || 0,
            step: 100,
            min: 0,
            max: 500000,
            unit: 'руб',
            onDone: function (v) { amount = v; },
          }));
          return;
        }
        store.add({
          category: 'fuel',
          amount: pay,
          liters: d.liters,
          odometerKm: d.odometerKm,
          auto: true,
          note: 'авто',
        });
        store.clearDraft();
        amount = 0;
        say('Заправка записана: ' + money(pay, cur));
        page = 'journal';
        journalIdx = 0;
        return;
      }
      if (page === 'journal') {
        const list = store.entries();
        const e = list[journalIdx];
        if (!e) { say('Пусто'); return; }
        store.remove(e.id);
        if (journalIdx >= store.entries().length) journalIdx = Math.max(0, store.entries().length - 1);
        say('Удалено');
        return;
      }
      if (page === 'summary') {
        page = 'add';
        return;
      }
      if (page === 'intervals') {
        const iv = store.intervals()[intervalIdx];
        if (iv) openIntervalMenu(iv);
        return;
      }
      if (page === 'works') {
        const list = store.works();
        if (!list.length) openWorkMenu(null);
        else openWorkMenu(list[worksIdx]);
        return;
      }
    }

    let lastAdjAt = 0;
    const onAdj = guard('adj', function () {
      const now = Date.now();
      if (now - lastAdjAt < 400) longAdj();
      else doAdj();
      lastAdjAt = now;
    });
    ui.onClick('BTN_PAGE', guard('page', cyclePage));
    ui.onClick('BTN_SELECT', guard('select', doSelect));
    ui.onClick('BTN_ADJ', onAdj);
    ui.onClick('BTN_GO', guard('go', doGo));
    ctx.onTab(guard('tab', function (i) {
      const list = pageList();
      if (i < 0 || i >= list.length) return;
      page = list[i];
    }));

    /* ---- draw ---- */
    function header(cv, t, title) {
      const tabs = pageList().map(function (p) { return PAGE_TITLE[p] || p; });
      const idx = Math.max(0, pageList().indexOf(page));
      G.frame(cv, t, tabs, idx, flash && Date.now() - flashAt < 2500 ? [{ text: flash }] : []);
      cv.text(title, 40, 100, 28, t.dim || t.text, { font: 'label' });
    }

    function stateColor(t, state) {
      if (state === 'ok') return t.ok || '#3DDC97';
      if (state === 'soon') return t.warn || '#F5A623';
      if (state === 'due') return t.danger || '#E74C3C';
      return t.dim || t.text;
    }

    function drawSummary(cv, t) {
      const sum = store.monthSummary(new Date());
      const cur = curSym();
      const odo = liveOdo();
      const tank = tankLive.liters != null ? tankLive.liters : fuel.current().liters;
      header(cv, t, 'Этот месяц');
      cv.text(money(sum.total, cur), 800, 200, 88, t.text, { align: 'center', font: 'num' });
      cv.text('всего · ' + sum.count + ' записей', 800, 255, 26, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text('Топливо  ' + money(sum.fuel, cur) + (sum.liters ? '  /  ' + sum.liters.toFixed(1) + ' л' : ''), 120, 330, 30, t.text, { font: 'label' });
      cv.text('руб/км  ' + (sum.perKm != null ? sum.perKm.toFixed(2) : '—'), 120, 375, 30, t.text, { font: 'label' });
      cv.text('Пробег  ' + (odo != null ? StoreMod.fmtKm(odo) + ' км' : '—')
        + '    Бак  ' + (tank != null ? Math.round(tank) + ' л' : '—'), 120, 420, 26, t.dim || t.text, { font: 'label' });
      const due = store.intervals().map(function (iv) {
        return { iv: iv, st: StoreMod.intervalStatus(iv, odo) };
      }).filter(function (x) { return x.st.state === 'due' || x.st.state === 'soon'; });
      if (due.length) {
        cv.text('Скоро: ' + due[0].iv.title + ' · ' + due[0].st.label, 120, 475, 24, stateColor(t, due[0].st.state), { font: 'label' });
      }
    }

    function drawAdd(cv, t) {
      const cat = cats[catIdx];
      const cur = curSym();
      header(cv, t, 'Новая трата');
      cv.text(cat.title, 800, 180, 56, t.text, { align: 'center', font: 'bold' });
      cv.text(money(amount, cur), 800, 280, 88, t.text, { align: 'center', font: 'num' });
      if (cat.id === 'fuel') {
        cv.text((liters > 0 ? liters.toFixed(1) : '0') + ' л', 800, 360, 40, t.dim || t.text, { align: 'center', font: 'num' });
      }
      const stepHint = (cat.id === 'fuel' && adjMode >= ADJ_STEPS.length)
        ? ('+' + L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length] + ' л')
        : ('+' + ADJ_STEPS[adjMode % ADJ_STEPS.length] + ' руб');
      cv.text('Выбор — категория · Изменить — ' + stepHint + ' (2× шаг) · Действие — сумма/сохранить', 800, 480, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawDraft(cv, t) {
      const d = store.getDraft();
      const cur = curSym();
      header(cv, t, 'Подтвердите заправку');
      if (!d) {
        cv.text('Нет черновика', 800, 280, 40, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      cv.text('+' + d.liters + ' л', 800, 190, 72, t.text, { align: 'center', font: 'num' });
      const pay = amount > 0 ? amount : (d.suggestedAmount || 0);
      cv.text(money(pay, cur), 800, 320, 80, t.text, { align: 'center', font: 'num' });
      cv.text('Действие — сохранить или открыть сумму шайбой', 800, 480, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawJournal(cv, t) {
      const list = store.entries();
      const cur = curSym();
      header(cv, t, 'Журнал · ' + list.length);
      if (!list.length) {
        cv.text('Пока пусто', 800, 280, 36, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      const start = Math.max(0, Math.min(journalIdx - 2, list.length - 5));
      for (let i = 0; i < 5; i++) {
        const e = list[start + i];
        if (!e) break;
        const y = 160 + i * 68;
        if ((start + i) === journalIdx) cv.fillRect(60, y - 36, 1480, 60, 'rgba(255,255,255,0.08)');
        cv.text(e.date, 90, y, 26, t.dim || t.text, { font: 'label' });
        cv.text(StoreMod.categoryTitle(e.category), 280, y, 30, t.text, { font: 'bold' });
        cv.text(money(e.amount, cur), 1480, y, 30, t.text, { align: 'right', font: 'num' });
      }
      cv.text('Выбор — строка · Действие — удалить', 800, 510, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawIntervals(cv, t) {
      const odo = liveOdo();
      const list = store.intervals();
      header(cv, t, 'Свои интервалы');
      watchCbs(true);
      if (!list.length) return;
      if (intervalIdx >= list.length) intervalIdx = 0;
      const start = Math.max(0, Math.min(intervalIdx - 1, list.length - 4));
      for (let i = 0; i < 4; i++) {
        const iv = list[start + i];
        if (!iv) break;
        const y = 150 + i * 78;
        const st = StoreMod.intervalStatus(iv, odo);
        if ((start + i) === intervalIdx) cv.fillRect(50, y - 30, 1500, 70, 'rgba(255,255,255,0.08)');
        cv.text(iv.title, 80, y, 28, stateColor(t, st.state), { font: 'bold' });
        cv.text(st.label, 80, y + 32, 22, t.dim || t.text, { font: 'label' });
      }
      cv.text('Выбор — строка · Изменить — период км · Действие — меню (период / сброс / работа)', 800, 512, 18, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawWorks(cv, t) {
      const list = store.works();
      const cur = curSym();
      header(cv, t, 'Журнал работ · ' + list.length);
      if (!list.length) {
        cv.text('Пока нет работ', 800, 260, 40, t.dim || t.text, { align: 'center', font: 'label' });
        cv.text('Изменить или Действие — добавить', 800, 320, 26, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      if (worksIdx >= list.length) worksIdx = 0;
      const start = Math.max(0, Math.min(worksIdx - 1, list.length - 4));
      for (let i = 0; i < 4; i++) {
        const w = list[start + i];
        if (!w) break;
        const y = 155 + i * 78;
        if ((start + i) === worksIdx) cv.fillRect(50, y - 30, 1500, 70, 'rgba(255,255,255,0.08)');
        cv.text(w.date, 80, y, 24, t.dim || t.text, { font: 'label' });
        cv.text(StoreMod.workTitleOf(w), 280, y, 28, t.text, { font: 'bold' });
        cv.text(w.odometerKm != null ? StoreMod.fmtKm(w.odometerKm) + ' км' : '', 280, y + 32, 22, t.dim || t.text, { font: 'label' });
        if (w.amount > 0) cv.text(money(w.amount, cur), 1480, y, 28, t.text, { align: 'right', font: 'num' });
      }
      cv.text('Выбор — строка · Изменить — новая · Действие — открыть меню правки', 800, 512, 18, t.dim || t.text, { align: 'center', font: 'label' });
    }

    ctx.loop('MAIN', 8, guard('draw', async function () {
      tick++;
      if (page !== 'intervals') watchCbs(false);
      if ((settings.get('demo') === 'on') && tick === 40 && !store.getDraft() && !fuel.current().liters) {
        fuel.ingest({ fluidLevelFuelTank: 12, mileageKilometre: 45210 });
        fuel.ingest({ fluidLevelFuelTank: 48, mileageKilometre: 45210 });
      }
      const t = ctx.theme();
      const cv = ctx.canvas(1600, 520).clear(t.bg);
      if (page === 'summary') drawSummary(cv, t);
      else if (page === 'add') drawAdd(cv, t);
      else if (page === 'draft') drawDraft(cv, t);
      else if (page === 'journal') drawJournal(cv, t);
      else if (page === 'intervals') drawIntervals(cv, t);
      else if (page === 'works') drawWorks(cv, t);
      else drawSummary(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    if (store.getDraft()) page = 'draft';
    log.info('car_expenses started v0.3 sheets UI');
  },
});
