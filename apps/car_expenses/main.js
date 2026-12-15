'use strict';
/**
 * Car expenses for BMW iDrive 7 / 8 (MGU).
 * Tabs: Сводка | Добавить | Журнал | Сервис | (Черновик заправки)
 * Node 8 only — no optional chaining, object rest, flat, class fields.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const StoreMod = require('./store');
const FuelMod = require('./fuel');

const PAGES = ['summary', 'add', 'journal', 'service'];
const PAGE_TITLE = {
  summary: 'Сводка',
  add: 'Добавить',
  journal: 'Журнал',
  service: 'Сервис',
  draft: 'Заправка',
};
const ADJ_STEPS = [50, 100, 500, 1000];
const L_STEPS = [1, 5, 10];
const KOMBI = 'de.bmw.infotainment.KombiInterface_2';
const KOMBI_IF = 'de.bmw.infotainment.KombiIF';

function money(n, cur) {
  const v = Math.round(Number(n) || 0);
  const s = String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // kit fonts have no ₽ glyph — use "руб" so preview and car render cleanly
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
    let page = 'summary';
    let catIdx = 0;
    let amount = 0;
    let liters = 0;
    let adjMode = 0; // amount step index
    let litMode = 0;
    let journalIdx = 0;
    let serviceIdx = 0;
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

    function say(msg) {
      flash = msg;
      flashAt = Date.now();
    }

    function pageList() {
      if (store.getDraft()) return ['draft'].concat(PAGES);
      return PAGES.slice();
    }

    function cyclePage() {
      const list = pageList();
      let i = list.indexOf(page);
      if (i < 0) i = 0;
      page = list[(i + 1) % list.length];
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
            log.info('CBS items: ' + cbsList.length);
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

    /* ---- actions ---- */
    function doSelect() {
      if (page === 'add') {
        catIdx = (catIdx + 1) % cats.length;
        if (cats[catIdx].id !== 'fuel') liters = 0;
      } else if (page === 'journal') {
        const list = store.entries();
        if (!list.length) return;
        journalIdx = (journalIdx + 1) % list.length;
      } else if (page === 'service') {
        if (!cbsList.length) return;
        serviceIdx = (serviceIdx + 1) % cbsList.length;
      } else if (page === 'draft') {
        // toggle use suggested vs clear amount
        const d = store.getDraft();
        if (d && d.suggestedAmount != null) amount = d.suggestedAmount;
      }
    }

    function doAdj() {
      if (page === 'add' || page === 'draft') {
        if (page === 'add' && cats[catIdx].id === 'fuel' && adjMode >= ADJ_STEPS.length) {
          const step = L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length];
          liters += step;
          return;
        }
        const step = ADJ_STEPS[adjMode % ADJ_STEPS.length];
        amount += step;
      } else if (page === 'summary') {
        adjMode = (adjMode + 1) % ADJ_STEPS.length;
        say('Шаг суммы: +' + ADJ_STEPS[adjMode] + ' руб');
      }
    }

    function longAdj() {
      // cycle adjust step / switch to litres steps on fuel
      if (page === 'add' && cats[catIdx].id === 'fuel') {
        adjMode = (adjMode + 1) % (ADJ_STEPS.length + L_STEPS.length);
        if (adjMode < ADJ_STEPS.length) say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        else say('Шаг: +' + L_STEPS[adjMode - ADJ_STEPS.length] + ' л');
      } else {
        adjMode = (adjMode + 1) % ADJ_STEPS.length;
        say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
      }
    }

    function doGo() {
      const cur = curSym();
      if (page === 'add') {
        if (!(amount > 0)) { say('Укажите сумму'); return; }
        const cat = cats[catIdx];
        const odo = tankLive.odo != null ? tankLive.odo : (fuel.current().odo || null);
        store.add({
          category: cat.id,
          amount: amount,
          liters: cat.id === 'fuel' && liters > 0 ? liters : null,
          odometerKm: odo,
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
        if (!(pay > 0)) { say('Введите сумму или задайте цену руб/л'); return; }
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
      if (page === 'service') {
        say('CBS только чтение');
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

    /* ---- draw ---- */
    function header(cv, t, title) {
      const tabs = pageList().map(function (p) {
        return PAGE_TITLE[p] || p;
      });
      const idx = Math.max(0, pageList().indexOf(page));
      G.frame(cv, t, tabs, idx, flash && Date.now() - flashAt < 2500 ? [{ text: flash }] : []);
      cv.text(title, 40, 100, 28, t.dim || t.text, { font: 'label' });
    }

    function stateColor(t, state) {
      if (state === 'ok') return t.ok || '#3DDC97';
      if (state === 'soon') return t.warn || '#F5A623';
      if (state === 'due') return t.danger || '#E74C3C';
      return t.muted || t.text;
    }

    function drawSummary(cv, t) {
      const sum = store.monthSummary(new Date());
      const cur = curSym();
      const odo = tankLive.odo != null ? tankLive.odo : fuel.current().odo;
      const tank = tankLive.liters != null ? tankLive.liters : fuel.current().liters;
      header(cv, t, 'Этот месяц');
      cv.text(money(sum.total, cur), 800, 220, 96, t.text, { align: 'center', font: 'num' });
      cv.text('всего · ' + sum.count + ' записей', 800, 280, 28, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text('Топливо  ' + money(sum.fuel, cur) + (sum.liters ? '  /  ' + sum.liters.toFixed(1) + ' л' : ''), 120, 360, 32, t.text, { font: 'label' });
      cv.text('руб/км  ' + (sum.perKm != null ? sum.perKm.toFixed(2) : '—'), 120, 410, 32, t.text, { font: 'label' });
      cv.text('Пробег  ' + (odo != null ? String(Math.round(odo)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' км' : '—')
        + '    Бак  ' + (tank != null ? Math.round(tank) + ' л' : '—'), 120, 460, 28, t.dim || t.text, { font: 'label' });
      if (cbsSba && cbsSba.text) {
        cv.text('Сервис: ' + cbsSba.text + (cbsSba.way ? ' · ' + cbsSba.way : ''), 120, 505, 24, stateColor(t, cbsSba.state), { font: 'label' });
      }
      if (store.getDraft()) {
        cv.text('Есть незакрытая заправка — вкладка «Заправка»', 800, 505, 24, t.warn || t.text, { align: 'center', font: 'label' });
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
        const price = Number(settings.get('fuelPrice')) || 0;
        if (liters > 0 && price > 0 && !(amount > 0)) {
          cv.text('≈ ' + money(Math.round(liters * price), cur) + ' по цене из настроек', 800, 410, 24, t.dim || t.text, { align: 'center', font: 'label' });
        }
      }
      const stepHint = (cat.id === 'fuel' && adjMode >= ADJ_STEPS.length)
        ? ('Изменить: +' + L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length] + ' л')
        : ('Изменить: +' + ADJ_STEPS[adjMode % ADJ_STEPS.length] + ' руб');
      cv.text('Выбор — категория · ' + stepHint + ' · Действие — сохранить', 800, 480, 22, t.dim || t.text, { align: 'center', font: 'label' });
      const odo = tankLive.odo;
      if (odo != null) cv.text('Пробег подставится: ' + Math.round(odo) + ' км', 800, 515, 22, t.dim || t.text, { align: 'center', font: 'label' });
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
      cv.text('Бак ' + d.tankBefore + ' → ' + d.tankAfter + ' л'
        + (d.odometerKm != null ? ' · ' + Math.round(d.odometerKm) + ' км' : ''), 800, 260, 28, t.dim || t.text, { align: 'center', font: 'label' });
      const pay = amount > 0 ? amount : (d.suggestedAmount || 0);
      cv.text(money(pay, cur), 800, 360, 80, t.text, { align: 'center', font: 'num' });
      cv.text(amount > 0 ? 'сумма вручную' : (d.suggestedAmount ? 'по цене руб/л из настроек' : 'задайте сумму кнопкой Изменить'), 800, 420, 24, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text('Выбор — подставить цену · Изменить — +руб · Действие — сохранить', 800, 490, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawJournal(cv, t) {
      const list = store.entries();
      const cur = curSym();
      header(cv, t, 'Журнал · ' + list.length);
      if (!list.length) {
        cv.text('Пока пусто — добавьте трату', 800, 280, 36, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      const start = Math.max(0, Math.min(journalIdx - 2, list.length - 5));
      for (let i = 0; i < 5; i++) {
        const e = list[start + i];
        if (!e) break;
        const y = 160 + i * 68;
        const sel = (start + i) === journalIdx;
        if (sel) cv.fillRect(60, y - 36, 1480, 60, 'rgba(255,255,255,0.08)');
        cv.text(e.date, 90, y, 26, t.dim || t.text, { font: 'label' });
        cv.text(StoreMod.categoryTitle(e.category), 280, y, 30, t.text, { font: 'bold' });
        let extra = '';
        if (e.liters) extra += e.liters + ' л  ';
        if (e.odometerKm != null) extra += Math.round(e.odometerKm) + ' км';
        cv.text(extra, 560, y, 24, t.dim || t.text, { font: 'label' });
        cv.text(money(e.amount, cur), 1480, y, 30, t.text, { align: 'right', font: 'num' });
      }
      cv.text('Выбор — строка · Действие — удалить', 800, 510, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawService(cv, t) {
      header(cv, t, 'Обслуживание BMW (CBS)');
      watchCbs(true);
      if (cbsSba && cbsSba.text) {
        cv.text(cbsSba.text, 120, 150, 32, stateColor(t, cbsSba.state), { font: 'bold' });
        cv.text([cbsSba.way, cbsSba.date].filter(Boolean).join(' · '), 120, 190, 24, t.dim || t.text, { font: 'label' });
      }
      if (!cbsList.length) {
        cv.text(settings.get('demo') === 'on' ? '' : 'Ждём список с приборной панели…', 800, 320, 32, t.dim || t.text, { align: 'center', font: 'label' });
        if (settings.get('demo') === 'on' || settings.get('demo') === 'auto') {
          const demo = [
            { name: 'Моторное масло', way: '4 200 км', date: '12.08.2027', state: 'ok' },
            { name: 'Тормозные колодки передние', way: '1 100 км', date: '', state: 'soon' },
            { name: 'Тормозная жидкость', way: '', date: '03.2026', state: 'due' },
          ];
          demo.forEach(function (it, i) {
            const y = 250 + i * 70;
            cv.text(it.name, 120, y, 30, stateColor(t, it.state), { font: 'bold' });
            cv.text([it.way, it.date].filter(Boolean).join(' · '), 120, y + 32, 24, t.dim || t.text, { font: 'label' });
          });
        }
        return;
      }
      const start = Math.max(0, Math.min(serviceIdx - 1, cbsList.length - 4));
      for (let i = 0; i < 4; i++) {
        const it = cbsList[start + i];
        if (!it) break;
        const y = 240 + i * 60;
        const sel = (start + i) === serviceIdx;
        if (sel) cv.fillRect(60, y - 28, 1480, 52, 'rgba(255,255,255,0.08)');
        cv.text(it.name, 120, y, 28, stateColor(t, it.state), { font: 'bold' });
        cv.text([it.way, it.date].filter(Boolean).join(' · '), 900, y, 24, t.dim || t.text, { font: 'label' });
      }
    }

    ctx.loop('MAIN', 8, guard('draw', async function () {
      tick++;
      if (page !== 'service') watchCbs(false);
      // demo: fake a fill once if demo on and no tank yet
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
      else if (page === 'service') drawService(cv, t);
      else drawSummary(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    if (store.getDraft()) page = 'draft';
    log.info('car_expenses started, entries=' + store.entries().length);
  },
});
