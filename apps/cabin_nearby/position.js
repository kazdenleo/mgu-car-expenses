'use strict';
/**
 * Car position for Nearby.
 * Tries Guidance conclusiveDart / GuidanceEventList queryContent (CCP).
 * Demo settings supply a fix when the car has none (emulator / no nav).
 */
const EventEmitter = require('events');

const GUIDANCE = 'de.bmw.infotainment.navigation.guiding.Guidance';
const EVENT_LIST = 'de.bmw.infotainment.navigation.guiding.GuidanceEventList';
const DEMO = {
  on: { lat: 55.7558, lon: 37.6173, label: 'Москва (demo)' },
  spb: { lat: 59.9311, lon: 30.3609, label: 'СПб (demo)' },
};

function isFiniteNum(n) {
  return typeof n === 'number' && isFinite(n) && Math.abs(n) < 180;
}

/** Walk an object for latitude/longitude-like keys (Guidance replies). */
function findCoords(v, depth) {
  if (v == null || depth > 10) return null;
  if (typeof v !== 'object') return null;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const c = findCoords(v[i], depth + 1);
      if (c) return c;
    }
    return null;
  }
  const lat = v.latitude != null ? v.latitude : (v.lat != null ? v.lat : v.Latitude);
  const lon = v.longitude != null ? v.longitude : (v.lon != null ? v.lon : (v.lng != null ? v.lng : v.Longitude));
  if (isFiniteNum(Number(lat)) && isFiniteNum(Number(lon))) {
    return { lat: Number(lat), lon: Number(lon) };
  }
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const c = findCoords(v[keys[i]], depth + 1);
    if (c) return c;
  }
  return null;
}

function eventQuery() {
  return {
    viewConfigs: [{
      viewport: {
        startPoint: { anchorPoint: { standardReferencePoint: 'CCP' }, offsets: [] },
        maxElementCount: 4,
        endPoints: [],
        includedTypes: ['INCLUDE_ACTIVE_MANEUVERS', 'INCLUDE_DESTINATIONS'],
      },
      options: [],
      minimumUpdateIntervalMs: 2000,
      segmentItemRasterLength: 100,
    }],
  };
}

function Position(o) {
  EventEmitter.call(this);
  this.signals = o.signals;
  this.settings = o.settings;
  this.log = o.log || { info: function () {}, warn: function () {} };
  this.lat = null;
  this.lon = null;
  this.source = null;
  this.error = null;
  this._timer = null;
  this._proxy = null;
}
Position.prototype = Object.create(EventEmitter.prototype);
Position.prototype.constructor = Position;

Position.prototype.fix = function () {
  if (isFiniteNum(this.lat) && isFiniteNum(this.lon)) {
    return { lat: this.lat, lon: this.lon, source: this.source };
  }
  const demo = this.settings.get('demo');
  if (demo === 'on' || demo === 'spb') {
    const d = DEMO[demo] || DEMO.on;
    return { lat: d.lat, lon: d.lon, source: 'demo', label: d.label };
  }
  if (demo === 'auto' && this.error) {
    const d = DEMO.on;
    return { lat: d.lat, lon: d.lon, source: 'demo', label: d.label };
  }
  return null;
};

Position.prototype._set = function (lat, lon, source) {
  if (!isFiniteNum(lat) || !isFiniteNum(lon)) return;
  if (Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01) return;
  const same = this.lat != null
    && Math.abs(this.lat - lat) < 0.00005
    && Math.abs(this.lon - lon) < 0.00005;
  this.lat = lat;
  this.lon = lon;
  this.source = source;
  this.error = null;
  if (!same) this.emit('fix', this.fix());
};

Position.prototype.start = function () {
  const self = this;
  const sig = this.signals;
  if (!sig || typeof sig.watch !== 'function') {
    this.error = 'no signals';
    return Promise.resolve();
  }

  const watchDart = sig.watch(GUIDANCE, '1', {
    conclusiveDart: function (v) {
      const c = findCoords(v, 0);
      if (c) self._set(c.lat, c.lon, 'dart');
    },
    guidanceState: function () { /* keep subscription alive */ },
  }, this.log).catch(function (e) {
    self.log.warn('nearby pos guidance: ' + (e && e.message || e));
  });

  const poll = function () {
    if (!self._proxy) return;
    Promise.resolve()
      .then(function () {
        return sig.call(self._proxy, 'queryContent', eventQuery(), 4000);
      })
      .then(function (reply) {
        const c = findCoords(reply, 0);
        if (c) self._set(c.lat, c.lon, 'events');
      })
      .catch(function (e) {
        /* silent: many cars refuse without an active route */
      });
  };

  return Promise.resolve()
    .then(function () { return watchDart; })
    .then(function () {
      return sig.proxy(EVENT_LIST, 'Main_Instance').then(function (p) {
        self._proxy = p;
        poll();
        self._timer = setInterval(poll, 15000);
      });
    })
    .catch(function (e) {
      self.error = String(e && e.message || e);
      self.log.warn('nearby pos events: ' + self.error);
    })
    .then(function () {
      if (!self.fix()) self.error = self.error || 'no fix yet';
    });
};

Position.prototype.stop = function () {
  clearInterval(this._timer);
  this._timer = null;
};

module.exports = { Position: Position, findCoords: findCoords, DEMO: DEMO };
