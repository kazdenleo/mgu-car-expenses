'use strict';
/**
 * Persistent journal for car expenses (Node 8, head-unit dataDir).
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

function categoryTitle(id) {
  for (let i = 0; i < CATEGORIES.length; i++) {
    if (CATEGORIES[i].id === id) return CATEGORIES[i].title;
  }
  return id || 'Прочее';
}

function Store(dataDir, log) {
  this.file = path.join(dataDir || '.', 'expenses.json');
  this.log = log || { warn: function () {}, info: function () {} };
  this.data = { version: 1, entries: [], draft: null, tank: null };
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
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') this.log.warn('expenses load: ' + (e.message || e));
  }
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
    date: entry.date || new Date().toISOString().slice(0, 10),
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

Store.prototype.setDraft = function (draft) {
  this.data.draft = draft;
  this._save();
};

Store.prototype.clearDraft = function () {
  this.data.draft = null;
  this._save();
};

Store.prototype.getTankState = function () { return this.data.tank; };

Store.prototype.setTankState = function (tank) {
  this.data.tank = tank;
  this._save();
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
  categoryTitle: categoryTitle,
  monthKey: monthKey,
};
