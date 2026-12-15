'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const StoreMod = require('../apps/car_expenses/store');
const FuelMod = require('../apps/car_expenses/fuel');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-exp-'));
const store = new StoreMod.Store(dir, console);
store.add({ category: 'fuel', amount: 2500, liters: 40, odometerKm: 10000 });
store.add({ category: 'wash', amount: 500, odometerKm: 10100 });
const sum = store.monthSummary(new Date());
assert.strictEqual(sum.count, 2);
assert.strictEqual(sum.total, 3000);
assert.strictEqual(sum.fuel, 2500);

const fuel = new FuelMod.FuelWatch({
  store: store,
  settingsGet: function (k) { return k === 'fillThresholdL' ? 3 : (k === 'fuelPrice' ? 60 : null); },
  log: console,
});
fuel.ingest({ fluidLevelFuelTank: 10, mileageKilometre: 11000 });
const draft = fuel.ingest({ fluidLevelFuelTank: 45, mileageKilometre: 11000 });
assert.ok(draft);
assert.strictEqual(draft.liters, 35);
assert.strictEqual(draft.suggestedAmount, 2100);
assert.ok(store.getDraft());

console.log('smoke ok');
