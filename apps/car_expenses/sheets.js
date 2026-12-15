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
 * Turn knob by `step`, press = save. Good for km (1000), money (100/500), months (1).
 */
function stepperSheet(opts) {
  let value = Number(opts.value) || 0;
  const step = opts.step || 1000;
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

module.exports = {
  stepperSheet: stepperSheet,
  pickListSheet: pickListSheet,
  intervalCardSheet: intervalCardSheet,
  workCardSheet: workCardSheet,
  withChild: withChild,
};
