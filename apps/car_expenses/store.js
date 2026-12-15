'use strict';
/**
 * Persistent journal for car expenses + service intervals and work log.
 * Node 8 only.
 */
const fs = require('fs');
const path = require('path');

/** Always-on expense categories (user can hide none of the core fuel/service). */
const CATEGORIES = [
  { id: 'fuel', title: 'Топливо', core: true },
  { id: 'wash', title: 'Мойка' },
  { id: 'tires', title: 'Шины' },
  { id: 'service', title: 'Сервис', core: true },
  { id: 'insurance', title: 'Страховка' },
  { id: 'parking', title: 'Парковка' },
  { id: 'tolls', title: 'Платные дороги' },
  { id: 'fines', title: 'Штрафы' },
  { id: 'parts', title: 'Запчасти' },
  { id: 'tax', title: 'Налог / регистрация' },
  { id: 'other', title: 'Прочее', core: true },
];

/** Optional categories the user can add from Settings (not in the default list). */
const CATEGORY_CATALOG = [
  { id: 'charging', title: 'Зарядка EV' },
  { id: 'gas', title: 'Газ / LPG' },
  { id: 'detailing', title: 'Детейлинг' },
  { id: 'towing', title: 'Эвакуатор' },
  { id: 'ferry', title: 'Паром / жд' },
  { id: 'accessories', title: 'Аксессуары' },
  { id: 'subscription', title: 'Подписки BMW' },
  { id: 'glass', title: 'Стёкла / фары' },
  { id: 'body', title: 'Кузов / покраска' },
  { id: 'diagnostics', title: 'Диагностика' },
];

/** Short names for «своя категория» (no free-text keyboard on iDrive). */
const CATEGORY_NAME_PRESETS = [
  'Аренда',
  'Ключи / брелок',
  'Чип-тюнинг',
  'Охранная система',
  'Зимняя подготовка',
  'Летняя подготовка',
  'Подарки в авто',
  'Прочее',
];

const FUEL_TYPES = [
  { id: 'ai95', title: 'АИ-95' },
  { id: 'ai98', title: 'АИ-98' },
  { id: 'ai92', title: 'АИ-92' },
  { id: 'diesel', title: 'Дизель' },
  { id: 'gas', title: 'Газ / LPG' },
  { id: 'electric', title: 'Электро' },
];

const CURRENCIES = [
  { id: 'RUB', title: 'руб (RUB)' },
  { id: 'EUR', title: 'EUR' },
  { id: 'USD', title: 'USD' },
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

function findInList(list, id) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}

function categoryTitle(id, categories) {
  const list = categories || CATEGORIES;
  const hit = findInList(list, id);
  if (hit) return hit.title;
  const cat = findInList(CATEGORY_CATALOG, id);
  if (cat) return cat.title;
  return id || 'Прочее';
}

function fuelTypeTitle(id) {
  const hit = findInList(FUEL_TYPES, id);
  return hit ? hit.title : (id || 'АИ-95');
}

function defaultCategories() {
  return CATEGORIES.map(function (c) {
    return { id: c.id, title: c.title, core: !!c.core };
  });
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
    version: 3,
    entries: [],
    draft: null,
    tank: null,
    intervals: defaultIntervalRows(),
    works: [],
    categories: defaultCategories(),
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
      this.data.categories = this._mergeCategories(j.categories);
      this.data.version = 3;
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') this.log.warn('expenses load: ' + (e.message || e));
  }
};

Store.prototype._mergeCategories = function (saved) {
  if (!Array.isArray(saved) || !saved.length) return defaultCategories();
  const out = [];
  const seen = {};
  saved.forEach(function (c) {
    if (!c || !c.id || !c.title || seen[c.id]) return;
    seen[c.id] = true;
    const builtin = findInList(CATEGORIES, c.id);
    out.push({
      id: String(c.id),
      title: String(c.title).slice(0, 40),
      core: !!(c.core || (builtin && builtin.core)),
    });
  });
  // ensure core builtins always present
  defaultCategories().forEach(function (def) {
    if (def.core && !seen[def.id]) {
      out.unshift(def);
      seen[def.id] = true;
    }
  });
  return out.length ? out : defaultCategories();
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

Store.prototype.categories = function () {
  return this.data.categories.slice();
};

Store.prototype.categoryTitle = function (id) {
  return categoryTitle(id, this.data.categories);
};

Store.prototype.catalogAvailable = function () {
  const have = {};
  this.data.categories.forEach(function (c) { have[c.id] = true; });
  const out = CATEGORY_CATALOG.filter(function (c) { return !have[c.id]; });
  // also offer builtins that user removed (non-core)
  CATEGORIES.forEach(function (c) {
    if (!c.core && !have[c.id] && !findInList(out, c.id)) {
      out.push({ id: c.id, title: c.title });
    }
  });
  return out;
};

Store.prototype.addCategory = function (spec) {
  if (!spec) return null;
  let id = spec.id;
  let title = (spec.title && String(spec.title).trim()) || '';
  if (!id && title) {
    id = 'c_' + title.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '_').slice(0, 24);
    if (!id || id === 'c_') id = 'c_' + Date.now().toString(36);
  }
  if (!id || !title) return null;
  if (findInList(this.data.categories, id)) return null;
  const row = { id: id, title: title.slice(0, 40), core: false };
  this.data.categories.push(row);
  this._save();
  return row;
};

Store.prototype.removeCategory = function (id) {
  const cur = findInList(this.data.categories, id);
  if (!cur || cur.core) return false;
  this.data.categories = this.data.categories.filter(function (c) { return c.id !== id; });
  this._save();
  return true;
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
    fullTank: entry.fullTank != null ? !!entry.fullTank : null,
    pricePerL: entry.pricePerL != null && isFinite(entry.pricePerL) ? Number(entry.pricePerL) : null,
    createdAt: Date.now(),
  };
  if (e.category === 'fuel' && e.liters > 0 && e.amount > 0 && e.pricePerL == null) {
    e.pricePerL = Math.round((e.amount / e.liters) * 100) / 100;
  }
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
  let service = 0;
  const byCat = {};
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const a = Number(e.amount) || 0;
    total += a;
    byCat[e.category] = (byCat[e.category] || 0) + a;
    if (e.category === 'fuel') {
      fuel += a;
      if (e.liters) liters += Number(e.liters) || 0;
    } else if (e.category === 'service') {
      service += a;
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
  const day = (when instanceof Date ? when : new Date()).getDate() || 1;
  return {
    key: key,
    total: total,
    fuel: fuel,
    service: service,
    other: Math.max(0, total - fuel - service),
    liters: liters,
    byCat: byCat,
    count: list.length,
    km: km,
    perKm: km && km > 0 ? total / km : null,
    fuelPerKm: km && km > 0 && fuel > 0 ? fuel / km : null,
    perDay: total / day,
    avgPrice: liters > 0 ? fuel / liters : null,
  };
};

/**
 * Fuel economy from consecutive fills with odometer (tank-to-tank when fullTank).
 * @returns {{ lPer100, lastLPer100, avgPrice, samples, totalKm, totalLiters }}
 */
Store.prototype.fuelEconomy = function () {
  const fills = this.data.entries.filter(function (e) {
    return e.category === 'fuel' && e.liters > 0 && e.odometerKm != null && isFinite(e.odometerKm);
  }).slice().sort(function (a, b) {
    if (a.odometerKm !== b.odometerKm) return a.odometerKm - b.odometerKm;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });

  let sumL = 0;
  let sumKm = 0;
  let lastLPer100 = null;
  let priceSum = 0;
  let priceN = 0;
  const samples = [];

  for (let i = 0; i < fills.length; i++) {
    const f = fills[i];
    const ppl = f.pricePerL != null ? f.pricePerL
      : (f.amount > 0 && f.liters > 0 ? f.amount / f.liters : null);
    if (ppl != null && isFinite(ppl)) { priceSum += ppl; priceN++; }

    if (i === 0) continue;
    const prev = fills[i - 1];
    const dKm = f.odometerKm - prev.odometerKm;
    if (!(dKm > 20) || !(f.liters > 0)) continue;
    // Prefer closing on full tank; otherwise use every pair (partials still measure).
    if (f.fullTank === false) continue;
    const l100 = (f.liters / dKm) * 100;
    if (!(l100 >= 2) || l100 > 30) continue; // ignore absurd / missing odo jumps
    samples.push({ from: prev.odometerKm, to: f.odometerKm, km: dKm, liters: f.liters, lPer100: l100 });
    sumL += f.liters;
    sumKm += dKm;
    lastLPer100 = l100;
  }

  return {
    lPer100: sumKm > 0 ? (sumL / sumKm) * 100 : null,
    lastLPer100: lastLPer100,
    avgPrice: priceN > 0 ? priceSum / priceN : null,
    samples: samples.length,
    totalKm: sumKm || null,
    totalLiters: sumL || null,
  };
};

/** Last N calendar months of totals (oldest → newest). */
Store.prototype.monthHistory = function (n, when) {
  const now = when || new Date();
  const out = [];
  const count = n || 6;
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 15);
    const s = this.monthSummary(d);
    out.push({
      key: s.key,
      label: s.key.slice(5), // MM
      total: s.total,
      fuel: s.fuel,
      liters: s.liters,
      km: s.km,
    });
  }
  return out;
};

/**
 * Trip cost estimate from average l/100 and price/L.
 * @returns {{ liters, cost, lPer100, pricePerL }}
 */
Store.prototype.tripEstimate = function (km, pricePerL) {
  const eco = this.fuelEconomy();
  const l100 = eco.lPer100 > 0 ? eco.lPer100 : null;
  const price = pricePerL > 0 ? pricePerL : (eco.avgPrice > 0 ? eco.avgPrice : null);
  if (!(km > 0) || !l100) {
    return { liters: null, cost: null, lPer100: l100, pricePerL: price };
  }
  const liters = (km / 100) * l100;
  const cost = price != null ? liters * price : null;
  return { liters: liters, cost: cost, lPer100: l100, pricePerL: price };
};

/** Dashboard bundle for the summary screen. */
Store.prototype.dashboard = function (when, tankLiters, tankCap) {
  const now = when || new Date();
  const cur = this.monthSummary(now);
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 15);
  const prev = this.monthSummary(prevDate);
  const eco = this.fuelEconomy();
  let rangeKm = null;
  if (tankLiters != null && eco.lPer100 > 0) {
    rangeKm = Math.round((tankLiters / eco.lPer100) * 100);
  }
  const topCats = Object.keys(cur.byCat).map(function (id) {
    return { id: id, amount: cur.byCat[id], title: categoryTitle(id) };
  }).sort(function (a, b) { return b.amount - a.amount; }).slice(0, 3);

  return {
    month: cur,
    prevMonth: prev,
    eco: eco,
    rangeKm: rangeKm,
    topCats: topCats,
    history: this.monthHistory(6, now),
    deltaTotal: prev.total > 0 ? cur.total - prev.total : null,
  };
};

module.exports = {
  Store: Store,
  CATEGORIES: CATEGORIES,
  CATEGORY_CATALOG: CATEGORY_CATALOG,
  CATEGORY_NAME_PRESETS: CATEGORY_NAME_PRESETS,
  FUEL_TYPES: FUEL_TYPES,
  CURRENCIES: CURRENCIES,
  WORK_TYPES: WORK_TYPES,
  DEFAULT_INTERVALS: DEFAULT_INTERVALS,
  categoryTitle: categoryTitle,
  fuelTypeTitle: fuelTypeTitle,
  workTypeById: workTypeById,
  workTitleOf: workTitleOf,
  intervalStatus: intervalStatus,
  todayStr: todayStr,
  addMonths: addMonths,
  fmtKm: fmtKm,
  monthKey: monthKey,
};
