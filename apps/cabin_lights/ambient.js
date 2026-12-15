'use strict';
/**
 * Safe OEM ambient colour control (BMW menu slots 1..12).
 *
 * Path: ComfortFunctionIuK.ambientLightInteriorColour — same mechanism as
 * BMW's own colour picker and Ambient Config's "BMW colour by number" mode.
 * Does NOT touch BDC LIN buses, exterior lamps, or strobe.
 *
 * Inspired by cauliflowermossgrape/idrive7-apps ambient_config/ambient.js (MIT).
 */
const EventEmitter = require('events');

const LIGHT = 'de.bmw.infotainment.misc.ComfortFunctionIuK';
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const SLOTS = 12;
const MIN_GAP_MS = 1500;
const UNFILLED = 'SIGNAL_UNBEFUELLT';

const BY_NAME = {
  SPORT_DYNAMIC: 1, SPORT_EXPERT: 2, SPORT_INDIVIDUAL: 3,
  COMFORT: 4, COMFORT_PLUS: 5, COMFORT_INDIVIDUAL: 6,
  ECO_PRO_EFFICIENT: 7, ECO_PRO_PLUS: 8, ECO_PRO_INDIVIDUAL: 9,
  ADAPTIVE: 10,
  PHEV_SPORT_STANDARD: 15, PHEV_SPORT_INDIVIDUAL: 16,
  PHEV_HYBRID_STANDARD: 17, PHEV_HYBRID_ECO: 18, PHEV_HYBRID_COMFORT: 19,
  PHEV_ELECTRIC_STANDARD: 20, PHEV_ELECTRIC_INDIVIDUAL: 21,
  PHEV_SPORT_PLUS: 23, BOOST: 28,
};
const BY_NUMBER = {
  1: 'sport', 2: 'sport', 3: 'sport',
  4: 'comfort', 5: 'comfort', 6: 'comfort',
  7: 'eco', 8: 'eco', 9: 'eco', 10: 'adaptive',
  15: 'sport', 16: 'sport', 23: 'sport', 28: 'sport',
  17: 'hybrid', 18: 'hybrid', 19: 'hybrid',
  20: 'electric', 21: 'electric',
};
const PHEV = [15, 16, 17, 18, 19, 20, 21, 22, 23];
const KIND_MODES = {
  ice: ['sport', 'comfort', 'eco', 'adaptive'],
  hybrid: ['sport', 'hybrid', 'electric', 'adaptive'],
};

function modeOf(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'number' || /^\d+$/.test(String(raw)) ? Number(raw) : BY_NAME[String(raw).toUpperCase()];
  if (n === undefined) {
    const w = String(raw).toUpperCase();
    const mode = /ADAPTIV/.test(w) ? 'adaptive'
      : /ELECTRIC|ELEKTR/.test(w) ? 'electric'
      : /HYBRID/.test(w) ? 'hybrid'
      : /SPORT|BOOST/.test(w) ? 'sport'
      : /COMFORT/.test(w) ? 'comfort'
      : /ECO/.test(w) ? 'eco' : null;
    return mode ? { mode: mode, phev: /PHEV|HYBRID|ELECTRIC/.test(w) } : null;
  }
  return { mode: BY_NUMBER[n] || null, phev: PHEV.indexOf(n) >= 0 };
}

function slotOf(raw) {
  const m = /^FARBAUSWAHL_(\d+)$/.exec(String(raw));
  const n = m ? Number(m[1]) : Number(raw);
  return (n === (n | 0) && n >= 1 && n <= SLOTS) ? n : null;
}

function request(n) {
  return {
    controlMenuAmbientePanoramicRoofInteriorLighting: 'FARBAUSWAHL_' + n,
    controlModeAmbientePanoramicRoofInteriorLighting: UNFILLED,
    controlDynamicInteriorLighting: UNFILLED,
    controlDynamicAmbienteInteriorLighting: UNFILLED,
    controlHueInteriorLighting: 4095,
    controlHueValueLayer1IndividualGroup: 255,
    controlHueValueLayer2IndividualGroup: 255,
    controlHueValueLayer3IndividualGroup: 255,
    controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting: 255,
  };
}

function Ambient(o) {
  EventEmitter.call(this);
  this.settings = o.settings;
  this.signals = o.signals;
  this.log = o.log || { info: function () {}, warn: function () {} };
  this.now = o.now || Date.now;
  this._slot = null;
  this._mode = null;
  this._own = null;
  this._ours = null;
  this._proxy = null;
  this._busy = false;
  this._want = null;
  this._last = -Infinity;
  this._timer = null;
  this._seen = [];
  this._held = false;
  this.error = null;
  this.available = false;
}
Ambient.prototype = Object.create(EventEmitter.prototype);
Ambient.prototype.constructor = Ambient;

Ambient.prototype.slot = function () { return this._slot; };
Ambient.prototype.mode = function () { return this._mode; };
Ambient.prototype.own = function () { return this._own; };
Ambient.prototype.modes = function () {
  return KIND_MODES[this.settings.get('carKind') === 'hybrid' ? 'hybrid' : 'ice'];
};

Ambient.prototype.start = function () {
  const self = this;
  return this.signals.watch(LIGHT, '1', {
    statusAmbientLightInteriorColour: function (v) { self._onColour(v); },
  }, this.log).then(function (light) {
    self._proxy = light && light.proxy;
    self.available = !!(light && light.proxy);
    if (light && light.error) {
      self.error = light.error;
      self.log.warn('ambient light: ' + light.error);
    }
    return self.signals.watch(FES, '1', {
      statusFESVehicleDynamicSwitchHMI: function (v) { self._onDrive(v); },
    }, self.log);
  }).then(function (fes) {
    if (fes && fes.error) self.log.warn('driving mode: ' + fes.error);
    self.emit('change');
  }).catch(function (e) {
    self.log.warn('ambient start: ' + (e && e.message || e));
  });
};

Ambient.prototype._onColour = function (v) {
  const n = slotOf(v && v.statusMenuAmbientePanoramicRoofInteriorLighting);
  if (n === null || n === this._slot) return;
  this._slot = n;
  if (n !== this._ours) {
    if (this._own !== n) this.log.info('ambient: colour ' + n + ' (driver)');
    this._own = n;
    this._ours = null;
  }
  this.emit('change');
};

Ambient.prototype._onDrive = function (v) {
  const raw = v && v.actualValueModeDrivingExperience;
  if (this._seen.length < 20 && this._seen.indexOf(String(raw)) < 0) {
    this._seen.push(String(raw));
    this.log.info('ambient: drive mode raw ' + raw);
  }
  const got = modeOf(raw);
  if (!got) return;
  if (got.phev && this.settings.get('carKind') !== 'hybrid') {
    try { this.settings.set('carKind', 'hybrid', 'user'); } catch (e) {
      try { this.settings.set('carKind', 'hybrid'); } catch (e2) { /* ignore */ }
    }
  }
  if (!got.mode || got.mode === this._mode) return;
  this._mode = got.mode;
  this.log.info('ambient: driving mode ' + got.mode);
  this.followDrive();
  this.emit('change');
};

/** Apply drive-mode colour if mode=drive. Slot 0 = leave as is / restore own. */
Ambient.prototype.followDrive = function () {
  if (this._held) return;
  if (this.settings.get('mode') !== 'drive' || !this._mode) return;
  const n = Number(this.settings.get(this._mode)) || 0;
  if (n >= 1 && n <= SLOTS) this._write(n, 'mode');
  else if (this.settings.get('restore') !== 'off' && this._own != null) this._write(this._own, 'own');
};

Ambient.prototype.setSlot = function (n) {
  if (!(n >= 1 && n <= SLOTS)) return;
  this._own = n;
  this._ours = null;
  this._write(n, 'hand');
};

/** Soft RPM map: interpolate idle→high slots by rpm fraction. Rate-limited writes. */
Ambient.prototype.setRpmSlot = function (rpm) {
  if (this._held) return;
  if (this.settings.get('mode') !== 'rpm') return;
  const idle = Number(this.settings.get('rpmIdleSlot')) || 1;
  const high = Number(this.settings.get('rpmHighSlot')) || 3;
  const red = Number(this.settings.get('rpmRedline')) || 6500;
  const r = Math.max(0, Math.min(1, (Number(rpm) || 0) / red));
  // Map to discrete OEM slots between idle and high (inclusive)
  const lo = Math.min(idle, high);
  const hi = Math.max(idle, high);
  const n = Math.round(lo + r * (hi - lo));
  const slot = Math.max(1, Math.min(SLOTS, n));
  this._write(slot, 'rpm');
};

Ambient.prototype.applyMode = function () {
  if (this._held) return;
  const m = this.settings.get('mode') || 'off';
  if (m === 'off') {
    if (this.settings.get('restore') !== 'off' && this._own != null) this._write(this._own, 'own');
    return;
  }
  if (m === 'manual') {
    const n = Number(this.settings.get('manualSlot')) || 1;
    this.setSlot(n);
    return;
  }
  if (m === 'drive') this.followDrive();
};

/** Stop writing (Stop all / another app). Optionally restore driver colour. */
Ambient.prototype.hold = function (on) {
  this._held = !!on;
  if (on && this.settings.get('restore') !== 'off' && this._own != null) {
    this._held = false;
    this._write(this._own, 'own');
    this._held = true;
  }
  this.emit('change');
};

Ambient.prototype._write = function (n, why) {
  if (this._held && why !== 'own') return;
  this._want = { n: n, why: why };
  this._next();
};

Ambient.prototype._next = function () {
  const self = this;
  if (this._busy || !this._want) return;
  const wait = this._last + MIN_GAP_MS - this.now();
  if (wait > 0) {
    if (!this._timer) {
      this._timer = setTimeout(function () {
        self._timer = null;
        self._next();
      }, wait);
    }
    return;
  }
  const w = this._want;
  this._want = null;
  if (w.why === 'mode' || w.why === 'rpm') this._ours = w.n;
  else if (w.why === 'own') this._ours = null;
  if (w.n === this._slot) return;
  if (!this._proxy) {
    this.log.warn('ambient: colour ' + w.n + ' not set (no proxy)');
    return;
  }
  this._busy = true;
  this._last = this.now();
  this.log.info('ambient: set colour ' + w.n + ' (' + w.why + ')');
  Promise.resolve()
    .then(function () {
      return self.signals.set(self._proxy, 'ambientLightInteriorColour', request(w.n));
    })
    .then(function () { self.error = null; }, function (e) {
      self.error = String(e && e.message || e);
      self.log.warn('ambient set ' + w.n + ': ' + self.error);
    })
    .then(function () {
      self._busy = false;
      self.emit('change');
      self._next();
    });
};

Ambient.prototype.stop = function () {
  clearTimeout(this._timer);
  this._timer = null;
  if (this.settings.get('restore') !== 'off' && this._own != null && this._proxy) {
    this._held = false;
    this._want = { n: this._own, why: 'own' };
    this._next();
  }
};

module.exports = {
  Ambient: Ambient,
  modeOf: modeOf,
  slotOf: slotOf,
  request: request,
  SLOTS: SLOTS,
  MIN_GAP_MS: MIN_GAP_MS,
  KIND_MODES: KIND_MODES,
};
