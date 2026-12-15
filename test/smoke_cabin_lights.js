'use strict';
const assert = require('assert');
const AmbientMod = require('../apps/cabin_lights/ambient');

assert.strictEqual(AmbientMod.slotOf('FARBAUSWAHL_3'), 3);
assert.strictEqual(AmbientMod.slotOf(12), 12);
assert.strictEqual(AmbientMod.slotOf('x'), null);
assert.strictEqual(AmbientMod.modeOf('SPORT_DYNAMIC').mode, 'sport');
assert.strictEqual(AmbientMod.modeOf(4).mode, 'comfort');
assert.ok(AmbientMod.modeOf(20).phev);

const req = AmbientMod.request(5);
assert.strictEqual(req.controlMenuAmbientePanoramicRoofInteriorLighting, 'FARBAUSWAHL_5');
assert.strictEqual(req.controlModeAmbientePanoramicRoofInteriorLighting, 'SIGNAL_UNBEFUELLT');

let sets = [];
const settings = {
  _d: { mode: 'rpm', rpmIdleSlot: 1, rpmHighSlot: 5, rpmRedline: 5000, restore: 'on', carKind: 'ice' },
  get: function (k) { return this._d[k]; },
  set: function (k, v) { this._d[k] = v; },
};
const signals = {
  watch: function () {
    return Promise.resolve({ proxy: { id: 'fake' }, error: null });
  },
  set: function (proxy, field, val) {
    sets.push({ field: field, val: val });
    return Promise.resolve();
  },
};
const amb = new AmbientMod.Ambient({
  settings: settings,
  signals: signals,
  log: console,
  now: function () { return Date.now(); },
});

amb.start().then(function () {
  assert.ok(amb.available);
  amb.setRpmSlot(0);
  amb.setRpmSlot(5000);
  // rate limit: second write may be queued
  setTimeout(function () {
    assert.ok(sets.length >= 1);
    assert.strictEqual(sets[0].field, 'ambientLightInteriorColour');
    console.log('smoke_cabin_lights ok');
  }, AmbientMod.MIN_GAP_MS + 100);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
