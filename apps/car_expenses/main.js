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

const PAGES = ['summary', 'add', 'journal', 'intervals', 'works', 'settings'];
const PAGE_TITLE = {
  summary: 'Сводка',
  add: 'Добавить',
  journal: 'Журнал',
  intervals: 'Интервалы',
  works: 'Работы',
  settings: 'Настройки',
  draft: 'Заправка',
};
/** Amount steps for quick + on Add (double-tap Adj cycles). Default 10. */
const ADJ_STEPS = [10, 50, 100, 500, 1000];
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

/**
 * Background (autostart): watch the tank even when the screen is closed.
 * Opening the UI on fill needs RHMI screens — tried from start() via ui.open.
 */
function createFuelBackground(opts) {
  const store = new StoreMod.Store(opts.dataDir, opts.log);
  let uiHook = null;
  const fuel = new FuelMod.FuelWatch({
    store: store,
    settingsGet: opts.settingsGet,
    log: opts.log,
    onDraft: function (draft) {
      opts.log.info('refuel draft ready (+' + (draft && draft.liters) + ' L)');
      if (uiHook) {
        try { uiHook(draft); } catch (e) { opts.log.warn('onDraft ui: ' + (e && e.message || e)); }
      }
    },
  });
  let tankLive = { liters: null, odo: null, range: null };
  let watching = false;

  function watchTank(sig) {
    if (watching || !sig) return;
    watching = true;
    const KOMBI_IF = 'de.bmw.infotainment.KombiIF';
    sig.watch(KOMBI_IF, '1', {
      statusRangeTankStatus: function (v) {
        try {
          const d = FuelMod.decodeTank(v);
          if (d.liters != null || d.odo != null) tankLive = d;
          fuel.ingest(v);
        } catch (e) {
          opts.log.warn('tank: ' + (e && e.message || e));
        }
      },
    }, opts.log).then(function (r) {
      if (r && r.error) opts.log.warn('KombiIF bg: ' + r.error);
      else opts.log.info('KombiIF background watch on');
    }).catch(function (e) { opts.log.warn('KombiIF bg watch: ' + e); });
  }

  return {
    store: store,
    fuel: fuel,
    getTankLive: function () { return tankLive; },
    setTankLive: function (d) { tankLive = d; },
    setUiHook: function (fn) { uiHook = fn; },
    watchTank: watchTank,
  };
}

mgu.run({
  async background(bg) {
    const shared = createFuelBackground({
      dataDir: bg.dataDir,
      log: bg.log,
      settingsGet: function (k) { return bg.settings.get(k); },
    });
    shared.watchTank(bg.signals);
    bg.log.info('car_expenses background: tank watch (autostart)');
    return shared;
  },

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

    const shared = ctx.background || createFuelBackground({
      dataDir: ctx.dataDir,
      log: log,
      settingsGet: function (k) { return settings.get(k); },
    });
    if (!ctx.background) shared.watchTank(sig);

    const store = shared.store;
    const fuel = shared.fuel;
    const workTypes = StoreMod.WORK_TYPES;
    let page = 'summary';
    let catIdx = 0;
    let amount = 0;
    let liters = 0;
    let fuelFull = true; // полный бак vs доливка
    let adjMode = 0; // default +10
    let journalIdx = 0;
    let intervalIdx = 0;
    let worksIdx = 0;
    let settingsIdx = 0;
    let catManageIdx = 0;

    function cats() { return store.categories(); }
    function setPref(key, value) {
      try { settings.set(key, value, 'user'); } catch (e) {
        try { settings.set(key, value); } catch (e2) { log.warn('settings.set: ' + (e2 && e2.message || e2)); }
      }
    }
    let cbsList = [];
    let cbsSba = null;
    let flash = '';
    let flashAt = 0;
    let tick = 0;

    function tankLive() { return shared.getTankLive(); }

    /** Bring MAIN to front when a fill is detected (best-effort; needs RHMI). */
    function tryOpenOnRefuel() {
      if (settings.get('openOnRefuel') === 'off') return;
      if (ui.isVisible('MAIN')) return;
      log.info('openOnRefuel: opening MAIN');
      Promise.resolve(ui.open('MAIN')).then(function () {
        log.info('openOnRefuel: MAIN open requested');
      }).catch(function (e) {
        log.warn('openOnRefuel failed: ' + (e && e.message || e));
      });
      // Prefer entry-point open when mapped (more reliable on some HUs)
      try {
        const rhmi = ctx.app && ctx.app.rhmiApplication;
        if (!rhmi || !rhmi.openEntryState) return;
        const fs = require('fs');
        const path = require('path');
        const descPath = path.join(__dirname, 'rhmiData', 'application.json');
        if (!fs.existsSync(descPath)) return;
        const appDesc = JSON.parse(fs.readFileSync(descPath, 'utf8'));
        const eps = (appDesc.application && appDesc.application.entryPoints) || [];
        if (eps[0] && eps[0].uuid) {
          Promise.resolve(rhmi.openEntryState(eps[0].uuid)).catch(function (e) {
            log.warn('openEntryState: ' + (e && e.message || e));
          });
        }
      } catch (e) {
        log.warn('openEntry: ' + (e && e.message || e));
      }
    }

    shared.setUiHook(guard('onDraft', function () {
      page = 'draft';
      flash = 'Обнаружена заправка';
      flashAt = Date.now();
      tryOpenOnRefuel();
    }));

    const curSym = function () { return settings.get('currency') || 'RUB'; };
    const fuelTypeId = function () { return settings.get('fuelType') || 'ai95'; };
    const fuelTypeLabel = function () { return StoreMod.fuelTypeTitle(fuelTypeId()); };
    const liveOdo = function () {
      const tl = tankLive();
      if (tl && tl.odo != null) return tl.odo;
      const t = fuel.current();
      return t && t.odo != null ? t.odo : null;
    };

    function say(msg) {
      flash = msg;
      flashAt = Date.now();
    }

    function openAddAmount(cat, isFull) {
      const cur = curSym();
      openSheet(Sheets.numpadSheet({
        title: cat.title + ' — сумма',
        value: amount || 0,
        step: 10,
        min: 0,
        max: 5000000,
        unit: 'руб',
        onDone: function (v) {
          amount = v;
          if (!(amount > 0)) { say('Введите сумму'); return; }
          store.add({
            category: cat.id,
            amount: amount,
            liters: cat.id === 'fuel' && liters > 0 ? liters : null,
            odometerKm: liveOdo(),
            note: cat.id === 'fuel'
              ? (fuelTypeLabel() + (isFull === false ? ' · доливка' : ' · полный'))
              : '',
            fullTank: cat.id === 'fuel' ? (isFull !== false) : null,
          });
          say('Сохранено: ' + cat.title + ' ' + money(amount, cur));
          amount = 0;
          liters = 0;
          page = 'journal';
          journalIdx = 0;
        },
      }));
    }

    function openTripCalc() {
      const eco = store.fuelEconomy();
      const price = Number(settings.get('fuelPrice')) || eco.avgPrice || 0;
      if (!(eco.lPer100 > 0)) {
        say('Нужны 2 заправки с пробегом для расхода');
        return;
      }
      openSheet(Sheets.tripCalcSheet({
        km: 100,
        step: 10,
        lPer100: eco.lPer100,
        pricePerL: price,
        unit: curSym() === 'RUB' ? 'руб' : curSym(),
        onDone: function (r) {
          if (r && r.liters != null) {
            say(StoreMod.fmtKm(r.km) + ' км → ' + r.liters.toFixed(1) + ' л'
              + (r.cost != null ? (', ' + money(Math.round(r.cost), curSym())) : ''));
          }
        },
      }));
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
      return Sheets.numpadSheet({
        title: iv.title + ' — каждые км',
        value: iv.everyKm || 10000,
        step: 100,
        min: 0,
        max: 200000,
        maxDigits: 6,
        unit: 'км',
        onDone: function (v) {
          store.setIntervalPeriod(iv.id, Math.round(v), null);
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
          card.openChild(Sheets.numpadSheet({
            title: 'Пробег',
            value: Math.round(cur),
            step: 1,
            min: 0,
            max: 2000000,
            maxDigits: 7,
            unit: 'км',
            onDone: function (v) { d.odometerKm = Math.round(v); },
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
          card.openChild(Sheets.numpadSheet({
            title: 'Сумма работы',
            value: d.amount || 0,
            step: 10,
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

    /* ---- settings ---- */
    function settingsRows() {
      const cur = curSym();
      const price = Number(settings.get('fuelPrice')) || 0;
      const thr = Number(settings.get('fillThresholdL')) || 3;
      const tank = Number(settings.get('tankCapacityL')) || 0;
      const demo = settings.get('demo') || 'auto';
      return [
        { id: 'currency', title: 'Валюта', value: cur === 'RUB' ? 'руб' : cur },
        { id: 'fuelType', title: 'Вид топлива', value: fuelTypeLabel() },
        { id: 'fuelPrice', title: 'Цена литра', value: price ? money(price, cur) : '—' },
        { id: 'fillThresholdL', title: 'Порог заправки', value: thr + ' л' },
        { id: 'tankCapacityL', title: 'Объём бака', value: tank ? (tank + ' л') : '—' },
        { id: 'categories', title: 'Категории трат', value: cats().length + ' шт' },
        {
          id: 'openOnRefuel',
          title: 'Открывать при заправке',
          value: settings.get('openOnRefuel') === 'off' ? 'нет' : 'да',
        },
        { id: 'demo', title: 'Демо-данные', value: demo === 'on' ? 'вкл' : (demo === 'off' ? 'выкл' : 'авто') },
      ];
    }

    function openOnRefuelSetting() {
      openSheet(Sheets.pickListSheet({
        title: 'Открывать при заправке',
        selectedId: settings.get('openOnRefuel') === 'off' ? 'off' : 'on',
        items: [
          { id: 'on', title: 'Да — вывести экран' },
          { id: 'off', title: 'Нет — только черновик' },
        ],
        onPick: function (it) {
          setPref('openOnRefuel', it.id);
          say(it.id === 'on' ? 'Откроем экран при заправке' : 'Только черновик');
        },
      }));
    }

    function openCurrency() {
      openSheet(Sheets.pickListSheet({
        title: 'Валюта',
        selectedId: curSym(),
        items: StoreMod.CURRENCIES.map(function (c) { return { id: c.id, title: c.title }; }),
        onPick: function (it) { setPref('currency', it.id); say('Валюта: ' + it.title); },
      }));
    }

    function openFuelType() {
      openSheet(Sheets.pickListSheet({
        title: 'Вид топлива',
        selectedId: fuelTypeId(),
        items: StoreMod.FUEL_TYPES.map(function (c) { return { id: c.id, title: c.title }; }),
        onPick: function (it) { setPref('fuelType', it.id); say('Топливо: ' + it.title); },
      }));
    }

    function openFuelPrice() {
      openSheet(Sheets.numpadSheet({
        title: 'Цена литра',
        value: Number(settings.get('fuelPrice')) || 60,
        step: 1,
        min: 0,
        max: 500,
        maxDigits: 4,
        unit: curSym() === 'RUB' ? 'руб' : curSym(),
        onDone: function (v) { setPref('fuelPrice', v); say('Цена: ' + money(v, curSym())); },
      }));
    }

    function openFillThreshold() {
      openSheet(Sheets.stepperSheet({
        title: 'Порог заправки',
        value: Number(settings.get('fillThresholdL')) || 3,
        step: 1,
        min: 1,
        max: 20,
        unit: 'л',
        onDone: function (v) { setPref('fillThresholdL', v); say('Порог: ' + v + ' л'); },
      }));
    }

    function openTankCapacity() {
      openSheet(Sheets.stepperSheet({
        title: 'Объём бака',
        value: Number(settings.get('tankCapacityL')) || 60,
        step: 5,
        min: 20,
        max: 150,
        unit: 'л',
        onDone: function (v) { setPref('tankCapacityL', v); say('Бак: ' + v + ' л'); },
      }));
    }

    function openDemo() {
      openSheet(Sheets.pickListSheet({
        title: 'Демо-данные',
        selectedId: settings.get('demo') || 'auto',
        items: [
          { id: 'auto', title: 'Авто' },
          { id: 'on', title: 'Всегда' },
          { id: 'off', title: 'Никогда' },
        ],
        onPick: function (it) { setPref('demo', it.id); say('Демо: ' + it.title); },
      }));
    }

    function findCat(id) {
      return cats().filter(function (c) { return c.id === id; })[0] || null;
    }

    function openCategoriesMenu() {
      const list = cats();
      if (catManageIdx >= list.length) catManageIdx = Math.max(0, list.length - 1);
      openSheet(Sheets.pickListSheet({
        title: 'Категории · ' + list.length,
        selectedIndex: catManageIdx,
        items: list.map(function (c) {
          return { id: c.id, title: c.title, value: c.core ? 'базовая' : 'удалить' };
        }).concat([
          { id: '__add', title: '+ Добавить категорию' },
          { id: '__done', title: 'Готово' },
        ]),
        onPick: function (it) {
          if (it.id === '__done') return;
          if (it.id === '__add') {
            setTimeout(function () { openAddCategoryThenRefresh(); }, 0);
            return;
          }
          const c = findCat(it.id);
          if (!c) return;
          for (let i = 0; i < list.length; i++) {
            if (list[i].id === c.id) { catManageIdx = i; break; }
          }
          if (c.core) {
            say('Базовую нельзя удалить');
            setTimeout(function () { openCategoriesMenu(); }, 0);
            return;
          }
          setTimeout(function () { confirmRemoveCategory(c); }, 0);
        },
      }));
    }

    function openAddCategoryThenRefresh() {
      const avail = store.catalogAvailable();
      const items = avail.map(function (c) { return { id: c.id, title: c.title }; });
      StoreMod.CATEGORY_NAME_PRESETS.forEach(function (t) {
        items.push({ id: 'name:' + t, title: 'Своя: ' + t });
      });
      if (!items.length) { say('Все из каталога уже есть'); return; }
      openSheet(Sheets.pickListSheet({
        title: 'Добавить категорию',
        items: items,
        onPick: function (it) {
          let row;
          if (String(it.id).indexOf('name:') === 0) {
            row = store.addCategory({ title: it.title.replace(/^Своя:\s*/, '') });
          } else {
            row = store.addCategory({ id: it.id, title: it.title });
          }
          if (row) say('Добавлено: ' + row.title);
          else say('Уже есть');
          setTimeout(function () { openCategoriesMenu(); }, 0);
        },
      }));
    }

    function confirmRemoveCategory(c) {
      openSheet(Sheets.pickListSheet({
        title: 'Удалить «' + c.title + '»?',
        items: [
          { id: 'no', title: 'Отмена' },
          { id: 'yes', title: 'Удалить' },
        ],
        onPick: function (it) {
          if (it.id === 'yes') {
            store.removeCategory(c.id);
            say('Удалено: ' + c.title);
            if (catIdx >= cats().length) catIdx = 0;
            if (catManageIdx >= cats().length) catManageIdx = Math.max(0, cats().length - 1);
          }
          setTimeout(function () { openCategoriesMenu(); }, 0);
        },
      }));
    }

    function openSetting(row) {
      if (!row) return;
      if (row.id === 'currency') openCurrency();
      else if (row.id === 'fuelType') openFuelType();
      else if (row.id === 'fuelPrice') openFuelPrice();
      else if (row.id === 'fillThresholdL') openFillThreshold();
      else if (row.id === 'tankCapacityL') openTankCapacity();
      else if (row.id === 'categories') openCategoriesMenu();
      else if (row.id === 'openOnRefuel') openOnRefuelSetting();
      else if (row.id === 'demo') openDemo();
    }

    /* ---- vehicle signals (tank watch is in background / shared) ---- */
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
        const list = cats();
        if (!list.length) return;
        catIdx = (catIdx + 1) % list.length;
        if (list[catIdx].id !== 'fuel') liters = 0;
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
      } else if (page === 'settings') {
        const list = settingsRows();
        if (list.length) settingsIdx = (settingsIdx + 1) % list.length;
      }
    }

    function doAdj() {
      if (page === 'settings') {
        openSetting(settingsRows()[settingsIdx]);
        return;
      }
      if (page === 'draft') {
        const d = store.getDraft();
        if (d) {
          d.fullTank = d.fullTank === false;
          store.setDraft(d);
          say(d.fullTank !== false ? 'Полный бак' : 'Доливка');
        }
        return;
      }
      if (page === 'add') {
        const list = cats();
        const cat = list[catIdx] || list[0];
        if (cat && cat.id === 'fuel' && adjMode >= ADJ_STEPS.length) {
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
        openTripCalc();
      }
    }

    function longAdj() {
      if (page === 'settings') {
        openSetting(settingsRows()[settingsIdx]);
        return;
      }
      const list = cats();
      const cat = list[catIdx] || list[0];
      if (page === 'add' && cat && cat.id === 'fuel') {
        adjMode = (adjMode + 1) % (ADJ_STEPS.length + L_STEPS.length);
        if (adjMode < ADJ_STEPS.length) say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        else say('Шаг: +' + L_STEPS[adjMode - ADJ_STEPS.length] + ' л');
        return;
      }
      if (page === 'summary') {
        openTripCalc();
        return;
      }
      if (page === 'add' || page === 'draft') {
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
      if (page === 'settings') {
        openSetting(settingsRows()[settingsIdx]);
        return;
      }
      if (page === 'add') {
        const list = cats();
        const cat = list[catIdx] || list[0];
        if (!cat) { say('Нет категорий'); return; }
        if (cat.id === 'fuel') {
          openSheet(Sheets.pickListSheet({
            title: 'Тип заправки',
            selectedId: fuelFull ? 'full' : 'partial',
            items: [
              { id: 'full', title: 'Полный бак' },
              { id: 'partial', title: 'Доливка' },
            ],
            onPick: function (it) {
              fuelFull = it.id === 'full';
              setTimeout(function () { openAddAmount(cat, fuelFull); }, 0);
            },
          }));
        } else {
          openAddAmount(cat, null);
        }
        return;
      }
      if (page === 'draft') {
        const d = store.getDraft();
        if (!d) { page = 'summary'; return; }
        const suggested = amount > 0 ? amount : (d.suggestedAmount || 0);
        openSheet(Sheets.numpadSheet({
          title: 'Сумма заправки',
          value: suggested || 0,
          step: 10,
          min: 0,
          max: 500000,
          unit: 'руб',
          onDone: function (v) {
            if (!(v > 0)) { say('Введите сумму'); return; }
            store.add({
              category: 'fuel',
              amount: v,
              liters: d.liters,
              odometerKm: d.odometerKm,
              auto: true,
              fullTank: d.fullTank !== false,
              note: fuelTypeLabel() + ' · авто',
            });
            store.clearDraft();
            amount = 0;
            say('Заправка записана: ' + money(v, cur));
            page = 'journal';
            journalIdx = 0;
          },
        }));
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
        openTripCalc();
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
      const cur = curSym();
      const odo = liveOdo();
      const tl = tankLive();
      const tank = tl && tl.liters != null ? tl.liters : fuel.current().liters;
      const cap = Number(settings.get('tankCapacityL')) || 0;
      const dash = store.dashboard(new Date(), tank, cap);
      const sum = dash.month;
      const eco = dash.eco;
      const unit = cur === 'RUB' ? 'руб' : cur;

      header(cv, t, 'Сводка');
      cv.text(money(sum.total, cur), 400, 175, 72, t.text, { align: 'center', font: 'num' });
      cv.text('этот месяц · ' + sum.count + ' зап.', 400, 220, 22, t.dim || t.text, { align: 'center', font: 'label' });
      if (dash.deltaTotal != null) {
        const dlt = dash.deltaTotal;
        const dltTxt = (dlt >= 0 ? '+' : '') + money(Math.abs(dlt), cur) + ' к прошл.';
        cv.text(dltTxt, 400, 250, 20, dlt > 0 ? (t.warn || t.dim) : (t.ok || t.dim), { align: 'center', font: 'label' });
      } else {
        cv.text('прошлый: ' + money(dash.prevMonth.total, cur), 400, 250, 20, t.dim || t.text, { align: 'center', font: 'label' });
      }

      const l100 = eco.lPer100 != null ? eco.lPer100.toFixed(1) : '—';
      const last100 = eco.lastLPer100 != null ? eco.lastLPer100.toFixed(1) : '—';
      cv.text(l100, 1200, 175, 72, t.text, { align: 'center', font: 'num' });
      cv.text('л/100 км · ср.', 1200, 220, 22, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text('посл. бак ' + last100 + (eco.samples ? ' · n=' + eco.samples : ''), 1200, 250, 20, t.dim || t.text, { align: 'center', font: 'label' });

      cv.text('Топливо  ' + money(sum.fuel, cur)
        + (sum.liters ? ' / ' + sum.liters.toFixed(0) + ' л' : '')
        + '    Сервис  ' + money(sum.service, cur)
        + '    Прочее  ' + money(sum.other, cur), 80, 310, 26, t.text, { font: 'label' });

      const perKm = sum.perKm != null ? sum.perKm.toFixed(2) : '—';
      const fuelKm = sum.fuelPerKm != null ? sum.fuelPerKm.toFixed(2) : '—';
      const avgP = (sum.avgPrice != null ? sum.avgPrice : eco.avgPrice);
      const priceTxt = avgP != null ? avgP.toFixed(1) + ' ' + unit + '/л' : '—';
      const dayTxt = sum.perDay != null ? money(Math.round(sum.perDay), cur) + '/день' : '—';
      cv.text(unit + '/км  ' + perKm + ' (всё) · ' + fuelKm + ' (топливо)     '
        + priceTxt + '     ' + dayTxt, 80, 355, 24, t.text, { font: 'label' });

      let tankTxt = tank != null ? Math.round(tank) + ' л' : '—';
      if (tank != null && cap > 0) tankTxt += ' / ' + cap;
      let rangeTxt = dash.rangeKm != null ? ('запас ~' + StoreMod.fmtKm(dash.rangeKm) + ' км') : '';
      cv.text('Пробег  ' + (odo != null ? StoreMod.fmtKm(odo) + ' км' : '—')
        + '    Бак  ' + tankTxt
        + (rangeTxt ? '    ' + rangeTxt : '')
        + '    ' + fuelTypeLabel(), 80, 400, 24, t.dim || t.text, { font: 'label' });

      // 6-month bars
      const hist = dash.history || [];
      let maxH = 1;
      hist.forEach(function (h) { if (h.total > maxH) maxH = h.total; });
      const barW = 70;
      const gap = 18;
      const baseX = 80;
      const baseY = 470;
      const barMaxH = 48;
      for (let i = 0; i < hist.length; i++) {
        const h = hist[i];
        const bh = Math.max(2, Math.round((h.total / maxH) * barMaxH));
        const x = baseX + i * (barW + gap);
        cv.fillRect(x, baseY - bh, barW, bh, i === hist.length - 1
          ? (t.sel || t.accent || '#4A9EFF')
          : 'rgba(255,255,255,0.25)');
        cv.text(h.label, x + barW / 2, baseY + 18, 18, t.dim || t.text, { align: 'center', font: 'label' });
      }
      if (dash.topCats.length) {
        const tops = dash.topCats.map(function (c) {
          return c.title + ' ' + money(Math.round(c.amount), cur);
        }).join(' · ');
        cv.text(tops, 900, 455, 20, t.dim || t.text, { font: 'label' });
      }
      const due = store.intervals().map(function (iv) {
        return { iv: iv, st: StoreMod.intervalStatus(iv, odo) };
      }).filter(function (x) { return x.st.state === 'due' || x.st.state === 'soon'; });
      if (due.length) {
        cv.text('Скоро: ' + due[0].iv.title, 900, 485, 20, stateColor(t, due[0].st.state), { font: 'label' });
      }
      cv.text('Изменить / Действие — калькулятор поездки', 800, 512, 18, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawAdd(cv, t) {
      const list = cats();
      if (catIdx >= list.length) catIdx = 0;
      const cat = list[catIdx] || { id: 'other', title: 'Прочее' };
      const cur = curSym();
      header(cv, t, 'Новая трата');
      cv.text(cat.title, 800, 180, 56, t.text, { align: 'center', font: 'bold' });
      cv.text(money(amount, cur), 800, 280, 88, t.text, { align: 'center', font: 'num' });
      if (cat.id === 'fuel') {
        cv.text(fuelTypeLabel() + ' · ' + (liters > 0 ? liters.toFixed(1) : '0') + ' л · '
          + (fuelFull ? 'полный бак' : 'доливка'), 800, 360, 32, t.dim || t.text, { align: 'center', font: 'num' });
      }
      const stepHint = (cat.id === 'fuel' && adjMode >= ADJ_STEPS.length)
        ? ('+' + L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length] + ' л')
        : ('+' + ADJ_STEPS[adjMode % ADJ_STEPS.length]);
      cv.text('Выбор — категория · Изменить — ' + stepHint + ' · Действие — полный/доливка + сумма', 800, 480, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawDraft(cv, t) {
      const d = store.getDraft();
      const cur = curSym();
      header(cv, t, 'Подтвердите заправку');
      if (!d) {
        cv.text('Нет черновика', 800, 280, 40, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      cv.text('+' + d.liters + ' л · ' + (d.fullTank === false ? 'доливка' : 'полный бак'), 800, 190, 56, t.text, { align: 'center', font: 'num' });
      const pay = amount > 0 ? amount : (d.suggestedAmount || 0);
      cv.text(money(pay, cur), 800, 300, 72, t.text, { align: 'center', font: 'num' });
      cv.text('Изменить — полный/доливка · 2× Изменить — шаг суммы · Действие — сумма', 800, 480, 20, t.dim || t.text, { align: 'center', font: 'label' });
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
        let title = store.categoryTitle(e.category);
        if (e.category === 'fuel') {
          title += e.fullTank === false ? ' · доливка' : ' · полный';
          if (e.liters) title += ' ' + Number(e.liters).toFixed(0) + 'л';
        }
        cv.text(title, 280, y, 28, t.text, { font: 'bold' });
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

    function drawSettings(cv, t) {
      const rows = settingsRows();
      header(cv, t, 'Настройки');
      if (settingsIdx >= rows.length) settingsIdx = 0;
      const start = Math.max(0, Math.min(settingsIdx - 2, rows.length - 5));
      for (let i = 0; i < 5; i++) {
        const row = rows[start + i];
        if (!row) break;
        const y = 155 + i * 62;
        if ((start + i) === settingsIdx) cv.fillRect(60, y - 30, 1480, 56, 'rgba(255,255,255,0.08)');
        cv.text(row.title, 100, y, 30, t.text, { font: 'bold' });
        cv.text(row.value, 1480, y, 28, t.dim || t.text, { align: 'right', font: 'label' });
      }
      cv.text('Выбор — строка · Изменить / Действие — открыть настройку', 800, 512, 20, t.dim || t.text, { align: 'center', font: 'label' });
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
      else if (page === 'settings') drawSettings(cv, t);
      else drawSummary(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    if (store.getDraft()) page = 'draft';
    log.info('car_expenses started v0.5.1 trip calc + full tank + month bars');
  },
});
