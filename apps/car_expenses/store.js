'use strict';
/**
 * Persistent journal for car expenses + service intervals and work log.
 * Node 8 only.
 */
const fs = require('fs');
const path = require('path');

const CATEGORIES = [
  { id: 'fuel', title: 'Топливо' },
  { id: 'wash', title: 'Мойка' },
  { id: 'tires', title: 'Шины' },
  { id: 'service', title: 'Сервис' },
  { id: 'insurance', title: 'Страховка' },
  { id: 'parking', title: 'Парковка' },
  { id: 'other', title: 'Прочее' },
];

/** Predefined workshop jobs; intervalId links to a maintenance interval to reset. */
const WORK_TYPES = [
  { id: 'oil', title: 'Замена моторного масла', intervalId: 'oil' },
  { id: 'oil_filter', title: 'Замена масляного фильтра', intervalId: 'oil_filter' },
  { id: 'air_filter', title: 'Замена воздушного фильтра', intervalId: 'air_filter' },
  { id: 'cabin_filter', title: 'Замена салонного фильтра', intervalId: 'cabin_filter' },
  { id: 'fuel_filter', title: 'Замена топливного фильтра', intervalId: 'fuel_filter' },
  { id: 'plugs', title: 'Замена свечей', intervalId: 'plugs' },
  { id: 'pads_front', title: 'Замена колодок передних', intervalId: 'pads_front' },
  { id: 'pads_rear', title: 'Замена колодок задних', intervalId: 'pads_rear' },
  { id: 'brake_fluid', title: 'Замена тормозной жидкости', intervalId: 'brake_fluid' },
  { id: 'coolant', title: 'Замена антифриза', intervalId: 'coolant' },
  { id: 'gearbox', title: 'Замена масла АКПП', intervalId: 'gearbox' },
  { id: 'inspection', title: 'ТО / инспекция', intervalId: 'inspection' },
  { id: 'tires_work', title: 'Шины / шиномонтаж', intervalId: null },
  { id: 'other', title: 'Другое (свой текст)', intervalId: null },
];

const DEFAULT_INTERVALS = [
  { id: 'oil', title: 'Моторное масло', everyKm: 10000, everyMonths: 12 },
  { id: 'oil_filter', title: 'Масляный фильтр', everyKm: 10000, everyMonths: 12 },
  { id: 'air_filter', title: 'Воздушный фильтр', everyKm: 20000, everyMonths: 24 },
  { id: 'cabin_filter', title: 'Салонный фильтр', everyKm: 15000, everyMonths: 12 },
  { id: 'fuel_filter', title: 'Топливный фильтр', everyKm: 40000, everyMonths: 0 },
  { id: 'plugs', title: 'Свечи зажигания', everyKm: 60000, everyMonths: 0 },
  { id: 'pads_front', title: 'Колодки передние', everyKm: 40000, everyMonths: 0 },
  { id: 'pads_rear', title: 'Колодки задние', everyKm: 50000, everyMonths: 0 },
  { id: 'brake_fluid', title: 'Тормозная жидкость', everyKm: 0, everyMonths: 24 },
  { id: 'coolant', title: 'Антифриз', everyKm: 0, everyMonths: 48 },
  { id: 'gearbox', title: 'Масло АКПП', everyKm: 80000, everyMonths: 0 },
  { id: 'inspection', title: 'ТО / инспекция', everyKm: 15000, everyMonths: 12 },
];

function categoryTitle(id) {
  for (let i = 0; i < CATEGORIES.length; i++) {
    if (CATEGORIES[i].id === id) return CATEGORIES[i].title;
  }
  return id || 'Прочее';
}

function workTypeById(id) {
  for (let i = 0; i < WORK_TYPES.length; i++) {
    if (WORK_TYPES[i].id === id) return WORK_TYPES[i];
  }
  return null;
}

function workTitleOf(w) {
  if (!w) return '';
  if (w.title) return w.title;
  const t = workTypeById(w.typeId);
  return t ? t.title : (w.typeId || 'Работа');
}

function todayStr() {
  const d = new Date();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}

function addMonths(iso, months) {
  if (!iso || !months) return null;
  const p = String(iso).split('-');
  if (p.length < 3) return null;
  const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  if (!isFinite(d.getTime())) return null;
  d.setMonth(d.getMonth() + months);
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}

function daysBetween(a, b) {
  const da = new Date(a);
  const db = new Date(b);
  if (!isFinite(da.getTime()) || !isFinite(db.getTime())) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function fmtKm(n) {
  if (n == null || !isFinite(n)) return '—';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * @returns {{ state, remainKm, remainDays, dueKm, dueDate, label }}
 */
function intervalStatus(iv, odoKm, today) {
  const todayS = today || todayStr();
  let remainKm = null;
  let remainDays = null;
  let dueKm = null;
  let dueDate = null;
  const hasDone = iv.lastDoneKm != null || iv.lastDoneDate;

  if (iv.everyKm > 0 && iv.lastDoneKm != null && odoKm != null) {
    dueKm = iv.lastDoneKm + iv.everyKm;
    remainKm = dueKm - odoKm;
  }
  if (iv.everyMonths > 0 && iv.lastDoneDate) {
    dueDate = addMonths(iv.lastDoneDate, iv.everyMonths);
    remainDays = daysBetween(todayS, dueDate);
  }

  let state = 'unknown';
  if (!hasDone) state = 'unknown';
  else {
    const kmDue = remainKm != null && remainKm <= 0;
    const dayDue = remainDays != null && remainDays <= 0;
    const kmSoon = remainKm != null && iv.everyKm > 0 && remainKm > 0 && remainKm <= Math.max(500, iv.everyKm * 0.15);
    const daySoon = remainDays != null && remainDays > 0 && remainDays <= 30;
    if (kmDue || dayDue) state = 'due';
    else if (kmSoon || daySoon) state = 'soon';
    else if (remainKm != null || remainDays != null) state = 'ok';
    else state = 'unknown';
  }

  const bits = [];
  if (!hasDone) bits.push('не отмечено');
  else {
    if (remainKm != null) bits.push(remainKm <= 0 ? ('просрочено на ' + fmtKm(-remainKm) + ' км') : ('ещё ' + fmtKm(remainKm) + ' км'));
    if (remainDays != null) bits.push(remainDays <= 0 ? ('просрочено на ' + (-remainDays) + ' дн') : ('ещё ' + remainDays + ' дн'));
    if (iv.everyKm > 0) bits.push('каждые ' + fmtKm(iv.everyKm) + ' км');
    if (iv.everyMonths > 0) bits.push('каждые ' + iv.everyMonths + ' мес');
  }

  return {
    state: state,
    remainKm: remainKm,
    remainDays: remainDays,
    dueKm: dueKm,
    dueDate: dueDate,
    label: bits.join(' · '),
  };
}

function defaultIntervalRows() {
  return DEFAULT_INTERVALS.map(function (x) {
    return {
      id: x.id,
      title: x.title,
      everyKm: x.everyKm || 0,
      everyMonths: x.everyMonths || 0,
      lastDoneKm: null,
      lastDoneDate: null,
      enabled: true,
    };
  });
}

function Store(dataDir, log) {
  this.file = path.join(dataDir || '.', 'expenses.json');
  this.log = log || { warn: function () {}, info: function () {} };
  this.data = {
    version: 2,
    entries: [],
    draft: null,
    tank: null,
    intervals: defaultIntervalRows(),
    works: [],
  };
  this._load();
}

Store.prototype._load = function () {
  try {
    const raw = fs.readFileSync(this.file, 'utf8');
    const j = JSON.parse(raw);
    if (j && typeof j === 'object') {
      this.data.entries = Array.isArray(j.entries) ? j.entries : [];
      this.data.draft = j.draft || null;
      this.data.tank = j.tank || null;
      this.data.works = Array.isArray(j.works) ? j.works : [];
      if (Array.isArray(j.intervals) && j.intervals.length) {
        this.data.intervals = this._mergeIntervals(j.intervals);
      }
      this.data.version = 2;
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') this.log.warn('expenses load: ' + (e.message || e));
  }
};

Store.prototype._mergeIntervals = function (saved) {
  const byId = {};
  saved.forEach(function (x) { if (x && x.id) byId[x.id] = x; });
  return defaultIntervalRows().map(function (def) {
    const s = byId[def.id];
    if (!s) return def;
    return {
      id: def.id,
      title: def.title,
      everyKm: s.everyKm != null ? Number(s.everyKm) || 0 : def.everyKm,
      everyMonths: s.everyMonths != null ? Number(s.everyMonths) || 0 : def.everyMonths,
      lastDoneKm: s.lastDoneKm != null && isFinite(s.lastDoneKm) ? Math.round(s.lastDoneKm) : null,
      lastDoneDate: s.lastDoneDate || null,
      enabled: s.enabled !== false,
    };
  });
};

Store.prototype._save = function () {
  try {
    fs.writeFileSync(this.file, JSON.stringify(this.data));
  } catch (e) {
    this.log.warn('expenses save: ' + (e.message || e));
  }
};

Store.prototype.entries = function () {
  return this.data.entries.slice().sort(function (a, b) {
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
};

Store.prototype.add = function (entry) {
  const e = {
    id: 'e' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
    date: entry.date || todayStr(),
    category: entry.category || 'other',
    amount: Number(entry.amount) || 0,
    liters: entry.liters != null && isFinite(entry.liters) ? Number(entry.liters) : null,
    odometerKm: entry.odometerKm != null && isFinite(entry.odometerKm) ? Math.round(entry.odometerKm) : null,
    note: entry.note || '',
    auto: !!entry.auto,
    createdAt: Date.now(),
  };
  this.data.entries.push(e);
  this._save();
  return e;
};

Store.prototype.remove = function (id) {
  const before = this.data.entries.length;
  this.data.entries = this.data.entries.filter(function (e) { return e.id !== id; });
  if (this.data.entries.length !== before) this._save();
  return before !== this.data.entries.length;
};

Store.prototype.getDraft = function () { return this.data.draft; };
Store.prototype.setDraft = function (draft) { this.data.draft = draft; this._save(); };
Store.prototype.clearDraft = function () { this.data.draft = null; this._save(); };
Store.prototype.getTankState = function () { return this.data.tank; };
Store.prototype.setTankState = function (tank) { this.data.tank = tank; this._save(); };

Store.prototype.intervals = function () {
  return this.data.intervals.filter(function (x) { return x.enabled !== false; });
};

Store.prototype.intervalById = function (id) {
  for (let i = 0; i < this.data.intervals.length; i++) {
    if (this.data.intervals[i].id === id) return this.data.intervals[i];
  }
  return null;
};

/** Reset / mark interval done at odo + date. */
Store.prototype.resetInterval = function (id, odoKm, date) {
  const iv = this.intervalById(id);
  if (!iv) return null;
  iv.lastDoneKm = odoKm != null && isFinite(odoKm) ? Math.round(odoKm) : iv.lastDoneKm;
  iv.lastDoneDate = date || todayStr();
  this._save();
  return iv;
};

Store.prototype.setIntervalPeriod = function (id, everyKm, everyMonths) {
  const iv = this.intervalById(id);
  if (!iv) return null;
  if (everyKm != null) iv.everyKm = Math.max(0, Math.round(Number(everyKm) || 0));
  if (everyMonths != null) iv.everyMonths = Math.max(0, Math.round(Number(everyMonths) || 0));
  this._save();
  return iv;
};

Store.prototype.works = function () {
  return this.data.works.slice().sort(function (a, b) {
    const da = a.date || '';
    const db = b.date || '';
    if (da !== db) return db < da ? -1 : 1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
};

Store.prototype.workById = function (id) {
  for (let i = 0; i < this.data.works.length; i++) {
    if (this.data.works[i].id === id) return this.data.works[i];
  }
  return null;
};

/**
 * Add or update a service work event.
 * Resets linked interval when type maps to one (or entry.intervalId set).
 */
Store.prototype.saveWork = function (entry) {
  const type = workTypeById(entry.typeId) || workTypeById('other');
  const title = (entry.title && String(entry.title).trim())
    || (type && type.id !== 'other' ? type.title : 'Другое');
  const intervalId = entry.intervalId || (type && type.intervalId) || null;
  const date = entry.date || todayStr();
  const odo = entry.odometerKm != null && isFinite(entry.odometerKm) ? Math.round(entry.odometerKm) : null;
  const amount = Number(entry.amount) || 0;

  let w;
  if (entry.id && this.workById(entry.id)) {
    w = this.workById(entry.id);
    w.typeId = type ? type.id : 'other';
    w.title = title;
    w.date = date;
    w.odometerKm = odo;
    w.amount = amount;
    w.intervalId = intervalId;
    w.note = entry.note || w.note || '';
    w.updatedAt = Date.now();
  } else {
    w = {
      id: 'w' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
      typeId: type ? type.id : 'other',
      title: title,
      date: date,
      odometerKm: odo,
      amount: amount,
      intervalId: intervalId,
      note: entry.note || '',
      createdAt: Date.now(),
    };
    this.data.works.push(w);
  }

  if (intervalId) this.resetInterval(intervalId, odo, date);

  // optional expense mirror when cost > 0
  if (amount > 0 && !entry.skipExpense) {
    if (!w.expenseId) {
      const e = this.add({
        category: 'service',
        amount: amount,
        date: date,
        odometerKm: odo,
        note: title,
      });
      w.expenseId = e.id;
    }
  }

  this._save();
  return w;
};

Store.prototype.removeWork = function (id) {
  const before = this.data.works.length;
  this.data.works = this.data.works.filter(function (w) { return w.id !== id; });
  if (this.data.works.length !== before) this._save();
  return before !== this.data.works.length;
};

/** Month key YYYY-MM in local time. */
function monthKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  const m = x.getMonth() + 1;
  return x.getFullYear() + '-' + (m < 10 ? '0' : '') + m;
}

Store.prototype.monthSummary = function (when) {
  const key = monthKey(when || new Date());
  const list = this.data.entries.filter(function (e) {
    return (e.date || '').slice(0, 7) === key;
  });
  let total = 0;
  let fuel = 0;
  let liters = 0;
  const byCat = {};
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const a = Number(e.amount) || 0;
    total += a;
    byCat[e.category] = (byCat[e.category] || 0) + a;
    if (e.category === 'fuel') {
      fuel += a;
      if (e.liters) liters += Number(e.liters) || 0;
    }
  }
  let odoMin = null;
  let odoMax = null;
  for (let i = 0; i < list.length; i++) {
    const o = list[i].odometerKm;
    if (o == null || !isFinite(o)) continue;
    if (odoMin == null || o < odoMin) odoMin = o;
    if (odoMax == null || o > odoMax) odoMax = o;
  }
  const km = odoMin != null && odoMax != null && odoMax > odoMin ? (odoMax - odoMin) : null;
  return {
    key: key,
    total: total,
    fuel: fuel,
    liters: liters,
    byCat: byCat,
    count: list.length,
    km: km,
    perKm: km && km > 0 ? total / km : null,
  };
};

module.exports = {
  Store: Store,
  CATEGORIES: CATEGORIES,
  WORK_TYPES: WORK_TYPES,
  DEFAULT_INTERVALS: DEFAULT_INTERVALS,
  categoryTitle: categoryTitle,
  workTypeById: workTypeById,
  workTitleOf: workTitleOf,
  intervalStatus: intervalStatus,
  todayStr: todayStr,
  addMonths: addMonths,
  fmtKm: fmtKm,
  monthKey: monthKey,
};
