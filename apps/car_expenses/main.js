'use strict';
/**
 * Car expenses for BMW iDrive 7 / 8 (MGU).
 * Tabs: Сводка | Добавить | Журнал | Интервалы | Работы | (форма работы) | (Заправка)
 * Node 8 only — no optional chaining, object rest, flat, class fields.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const StoreMod = require('./store');
const FuelMod = require('./fuel');

const PAGES = ['summary', 'add', 'journal', 'intervals', 'works'];
const PAGE_TITLE = {
  summary: 'Сводка',
  add: 'Добавить',
  journal: 'Журнал',
  intervals: 'Интервалы',
  works: 'Работы',
  work_edit: 'Работа',
  draft: 'Заправка',
};
const ADJ_STEPS = [50, 100, 500, 1000];
const L_STEPS = [1, 5, 10];
const ODO_STEPS = [1, 10, 100, 1000];
const KM_PERIOD_STEPS = [0, 5000, 7000, 10000, 15000, 20000, 30000, 40000, 50000, 60000, 80000, 100000];
const MONTH_PERIOD_STEPS = [0, 6, 12, 18, 24, 36, 48];
const NAME_CHARS = ' АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЫЭЮЯабвгдежзийклмнопрстуфхцчшщыэюя0123456789-';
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
    let adjMode = 0;
    let journalIdx = 0;
    let intervalIdx = 0;
    let intervalField = 'list'; // list | everyKm | everyMonths
    let worksIdx = 0;
    let workField = 'type'; // type | title | odo | date | amount
    let workDraft = null;
    let namePos = 0;
    let cbsList = [];
    let cbsSba = null;
    let tankLive = { liters: null, odo: null, range: null };
    let flash = '';
    let flashAt = 0;
    let tick = 0;
    let odoStepIdx = 2;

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

    function pageList() {
      const list = PAGES.slice();
      if (workDraft) list.push('work_edit');
      if (store.getDraft()) list.push('draft');
      return list;
    }

    function cyclePage() {
      if (page === 'work_edit') {
        workDraft = null;
        page = 'works';
        return;
      }
      const list = pageList();
      let i = list.indexOf(page);
      if (i < 0) i = 0;
      page = list[(i + 1) % list.length];
    }

    function openNewWork(prefill) {
      const odo = liveOdo();
      const typeId = (prefill && prefill.typeId) || 'oil';
      const wt = StoreMod.workTypeById(typeId) || workTypes[0];
      workDraft = {
        id: null,
        typeId: wt.id,
        title: wt.id === 'other' ? '' : wt.title,
        date: StoreMod.todayStr(),
        odometerKm: odo != null ? Math.round(odo) : 0,
        amount: 0,
        intervalId: wt.intervalId || null,
      };
      workField = 'type';
      namePos = 0;
      page = 'work_edit';
    }

    function openEditWork(w) {
      if (!w) return;
      workDraft = {
        id: w.id,
        typeId: w.typeId || 'other',
        title: w.title || '',
        date: w.date || StoreMod.todayStr(),
        odometerKm: w.odometerKm != null ? w.odometerKm : (liveOdo() || 0),
        amount: Number(w.amount) || 0,
        intervalId: w.intervalId || null,
        skipExpense: true,
      };
      workField = 'type';
      namePos = Math.max(0, (workDraft.title || '').length - 1);
      page = 'work_edit';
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

    /* ---- actions ---- */
    function doSelect() {
      if (page === 'add') {
        catIdx = (catIdx + 1) % cats.length;
        if (cats[catIdx].id !== 'fuel') liters = 0;
      } else if (page === 'journal') {
        const list = store.entries();
        if (!list.length) return;
        journalIdx = (journalIdx + 1) % list.length;
      } else if (page === 'draft') {
        const d = store.getDraft();
        if (d && d.suggestedAmount != null) amount = d.suggestedAmount;
      } else if (page === 'intervals') {
        if (intervalField === 'list') {
          const list = store.intervals();
          if (!list.length) return;
          intervalIdx = (intervalIdx + 1) % list.length;
        } else if (intervalField === 'everyKm') intervalField = 'everyMonths';
        else if (intervalField === 'everyMonths') intervalField = 'list';
        else intervalField = 'list';
      } else       if (page === 'works') {
        const list = store.works();
        if (!list.length) return;
        worksIdx = (worksIdx + 1) % list.length;
      } else if (page === 'work_edit' && workDraft) {
        const order = workDraft.typeId === 'other'
          ? ['type', 'title', 'odo', 'date', 'amount']
          : ['type', 'odo', 'date', 'amount'];
        let i = order.indexOf(workField);
        if (i < 0) i = 0;
        workField = order[(i + 1) % order.length];
        if (workField === 'title') namePos = Math.max(0, (workDraft.title || '').length - 1);
      }
    }

    function doAdj() {
      if (page === 'add' || page === 'draft') {
        if (page === 'add' && cats[catIdx].id === 'fuel' && adjMode >= ADJ_STEPS.length) {
          const step = L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length];
          liters += step;
          return;
        }
        amount += ADJ_STEPS[adjMode % ADJ_STEPS.length];
        return;
      }
      if (page === 'intervals') {
        const list = store.intervals();
        const iv = list[intervalIdx];
        if (!iv) return;
        if (intervalField === 'everyKm') {
          let i = KM_PERIOD_STEPS.indexOf(iv.everyKm);
          if (i < 0) i = 0;
          i = (i + 1) % KM_PERIOD_STEPS.length;
          store.setIntervalPeriod(iv.id, KM_PERIOD_STEPS[i], null);
          say('Интервал: ' + (KM_PERIOD_STEPS[i] ? StoreMod.fmtKm(KM_PERIOD_STEPS[i]) + ' км' : 'выкл по км'));
        } else if (intervalField === 'everyMonths') {
          let i = MONTH_PERIOD_STEPS.indexOf(iv.everyMonths);
          if (i < 0) i = 0;
          i = (i + 1) % MONTH_PERIOD_STEPS.length;
          store.setIntervalPeriod(iv.id, null, MONTH_PERIOD_STEPS[i]);
          say('Интервал: ' + (MONTH_PERIOD_STEPS[i] ? MONTH_PERIOD_STEPS[i] + ' мес' : 'выкл по мес'));
        } else {
          // enter period edit
          intervalField = 'everyKm';
          say('Правка км · Выбор — поле · Изменить — значение');
        }
        return;
      }
      if (page === 'work_edit' && workDraft) {
        if (workField === 'type') {
          let i = 0;
          for (; i < workTypes.length; i++) if (workTypes[i].id === workDraft.typeId) break;
          i = (i + 1) % workTypes.length;
          const wt = workTypes[i];
          workDraft.typeId = wt.id;
          workDraft.intervalId = wt.intervalId || null;
          if (wt.id !== 'other') workDraft.title = wt.title;
          else if (!workDraft.title) workDraft.title = '';
        } else if (workField === 'odo') {
          const step = ODO_STEPS[odoStepIdx % ODO_STEPS.length];
          workDraft.odometerKm = Math.max(0, (Number(workDraft.odometerKm) || 0) + step);
        } else if (workField === 'date') {
          workDraft.date = shiftDate(workDraft.date, 1);
        } else if (workField === 'amount') {
          workDraft.amount = (Number(workDraft.amount) || 0) + ADJ_STEPS[adjMode % ADJ_STEPS.length];
        } else if (workField === 'title') {
          let s = workDraft.title || '';
          if (!s.length) s = ' ';
          if (namePos >= s.length) namePos = s.length;
          const ch = s.charAt(namePos) || ' ';
          let ci = NAME_CHARS.indexOf(ch);
          if (ci < 0) ci = 0;
          ci = (ci + 1) % NAME_CHARS.length;
          workDraft.title = s.slice(0, namePos) + NAME_CHARS.charAt(ci) + s.slice(namePos + 1);
        }
        return;
      }
      if (page === 'works') {
        openNewWork();
        say('Новая работа');
        return;
      }
      if (page === 'summary') {
        adjMode = (adjMode + 1) % ADJ_STEPS.length;
        say('Шаг суммы: +' + ADJ_STEPS[adjMode] + ' руб');
      }
    }

    function longAdj() {
      if (page === 'add' && cats[catIdx].id === 'fuel') {
        adjMode = (adjMode + 1) % (ADJ_STEPS.length + L_STEPS.length);
        if (adjMode < ADJ_STEPS.length) say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        else say('Шаг: +' + L_STEPS[adjMode - ADJ_STEPS.length] + ' л');
        return;
      }
      if (page === 'work_edit' && workDraft) {
        if (workField === 'odo') {
          odoStepIdx = (odoStepIdx + 1) % ODO_STEPS.length;
          say('Шаг пробега: +' + ODO_STEPS[odoStepIdx] + ' км');
        } else if (workField === 'date') {
          workDraft.date = shiftDate(workDraft.date, -1);
          say('Дата −1 день');
        } else if (workField === 'title') {
          let s = workDraft.title || '';
          if (s.length < 24) {
            s += ' ';
            workDraft.title = s;
            namePos = s.length - 1;
            say('Символ добавлен');
          }
        } else if (workField === 'amount') {
          adjMode = (adjMode + 1) % ADJ_STEPS.length;
          say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
        } else {
          adjMode = (adjMode + 1) % ADJ_STEPS.length;
        }
        return;
      }
      if (page === 'intervals' && intervalField === 'list') {
        intervalField = 'everyKm';
        say('Правка периода');
        return;
      }
      adjMode = (adjMode + 1) % ADJ_STEPS.length;
      say('Шаг: +' + ADJ_STEPS[adjMode] + ' руб');
    }

    function doGo() {
      const cur = curSym();
      if (page === 'add') {
        if (!(amount > 0)) { say('Укажите сумму'); return; }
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
      if (page === 'intervals') {
        const list = store.intervals();
        const iv = list[intervalIdx];
        if (!iv) return;
        if (intervalField !== 'list') {
          intervalField = 'list';
          say('Готово');
          return;
        }
        const odo = liveOdo();
        const wt = workTypes.filter(function (x) { return x.intervalId === iv.id; })[0];
        openNewWork({ typeId: wt ? wt.id : 'other' });
        if (!wt) {
          workDraft.typeId = 'other';
          workDraft.title = iv.title;
          workDraft.intervalId = iv.id;
          workField = 'title';
        }
        say('Отметить работу и сбросить интервал');
        return;
      }
      if (page === 'works') {
        const list = store.works();
        if (!list.length) { openNewWork(); return; }
        openEditWork(list[worksIdx]);
        return;
      }
      if (page === 'work_edit' && workDraft) {
        if (workDraft.typeId === 'other' && !(workDraft.title || '').trim()) {
          say('Введите название работы');
          workField = 'title';
          return;
        }
        const saved = store.saveWork(workDraft);
        say('Работа: ' + StoreMod.workTitleOf(saved));
        workDraft = null;
        page = 'works';
        worksIdx = 0;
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
    // Touch / controller on the header tabs (kit display.onTab)
    ctx.onTab(guard('tab', function (i) {
      const list = pageList();
      if (i < 0 || i >= list.length) return;
      const next = list[i];
      if (page === 'work_edit' && next !== 'work_edit') workDraft = null;
      page = next;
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
      }).filter(function (x) { return x.st.state === 'due' || x.st.state === 'soon'; })
        .sort(function (a, b) { return (a.st.state === 'due' ? 0 : 1) - (b.st.state === 'due' ? 0 : 1); });
      if (due.length) {
        const d0 = due[0];
        cv.text('Скоро: ' + d0.iv.title + ' · ' + d0.st.label, 120, 475, 24, stateColor(t, d0.st.state), { font: 'label' });
      } else if (cbsSba && cbsSba.text) {
        cv.text('CBS: ' + cbsSba.text, 120, 475, 24, stateColor(t, cbsSba.state), { font: 'label' });
      }
      if (store.getDraft()) {
        cv.text('Есть незакрытая заправка', 800, 510, 22, t.warn || t.text, { align: 'center', font: 'label' });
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
        ? ('Изменить: +' + L_STEPS[(adjMode - ADJ_STEPS.length) % L_STEPS.length] + ' л')
        : ('Изменить: +' + ADJ_STEPS[adjMode % ADJ_STEPS.length] + ' руб');
      cv.text('Выбор — категория · ' + stepHint + ' · Действие — сохранить', 800, 480, 22, t.dim || t.text, { align: 'center', font: 'label' });
      const odo = liveOdo();
      if (odo != null) cv.text('Пробег подставится: ' + StoreMod.fmtKm(odo) + ' км', 800, 515, 22, t.dim || t.text, { align: 'center', font: 'label' });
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
        + (d.odometerKm != null ? ' · ' + StoreMod.fmtKm(d.odometerKm) + ' км' : ''), 800, 260, 28, t.dim || t.text, { align: 'center', font: 'label' });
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
        if (e.odometerKm != null) extra += StoreMod.fmtKm(e.odometerKm) + ' км';
        cv.text(extra, 560, y, 24, t.dim || t.text, { font: 'label' });
        cv.text(money(e.amount, cur), 1480, y, 30, t.text, { align: 'right', font: 'num' });
      }
      cv.text('Выбор — строка · Действие — удалить', 800, 510, 22, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawIntervals(cv, t) {
      const odo = liveOdo();
      const list = store.intervals();
      header(cv, t, 'Свои интервалы');
      watchCbs(true);
      if (!list.length) {
        cv.text('Нет интервалов', 800, 280, 36, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      if (intervalIdx >= list.length) intervalIdx = 0;
      const start = Math.max(0, Math.min(intervalIdx - 1, list.length - 4));
      for (let i = 0; i < 4; i++) {
        const iv = list[start + i];
        if (!iv) break;
        const y = 150 + i * 78;
        const sel = (start + i) === intervalIdx;
        const st = StoreMod.intervalStatus(iv, odo);
        if (sel) cv.fillRect(50, y - 30, 1500, 70, 'rgba(255,255,255,0.08)');
        cv.text(iv.title, 80, y, 28, stateColor(t, st.state), { font: 'bold' });
        let period = '';
        if (intervalField !== 'list' && sel) {
          if (intervalField === 'everyKm') period = 'км: ' + (iv.everyKm ? StoreMod.fmtKm(iv.everyKm) : 'выкл');
          else period = 'мес: ' + (iv.everyMonths ? iv.everyMonths : 'выкл');
        } else {
          period = st.label;
        }
        cv.text(period, 80, y + 32, 22, t.dim || t.text, { font: 'label' });
        if (iv.lastDoneDate || iv.lastDoneKm != null) {
          cv.text('было: ' + (iv.lastDoneDate || '') + (iv.lastDoneKm != null ? ' · ' + StoreMod.fmtKm(iv.lastDoneKm) + ' км' : ''), 900, y, 22, t.dim || t.text, { font: 'label' });
        }
      }
      if (cbsList.length || (settings.get('demo') !== 'off' && !cbsList.length)) {
        cv.text(cbsSba && cbsSba.text ? ('CBS: ' + cbsSba.text) : 'CBS с приборки — только чтение', 80, 480, 20, t.dim || t.text, { font: 'label' });
      }
      cv.text('Выбор — строка/поле · Изменить — период · Действие — работа и сброс', 800, 512, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function drawWorks(cv, t) {
      const list = store.works();
      const cur = curSym();
      header(cv, t, 'Журнал работ · ' + list.length);
      if (!list.length) {
        cv.text('Пока нет работ', 800, 240, 40, t.dim || t.text, { align: 'center', font: 'label' });
        cv.text('Действие — добавить первую', 800, 300, 26, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      if (worksIdx >= list.length) worksIdx = 0;
      const start = Math.max(0, Math.min(worksIdx - 1, list.length - 4));
      for (let i = 0; i < 4; i++) {
        const w = list[start + i];
        if (!w) break;
        const y = 155 + i * 78;
        const sel = (start + i) === worksIdx;
        if (sel) cv.fillRect(50, y - 30, 1500, 70, 'rgba(255,255,255,0.08)');
        cv.text(w.date, 80, y, 24, t.dim || t.text, { font: 'label' });
        cv.text(StoreMod.workTitleOf(w), 280, y, 28, t.text, { font: 'bold' });
        cv.text(w.odometerKm != null ? StoreMod.fmtKm(w.odometerKm) + ' км' : '', 280, y + 32, 22, t.dim || t.text, { font: 'label' });
        if (w.amount > 0) cv.text(money(w.amount, cur), 1480, y, 28, t.text, { align: 'right', font: 'num' });
      }
      cv.text('Выбор — строка · Изменить — новая · Действие — править', 800, 512, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    function fieldMark(name) {
      return workField === name ? '> ' : '  ';
    }

    function drawWorkEdit(cv, t) {
      const d = workDraft;
      const cur = curSym();
      header(cv, t, d && d.id ? 'Правка работы' : 'Новая работа');
      if (!d) {
        cv.text('Нет черновика', 800, 280, 36, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      const wt = StoreMod.workTypeById(d.typeId);
      cv.text(fieldMark('type') + 'Тип: ' + (wt ? wt.title : d.typeId), 100, 160, 30, workField === 'type' ? t.text : (t.dim || t.text), { font: 'bold' });
      if (d.typeId === 'other') {
        const title = d.title || '';
        let shown = title;
        if (workField === 'title' && title.length) {
          const left = title.slice(0, namePos);
          const mid = title.charAt(namePos) || ' ';
          const right = title.slice(namePos + 1);
          shown = left + '[' + mid + ']' + right;
        }
        cv.text(fieldMark('title') + 'Название: ' + (shown || '(пусто)'), 100, 215, 28, workField === 'title' ? t.text : (t.dim || t.text), { font: 'label' });
      }
      cv.text(fieldMark('odo') + 'Пробег: ' + StoreMod.fmtKm(d.odometerKm) + ' км', 100, d.typeId === 'other' ? 270 : 230, 28, workField === 'odo' ? t.text : (t.dim || t.text), { font: 'label' });
      cv.text(fieldMark('date') + 'Дата: ' + d.date, 100, d.typeId === 'other' ? 325 : 285, 28, workField === 'date' ? t.text : (t.dim || t.text), { font: 'label' });
      cv.text(fieldMark('amount') + 'Сумма: ' + money(d.amount, cur), 100, d.typeId === 'other' ? 380 : 340, 28, workField === 'amount' ? t.text : (t.dim || t.text), { font: 'label' });
      if (d.intervalId) {
        cv.text('Сбросит интервал: ' + d.intervalId, 100, 440, 22, t.dim || t.text, { font: 'label' });
      }
      cv.text('Выбор — поле · Изменить — значение (2× шаг/символ) · Действие — сохранить · Вкладка — отмена', 800, 505, 18, t.dim || t.text, { align: 'center', font: 'label' });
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
      else if (page === 'work_edit') drawWorkEdit(cv, t);
      else drawSummary(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    if (store.getDraft()) page = 'draft';
    log.info('car_expenses started, entries=' + store.entries().length + ' works=' + store.works().length);
  },
});
