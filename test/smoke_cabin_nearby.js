'use strict';
const assert = require('assert');
const Seeds = require('../apps/cabin_nearby/seeds');
const Pos = require('../apps/cabin_nearby/position');
const Wiki = require('../apps/cabin_nearby/wiki');
const { Feed } = require('../apps/cabin_nearby/feed');
const app = require('../apps/cabin_nearby/app.json');

assert.strictEqual(app.id, 'cabin_nearby');
assert.strictEqual(app.version, '0.1.2');
assert.ok(app.settings.some(function (s) { return s.key === 'speech'; }));

const Speech = require('../apps/cabin_nearby/speech');
assert.deepStrictEqual(Speech.chunkText('a'.repeat(10)), ['aaaaaaaaaa']);
assert.ok(Speech.chunkText('слово '.repeat(50)).length >= 2);

const d = Seeds.haversineKm(55.75, 37.62, 55.75, 37.62);
assert.ok(d < 0.01);

const near = Seeds.nearestRegion(55.75, 37.62);
assert.ok(near && near.region && near.region.id === 'msk');
assert.ok(Seeds.localCards(55.75, 37.62, 'facts').length >= 1);

const found = Pos.findCoords({ a: { position: { latitude: 55.1, longitude: 37.2 } } }, 0);
assert.deepStrictEqual(found, { lat: 55.1, lon: 37.2 });

const settings = {
  _d: { mode: 'mix', radiusKm: 8, online: 'off', demo: 'on' },
  get: function (k) { return this._d[k]; },
  set: function (k, v) { this._d[k] = v; },
};
const feed = new Feed({ settings: settings, log: console, dataDir: null });
feed.refresh({ lat: 55.75, lon: 37.62 }).then(function (cards) {
  assert.ok(cards.length >= 1);
  assert.strictEqual(feed.status, 'local');
  console.log('smoke_cabin_nearby local ok (' + cards.length + ' cards)');

  // online probe (skip soft-fail if no network)
  settings._d.online = 'on';
  return Wiki.nearbyFacts(55.7558, 37.6173, 5).then(function (wiki) {
    assert.ok(Array.isArray(wiki));
    console.log('smoke_cabin_nearby wiki ok (' + wiki.length + ' places)');
  }, function (e) {
    console.log('smoke_cabin_nearby wiki skipped: ' + (e && e.message || e));
  });
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
