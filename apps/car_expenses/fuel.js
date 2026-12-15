'use strict';
/**
 * Detect refuels from KombiIF.statusRangeTankStatus tank level rises.
 * Same idea as community trip apps: +N litres (default 3) between samples
 * or across ignition cycles counts as a fill.
 */
function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return null;
}

function decodeTank(v) {
  if (!v || typeof v !== 'object') return { liters: null, odo: null, range: null };
  const liters = num(v.fluidLevelFuelTank != null ? v.fluidLevelFuelTank : v.fuelLevel);
  const odo = num(
    v.mileageKilometre != null ? v.mileageKilometre
      : (v.mileageKilometer != null ? v.mileageKilometer
        : (v.totalDistance != null ? v.totalDistance : v.odometer))
  );
  const range = num(v.range != null ? v.range : v.remainingRange);
  // 255 often means invalid tank reading on these cars
  return {
    liters: liters != null && liters >= 0 && liters < 250 ? liters : null,
    odo: odo != null && odo >= 0 && odo < 2e6 ? odo : null,
    range: range != null && range >= 0 && range < 2000 ? range : null,
  };
}

/**
 * @param {object} opts
 * @param {object} opts.store Store instance
 * @param {function} opts.settingsGet (key) => value
 * @param {object} opts.log
 * @param {function} [opts.onDraft] called when a new fill draft is created
 */
function FuelWatch(opts) {
  this.store = opts.store;
  this.settingsGet = opts.settingsGet;
  this.log = opts.log || { info: function () {}, warn: function () {} };
  this.onDraft = opts.onDraft || function () {};
  this.last = this.store.getTankState() || { liters: null, odo: null, at: 0 };
}

FuelWatch.prototype.threshold = function () {
  const n = Number(this.settingsGet('fillThresholdL'));
  return isFinite(n) && n > 0 ? n : 3;
};

FuelWatch.prototype.ingest = function (raw) {
  const cur = decodeTank(raw);
  if (cur.liters == null && cur.odo == null) return null;

  const prev = this.last;
  const thr = this.threshold();
  let draft = null;

  if (prev.liters != null && cur.liters != null && cur.liters - prev.liters >= thr) {
    const liters = Math.round((cur.liters - prev.liters) * 10) / 10;
    const price = Number(this.settingsGet('fuelPrice')) || 0;
    const fuelType = this.settingsGet('fuelType') || 'ai95';
    const cap = Number(this.settingsGet('tankCapacityL')) || 0;
    // Near capacity after fill → treat as full tank (for l/100 km).
    const fullTank = cap > 0 ? (cur.liters >= cap * 0.92) : (cur.liters >= 45);
    draft = {
      category: 'fuel',
      liters: liters,
      odometerKm: cur.odo != null ? cur.odo : prev.odo,
      tankBefore: prev.liters,
      tankAfter: cur.liters,
      suggestedAmount: price > 0 ? Math.round(liters * price) : null,
      fuelType: fuelType,
      fullTank: fullTank,
      note: fuelType,
      at: Date.now(),
      auto: true,
    };
    this.log.info('refuel detected: +' + liters + ' L (tank ' + prev.liters + ' -> ' + cur.liters + ')');
    this.store.setDraft(draft);
    this.onDraft(draft);
  }

  // Persist tank snapshot (even without a fill) so a rise across restarts is seen
  if (cur.liters != null || cur.odo != null) {
    this.last = {
      liters: cur.liters != null ? cur.liters : prev.liters,
      odo: cur.odo != null ? cur.odo : prev.odo,
      range: cur.range != null ? cur.range : prev.range,
      at: Date.now(),
    };
    this.store.setTankState(this.last);
  }
  return draft;
};

FuelWatch.prototype.current = function () {
  return this.last;
};

module.exports = {
  FuelWatch: FuelWatch,
  decodeTank: decodeTank,
};
