'use strict';
/**
 * BMW-style overlay sheets: knob changes value, press confirms, back cancels.
 * Used instead of awkward on-page Adj/+5000 modes.
 */
const { withAlpha } = require('./kit/canvas');
const { pill, TOP, list } = require('./kit/sheet');

const W = 1600;
const BOTTOM = 512;

function clamp(v, min, max) {
  if (min != null && v < min) return min;
  if (max != null && v > max) return max;
  return v;
}

/**
 * Turn knob by `step`, press = save. Good for km (1000), money (±10), months (1).
 */
function stepperSheet(opts) {
  let value = Number(opts.value) || 0;
  const step = opts.step || 10;
  const unit = opts.unit || '';
  const format = opts.format || function (v) {
    const s = String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return s + (unit ? ' ' + unit : '');
  };
  const sh = {
    title: opts.title || '',
    focus: 0,
    controller: false,
    draw(r, t) {
      r.clear(t.bg);
      const S = t.sel || t.accent;
      r.text(opts.title || '', 800, 120, 28, t.dim || t.text, { align: 'center', font: 'label' });
      r.text(format(value), 800, 280, 96, t.text, { align: 'center', font: 'num' });
      r.text('Поворот — ±' + step + (unit ? ' ' + unit : '') + '   ·   Нажатие — OK   ·   Назад — отмена', 800, 400, 24, t.dim || t.text, { align: 'center', font: 'label' });
      const targets = [];
      pill(r, t, 500, 440, 280, 56, '−' + step, false);
      targets.push({
        x: 500, y: 440, w: 280, h: 56,
        act: function () { value = clamp(value - step, opts.min, opts.max); return null; },
      });
      pill(r, t, 820, 440, 280, 56, 'OK', true, { color: S });
      targets.push({
        x: 820, y: 440, w: 280, h: 56,
        act: function () {
          if (opts.onDone) opts.onDone(value);
          return 'close';
        },
      });
      return targets;
    },
    move(d) {
      this.controller = true;
      value = clamp(value + d * step, opts.min, opts.max);
    },
    press() {
      this.controller = true;
      if (opts.onDone) opts.onDone(value);
      return 'close';
    },
    back() { return 'close'; },
    top() { return true; },
  };
  return sh;
}

/**
 * On-screen number pad for amounts (iDrive has no free text keyboard for apps).
 * Knob moves between keys; press activates; ±step buttons for fine tweak.
 */
function numpadSheet(opts) {
  const maxDigits = opts.maxDigits || 7;
  const max = opts.max != null ? opts.max : 9999999;
  const min = opts.min != null ? opts.min : 0;
  const unit = opts.unit || '';
  const step = opts.step != null ? opts.step : 10;
  let digits = '';
  const initial = Math.round(Number(opts.value) || 0);
  if (initial > 0) digits = String(initial);

  // 1 2 3 | 4 5 6 | 7 8 9 | ⌫ 0 OK | −step +step
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK', '−' + step, '+' + step];
  let focus = 11; // OK
  let controller = false;

  function valueOf() {
    if (!digits) return 0;
    const n = parseInt(digits, 10);
    return isFinite(n) ? n : 0;
  }

  function setValue(n) {
    const v = clamp(Math.round(n), min, max);
    digits = v === 0 ? '' : String(v).slice(0, maxDigits);
  }

  function tap(key) {
    if (key === 'OK') {
      if (opts.onDone) opts.onDone(clamp(valueOf(), min, max));
      return 'close';
    }
    if (key === '⌫') {
      digits = digits.slice(0, -1);
      return null;
    }
    if (key.indexOf('+') === 0) {
      setValue(valueOf() + step);
      return null;
    }
    if (key.indexOf('−') === 0 || key.indexOf('-') === 0) {
      setValue(valueOf() - step);
      return null;
    }
    if (digits.length >= maxDigits) return null;
    if (digits === '0') digits = key;
    else digits += key;
    if (valueOf() > max) digits = String(max);
    return null;
  }

  const sh = {
    title: opts.title || '',
    draw(r, t) {
      r.clear(t.bg);
      const S = t.sel || t.accent;
      r.text(opts.title || 'Сумма', 800, 56, 26, t.dim || t.text, { align: 'center', font: 'label' });
      const shown = (digits || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (unit ? ' ' + unit : '');
      r.text(shown, 800, 120, 64, t.text, { align: 'center', font: 'num' });
      r.text('Шайба — клавиша · Нажатие — ввод · ±' + step + ' · Назад — отмена', 800, 168, 20, t.dim || t.text, { align: 'center', font: 'label' });

      const targets = [];
      const cols = 3;
      const bw = 160;
      const bh = 56;
      const gapX = 24;
      const gapY = 14;
      const startX = 800 - (cols * bw + (cols - 1) * gapX) / 2;
      const startY = 196;

      for (let i = 0; i < keys.length; i++) {
        const row = Math.floor(i / cols);
        const col = i % cols;
        const x = startX + col * (bw + gapX);
        const y = startY + row * (bh + gapY);
        const on = controller && i === focus;
        const isOk = keys[i] === 'OK';
        pill(r, t, x, y, bw, bh, keys[i], on || isOk, isOk ? { color: S } : undefined);
        targets.push({
          x: x, y: y, w: bw, h: bh,
          act: (function (k) {
            return function () { controller = true; focus = keys.indexOf(k); return tap(k); };
          })(keys[i]),
        });
      }
      return targets;
    },
    move(d) {
      controller = true;
      focus = (focus + d + keys.length) % keys.length;
    },
    press() {
      controller = true;
      return tap(keys[focus]);
    },
    back() { return 'close'; },
    top() { return true; },
  };
  return sh;
}

/**
 * Scrollable radio list. items: [{ id, title, value? }]
 * onPick(item)
 */
function pickListSheet(opts) {
  const items = opts.items || [];
  let focus = 0;
  if (opts.selectedId != null) {
    for (let i = 0; i < items.length; i++) {
      if (items[i].id === opts.selectedId) { focus = i; break; }
    }
  } else if (opts.selectedIndex != null) {
    focus = Math.max(0, Math.min(items.length - 1, opts.selectedIndex));
  }
  let controller = false;
  const key = opts.key || ('pick-' + (opts.title || ''));
  const sh = {
    title: opts.title || '',
    draw(r, t) {
      r.clear(t.bg);
      r.text(opts.title || '', 80, TOP + 36, 28, t.dim || t.text, { font: 'label' });
      const rows = items.map(function (it, i) {
        return {
          label: it.title,
          value: it.value != null ? String(it.value) : null,
          kind: 'radio',
          on: i === focus,
        };
      });
      const rects = list(r, t, key, rows, focus, TOP + 56, controller);
      return rects.map(function (q) {
        return {
          x: q.x, y: q.y, w: q.w, h: q.h,
          act: function () {
            focus = q.i;
            controller = true;
            if (opts.onPick) opts.onPick(items[focus]);
            return 'close';
          },
        };
      });
    },
    move(d) {
      controller = true;
      focus = Math.max(0, Math.min(items.length - 1, focus + d));
    },
    press() {
      controller = true;
      if (!items.length) return 'close';
      if (opts.onPick) opts.onPick(items[focus]);
      return 'close';
    },
    back() { return 'close'; },
    top() { return focus === 0; },
    scroll(dy) {
      const st = list.scroll[key];
      if (st) { st.y += dy; st.drag = true; }
    },
    release() {
      const st = list.scroll[key];
      if (st) st.drag = false;
    },
  };
  return sh;
}

/**
 * Interval detail card: set period / mark done / open work — no cryptic Adj modes.
 */
function intervalCardSheet(opts) {
  const { cardSheet } = require('./kit/sheet');
  const iv = opts.interval;
  const st = opts.status;
  return cardSheet({
    title: 'Интервал',
    heading: iv.title,
    subtitle: st && st.label ? st.label : '',
    color: opts.color,
    rows: function () {
      return [
        ['Каждые км', iv.everyKm ? String(iv.everyKm) : 'выкл'],
        ['Каждые мес', iv.everyMonths ? String(iv.everyMonths) : 'выкл'],
        ['Последний раз', (iv.lastDoneDate || '—') + (iv.lastDoneKm != null ? ' / ' + iv.lastDoneKm + ' км' : '')],
      ];
    },
    note: 'Пробег и дата подставятся при отметке. Период — шайбой с шагом 1000 км.',
    actions: [
      {
        label: 'Период, км',
        run: function () {
          if (opts.onPeriodKm) opts.onPeriodKm();
          return null;
        },
      },
      {
        label: 'Период, мес',
        run: function () {
          if (opts.onPeriodMonths) opts.onPeriodMonths();
          return null;
        },
      },
      {
        label: 'Отметить сделано',
        primary: true,
        run: function () {
          if (opts.onMarkDone) opts.onMarkDone();
          return 'close';
        },
      },
      {
        label: 'Записать работу',
        run: function () {
          if (opts.onWork) opts.onWork();
          return 'close';
        },
      },
    ],
  });
}

/**
 * Work editor as a card + pickers (type / odo / date / amount / title).
 */
function workCardSheet(opts) {
  const { cardSheet } = require('./kit/sheet');
  const d = opts.draft;
  return cardSheet({
    title: d.id ? 'Правка' : 'Новая работа',
    heading: function () { return d.title || 'Работа'; },
    subtitle: function () {
      return (d.date || '') + (d.odometerKm != null ? ' · ' + d.odometerKm + ' км' : '');
    },
    rows: function () {
      return [
        ['Тип', d.typeId === 'other' ? 'Другое' : (d.title || d.typeId)],
        ['Пробег', (d.odometerKm != null ? d.odometerKm : '—') + ' км'],
        ['Дата', d.date || '—'],
        ['Сумма', (d.amount || 0) + ' руб'],
      ];
    },
    note: d.intervalId ? ('Сбросит интервал: ' + d.intervalId) : 'Шайба в списках, шаг пробега 1000 км',
    actions: [
      { label: 'Тип', run: function () { if (opts.onType) opts.onType(); return null; } },
      { label: 'Пробег', run: function () { if (opts.onOdo) opts.onOdo(); return null; } },
      { label: 'Дата', run: function () { if (opts.onDate) opts.onDate(); return null; } },
      { label: 'Сумма', run: function () { if (opts.onAmount) opts.onAmount(); return null; } },
      {
        label: 'Название',
        run: function () {
          if (d.typeId !== 'other') return null;
          if (opts.onTitle) opts.onTitle();
          return null;
        },
      },
      {
        label: 'Сохранить',
        primary: true,
        run: function () {
          if (opts.onSave) return opts.onSave();
          return 'close';
        },
      },
    ],
  });
}

/** Nest a child sheet (period picker, type list) over a card without closing it. */
function withChild(base) {
  const sh = {
    _child: null,
    title: base.title,
    draw(r, t) {
      if (this._child) {
        const self = this;
        return (this._child.draw(r, t) || []).map(function (q) {
          return Object.assign({}, q, {
            act: function () {
              return Promise.resolve(q.act && q.act()).then(function (v) {
                if (v === 'close') self._child = null;
                return null;
              });
            },
          });
        });
      }
      return base.draw(r, t);
    },
    move(d) {
      if (this._child) return this._child.move(d);
      return base.move(d);
    },
    press() {
      if (this._child) {
        const self = this;
        return Promise.resolve(this._child.press()).then(function (v) {
          if (v === 'close') self._child = null;
          return null;
        });
      }
      return base.press();
    },
    back() {
      if (this._child) { this._child = null; return null; }
      return base.back();
    },
    top() {
      if (this._child) return this._child.top ? this._child.top() : false;
      return base.top ? base.top() : false;
    },
    scroll(dy) {
      if (this._child && this._child.scroll) this._child.scroll(dy);
    },
    release() {
      if (this._child && this._child.release) this._child.release();
    },
    openChild(child) { this._child = child; },
  };
  return sh;
}

/**
 * Trip calculator: knob changes distance, shows liters + cost from avg l/100.
 */
function tripCalcSheet(opts) {
  let km = Math.round(Number(opts.km) || 100);
  const step = opts.step || 10;
  const min = opts.min != null ? opts.min : 10;
  const max = opts.max != null ? opts.max : 3000;
  const l100 = opts.lPer100;
  const price = opts.pricePerL;
  const unit = opts.unit || 'руб';

  function litersOf() {
    if (!(l100 > 0) || !(km > 0)) return null;
    return (km / 100) * l100;
  }
  function costOf() {
    const L = litersOf();
    if (L == null || !(price > 0)) return null;
    return L * price;
  }

  const sh = {
    title: opts.title || 'Калькулятор поездки',
    draw(r, t) {
      r.clear(t.bg);
      const S = t.sel || t.accent;
      r.text('Калькулятор поездки', 800, 70, 28, t.dim || t.text, { align: 'center', font: 'label' });
      r.text(String(km).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' км', 800, 160, 72, t.text, { align: 'center', font: 'num' });
      const L = litersOf();
      const C = costOf();
      r.text(L != null ? (L.toFixed(1) + ' л') : '— л', 500, 260, 40, t.text, { align: 'center', font: 'num' });
      r.text(C != null
        ? (String(Math.round(C)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ' + unit)
        : ('— ' + unit), 1100, 260, 40, t.text, { align: 'center', font: 'num' });
      const hint = (l100 > 0 ? (l100.toFixed(1) + ' л/100') : 'нет расхода')
        + (price > 0 ? (' · ' + price.toFixed(1) + ' ' + unit + '/л') : ' · нет цены');
      r.text(hint, 800, 320, 24, t.dim || t.text, { align: 'center', font: 'label' });
      r.text('Поворот — ±' + step + ' км   ·   Нажатие — OK', 800, 380, 22, t.dim || t.text, { align: 'center', font: 'label' });
      const targets = [];
      pill(r, t, 500, 430, 280, 56, '−' + step, false);
      targets.push({
        x: 500, y: 430, w: 280, h: 56,
        act: function () { km = clamp(km - step, min, max); return null; },
      });
      pill(r, t, 820, 430, 280, 56, 'OK', true, { color: S });
      targets.push({
        x: 820, y: 430, w: 280, h: 56,
        act: function () {
          if (opts.onDone) opts.onDone({ km: km, liters: litersOf(), cost: costOf() });
          return 'close';
        },
      });
      return targets;
    },
    move(d) {
      km = clamp(km + d * step, min, max);
    },
    press() {
      if (opts.onDone) opts.onDone({ km: km, liters: litersOf(), cost: costOf() });
      return 'close';
    },
    back() { return 'close'; },
    top() { return true; },
  };
  return sh;
}

module.exports = {
  stepperSheet: stepperSheet,
  numpadSheet: numpadSheet,
  pickListSheet: pickListSheet,
  tripCalcSheet: tripCalcSheet,
  intervalCardSheet: intervalCardSheet,
  workCardSheet: workCardSheet,
  withChild: withChild,
};
