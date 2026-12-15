'use strict';
/**
 * Merge local region seeds + online Wikipedia into a card feed.
 * Caches last successful online pack in dataDir (short TTL).
 */
const fs = require('fs');
const path = require('path');
const { localCards } = require('./seeds');
const Wiki = require('./wiki');

const CACHE_FILE = 'nearby_cache.json';
const CACHE_MS = 30 * 60 * 1000;

function Feed(o) {
  this.settings = o.settings;
  this.log = o.log || { info: function () {}, warn: function () {} };
  this.dataDir = o.dataDir || null;
  this.cards = [];
  this.status = 'idle';
  this.error = null;
  this._at = null;
  this._busy = false;
}

Feed.prototype._cachePath = function () {
  return this.dataDir ? path.join(this.dataDir, CACHE_FILE) : null;
};

Feed.prototype._readCache = function (lat, lon) {
  const file = this._cachePath();
  if (!file) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || !Array.isArray(j.cards)) return null;
    if (Date.now() - (j.at || 0) > CACHE_MS) return null;
    if (j.lat == null || j.lon == null) return null;
    const dlat = Math.abs(j.lat - lat);
    const dlon = Math.abs(j.lon - lon);
    if (dlat > 0.05 || dlon > 0.05) return null; // ~5 km
    return j.cards;
  } catch (e) {
    return null;
  }
};

Feed.prototype._writeCache = function (lat, lon, cards) {
  const file = this._cachePath();
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ at: Date.now(), lat: lat, lon: lon, cards: cards }));
  } catch (e) {
    this.log.warn('nearby cache: ' + e);
  }
};

Feed.prototype.refresh = function (pos) {
  const self = this;
  if (!pos || pos.lat == null) {
    this.cards = [];
    this.status = 'no_pos';
    return Promise.resolve(this.cards);
  }
  if (this._busy) return Promise.resolve(this.cards);
  this._busy = true;
  const mode = this.settings.get('mode') || 'mix';
  const radius = Number(this.settings.get('radiusKm')) || 8;
  const online = this.settings.get('online') !== 'off';
  const local = localCards(pos.lat, pos.lon, mode);

  const cached = online ? this._readCache(pos.lat, pos.lon) : null;
  if (cached && cached.length) {
    this.cards = merge(local, cached, mode);
    this.status = 'cache';
    this.error = null;
    this._busy = false;
    // refresh in background
    this._fetchOnline(pos, radius, mode, local).catch(function () {});
    return Promise.resolve(this.cards);
  }

  this.status = online ? 'loading' : 'local';
  this.cards = local.slice();

  if (!online) {
    this._busy = false;
    return Promise.resolve(this.cards);
  }

  return this._fetchOnline(pos, radius, mode, local).then(function (cards) {
    self._busy = false;
    return cards;
  }, function (e) {
    self._busy = false;
    self.error = String(e && e.message || e);
    self.status = 'offline';
    self.cards = local.slice();
    self.log.warn('nearby online: ' + self.error);
    return self.cards;
  });
};

Feed.prototype._fetchOnline = function (pos, radius, mode, local) {
  const self = this;
  return Wiki.nearbyFacts(pos.lat, pos.lon, radius).then(function (wiki) {
    self._writeCache(pos.lat, pos.lon, wiki);
    self.cards = merge(local, wiki, mode);
    self.status = wiki.length ? 'online' : 'local';
    self.error = null;
    self._at = { lat: pos.lat, lon: pos.lon };
    return self.cards;
  });
};

function merge(local, wiki, mode) {
  const facts = [];
  const quiz = [];
  (local || []).forEach(function (c) {
    if (c.kind === 'quiz') quiz.push(c); else facts.push(c);
  });
  (wiki || []).forEach(function (c) { facts.push(c); });
  // prefer nearer wiki facts first
  facts.sort(function (a, b) {
    return (a.distKm || 99) - (b.distKm || 99);
  });
  if (mode === 'facts') return facts;
  if (mode === 'quiz') return quiz.length ? quiz : facts.slice(0, 3).map(factToQuiz);
  // mix: interleave a quiz after every few facts
  const out = [];
  let qi = 0;
  for (let i = 0; i < facts.length; i++) {
    out.push(facts[i]);
    if (quiz[qi] && (i % 3 === 2)) { out.push(quiz[qi]); qi++; }
  }
  while (qi < quiz.length) { out.push(quiz[qi]); qi++; }
  return out.length ? out : facts;
}

/** Soft quiz from a fact when local quiz pack is empty. */
function factToQuiz(f) {
  const title = f.title || 'Место';
  return {
    kind: 'quiz',
    source: 'gen',
    region: f.region || '',
    title: title,
    text: 'О чём статья «' + title + '» поблизости?',
    answers: [title, 'Неизвестный музей', 'Случайный парк', 'Торговый центр'],
    ok: 0,
    why: (f.text || '').slice(0, 120),
    distKm: f.distKm,
  };
}

module.exports = { Feed: Feed };
