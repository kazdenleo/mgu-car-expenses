'use strict';
const assert = require('assert');
const AmbientMod = require('../apps/cabin_lights/ambient');
const Fx = require('../apps/cabin_lights/fx');
const app = require('../apps/cabin_lights/app.json');

assert.strictEqual(AmbientMod.slotOf('FARBAUSWAHL_3'), 3);
assert.strictEqual(AmbientMod.slotOf(12), 12);
assert.strictEqual(AmbientMod.slotOf('x'), null);
assert.strictEqual(AmbientMod.modeOf('SPORT_DYNAMIC').mode, 'sport');
assert.strictEqual(AmbientMod.modeOf(4).mode, 'comfort');
assert.ok(AmbientMod.modeOf(20).phev);

const req = AmbientMod.request(5);
assert.strictEqual(req.controlMenuAmbientePanoramicRoofInteriorLighting, 'FARBAUSWAHL_5');
assert.strictEqual(req.controlModeAmbientePanoramicRoofInteriorLighting, 'SIGNAL_UNBEFUELLT');

assert.strictEqual(Fx.turnOf({ activeFunctionIndicateDirection: 'DAUERBLINKEN_LINKS' }), 'left');
assert.strictEqual(Fx.turnOf({ activeFunctionIndicateDirection: 'WARNBLINKEN_MANUELL' }), 'both');
assert.strictEqual(Fx.turnOf({ activeFunctionIndicateDirection: 8 }), 'right');
assert.deepStrictEqual(
  Fx.doorsOf({ statusDoorSwitchDRD: 1, statusDoorSwitchPSD: 'TUER_ZU' }),
  ['driver front']
);

assert.strictEqual(app.version, '0.2.1');
assert.ok(app.signals['de.bmw.body.Light']);
assert.ok(app.signals['com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu']);
const turnSetting = app.settings.find((s) => s.key === 'turnGlow');
assert.strictEqual(turnSetting.default, true);

require('../apps/cabin_lights/vendor/lin');
require('../apps/cabin_lights/vendor/scenes');
require('../apps/cabin_lights/vendor/lights');
require('../apps/cabin_lights/vendor/control');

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
  setTimeout(function () {
    assert.ok(sets.length >= 1);
    assert.strictEqual(sets[0].field, 'ambientLightInteriorColour');
    console.log('smoke_cabin_lights ok');
  }, AmbientMod.MIN_GAP_MS + 100);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
