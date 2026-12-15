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

const w = store.saveWork({
  typeId: 'oil',
  date: '2026-12-01',
  odometerKm: 12000,
  amount: 4500,
});
assert.strictEqual(w.title.indexOf('масла') >= 0 || w.typeId === 'oil', true);
const oil = store.intervalById('oil');
assert.strictEqual(oil.lastDoneKm, 12000);
assert.strictEqual(oil.lastDoneDate, '2026-12-01');
const st = StoreMod.intervalStatus(oil, 12500, '2026-12-15');
assert.ok(st.state === 'ok' || st.state === 'soon');

store.saveWork({
  id: w.id,
  typeId: 'oil',
  date: '2026-12-10',
  odometerKm: 12100,
  amount: 4500,
  skipExpense: true,
});
assert.strictEqual(store.workById(w.id).odometerKm, 12100);
assert.strictEqual(store.intervalById('oil').lastDoneKm, 12100);

const custom = store.saveWork({
  typeId: 'other',
  title: 'Полировка фар',
  date: '2026-12-12',
  odometerKm: 12200,
  amount: 0,
});
assert.strictEqual(custom.title, 'Полировка фар');

const cats0 = store.categories();
assert.ok(cats0.length >= 7);
assert.ok(cats0.some(function (c) { return c.id === 'tolls'; }));
const added = store.addCategory({ id: 'charging', title: 'Зарядка EV' });
assert.ok(added);
assert.ok(store.categories().some(function (c) { return c.id === 'charging'; }));
assert.strictEqual(store.removeCategory('fuel'), false); // core
assert.strictEqual(store.removeCategory('charging'), true);
assert.strictEqual(StoreMod.fuelTypeTitle('ai98'), 'АИ-98');

const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-eco-'));
const ecoStore = new StoreMod.Store(dir2, console);
ecoStore.add({ category: 'fuel', amount: 3000, liters: 50, odometerKm: 20000, fullTank: true });
ecoStore.add({ category: 'fuel', amount: 2800, liters: 48, odometerKm: 20600, fullTank: true }); // 8.0 л/100
const eco = ecoStore.fuelEconomy();
assert.ok(Math.abs(eco.lPer100 - 8) < 0.2, 'l/100=' + eco.lPer100);
assert.strictEqual(eco.samples, 1);
const dash = ecoStore.dashboard(new Date(), 30, 60);
assert.ok(dash.rangeKm != null && dash.rangeKm > 200);
assert.strictEqual(dash.history.length, 6);
const trip = ecoStore.tripEstimate(200, 60);
assert.ok(Math.abs(trip.liters - 16) < 0.5);
assert.ok(Math.abs(trip.cost - 960) < 30);

console.log('smoke ok');
