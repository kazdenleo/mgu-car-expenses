'use strict';
/**
 * LIN / BDC ambient effects (turn glow, open-door red, hazard red).
 * Vendor modules from Ambient Config (idrive7-apps, MIT) — no strobe / exterior lamps.
 */
const { Diag } = require('./kit/diag');
const Car = require('./kit/car');
const { watchPower } = require('./kit/condition');
const { Lights } = require('./vendor/lights');
const { Control } = require('./vendor/control');
const S = require('./vendor/scenes');

const FIND_LATER_MS = 5000;
const FAULT_RECHECK_MS = 30000;
const IDLE_MS = 15 * 60000;
const READ_FAILS = 3;

const TURN = {
  DAUERBLINKEN_LINKS: 'left', TIPPBLINKEN_LINKS: 'left',
  DAUERBLINKEN_RECHTS: 'right', TIPPBLINKEN_RECHTS: 'right',
  WARNBLINKEN_MANUELL: 'both', CRASH_BLINKEN: 'both', AUFFAHRWARNBLINKEN: 'both',
  WARNBLINKEN_NACH_GEFAHRENBREMSUNG: 'both',
  FAS_WARNBLINKEN_AUSPRAEGUNG_1: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_2: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_3: 'both',
  FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 'left',
  FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 'left',
  FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 'right',
  FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 'right',
};
const TURN_NO = {
  1: 'both', 6: 'both', 7: 'left', 8: 'right', 9: 'left', 10: 'right', 12: 'both', 13: 'both',
  16: 'both', 18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right', 24: 'both', 25: 'both',
};
const turnOf = (v) => {
  const x = v && typeof v === 'object' ? v.activeFunctionIndicateDirection : v;
  return (typeof x === 'number' ? TURN_NO[x] : TURN[x]) || null;
};

const DOOR_FIELDS = {
  statusDoorSwitchDRD: 'driver front',
  statusDoorSwitchPSD: 'passenger front',
  statusDoorSwitchDRDR: 'driver rear',
  statusDoorSwitchPSDR: 'passenger rear',
};
const doorsOf = (v) => Object.keys(DOOR_FIELDS)
  .filter((k) => v && (v[k] === 1 || /_OFFEN$/.test(String(v[k]))))
  .map((k) => DOOR_FIELDS[k]);

const DAY_NIGHT = { KEINE_AENDERUNG: 0, TAG: 1, NACHT: 2, SIGNAL_UNGUELTIG: 3 };

const FX_KEYS = ['turnGlow', 'doorRed', 'hazardRed', 'drive', 'blinkBoth', 'footwellDoor', 'footwellCar'];

/**
 * Boot LIN lights + Control overlays. Colour base stays OEM (ComfortFunctionIuK);
 * this layer only adds turn / door / hazard overlays when settings allow.
 */
async function startFx(bg) {
  const { settings, signals, log } = bg;
  const empty = {
    lights: null, control: null, diag: null,
    ready: false, count: 0, blind: false, error: null,
    hold: function () {},
  };

  let diag;
  try {
    diag = await new Diag(signals, log).init();
  } catch (e) {
    log.warn('fx: diag init: ' + (e && e.message || e));
    empty.error = String(e && e.message || e);
    return empty;
  }
  diag.quiet = true;
  diag.busyLog = false;

  try { S.setDecor(settings.get('decorWith')); } catch (e) { /* ok */ }

  const lights = new Lights({
    diag: diag,
    log: log,
    known: settings.get('lightsKnown'),
    writeFirst: (Number(settings.get('lightsReadFails')) || 0) >= READ_FAILS,
  });
  // Keep Control look off: base colour is the car / OEM slots; overlays only.
  if (settings.get('on') !== true) {
    try { settings.set('on', false); } catch (e) { /* ok */ }
  }
  const control = new Control({ settings: settings, lights: lights, ambient: null, log: log });
  control.start();

  lights.on('found', (l) => {
    try { settings.set('lightsKnown', l); } catch (e) { /* ok */ }
  });

  const again = () => setTimeout(() => { if (control._away) again(); else find(); }, 120000);
  const counted = (l) => {
    const n = Number(settings.get('lightsReadFails')) || 0;
    if (l.length && !lights.blind) {
      if (n) try { settings.set('lightsReadFails', 0); } catch (e) { /* ok */ }
    } else if (!l.length && lights.readFail && !control._away) {
      try { settings.set('lightsReadFails', n + 1); } catch (e) { /* ok */ }
      if (n + 1 >= READ_FAILS && !lights.writeFirst) {
        lights.writeFirst = true;
        log.info('fx: lights reads failed ' + (n + 1) + ' times: write-first');
      }
    }
    return l;
  };
  const find = () => lights.find().then(counted).then((l) => {
    if (!l.length) again();
  }, (e) => { log.warn('fx lights: ' + e); again(); });
  setTimeout(find, lights.lights.length ? FIND_LATER_MS : 0);

  let faultCheck = null;
  lights.on('change', () => {
    if (faultCheck || lights.state !== 'ours' || !lights.lights.some((l) => l.fault)) return;
    faultCheck = setTimeout(() => {
      log.info('fx: re-read lights that reported fault');
      find();
    }, FAULT_RECHECK_MS);
  });

  signals.watch('de.bmw.infotainment.vehicle.Vehicle', '1', {
    statusDayNightChangeOver: (v) => {
      const x = v && typeof v === 'object' ? v.dayNightChangeOver : v;
      const c = typeof x === 'string' ? DAY_NIGHT[x] : x;
      if (c === 1 || c === 2) control.night(c === 2);
    },
  }, log).catch((e) => log.warn('fx day/night: ' + (e && e.message || e)));

  let stateSeen = false, activeT = Date.now(), carState, headUnitOff = false;
  const awayNow = () => control.away((carState !== undefined && carState <= 3) || (headUnitOff && !(carState >= 7)));
  watchPower(signals, log, (on) => {
    headUnitOff = !on;
    log.info('fx: head unit ' + (on ? 'on' : 'off'));
    awayNow();
  });
  const active = () => { activeT = Date.now(); if (!stateSeen && control._away) control.away(false); };

  const conditionFrom = (v) => {
    const n = Car.conditionOf(v && v.statusConditionVehicle);
    if (n !== undefined) return n;
    const p = v && v.controlBasePartialNetworks;
    if (p === 0 || p === 'KEINE_KOMMUNIKATION') return 1;
    return Car.conditionOf(typeof p === 'string' ? p.replace(/^KOM_/, '') : p);
  };
  const sources = new Set();
  const onCondition = (field) => (v) => {
    const n = conditionFrom(v);
    if (n === undefined) return;
    if (!sources.has(field)) {
      sources.add(field);
      log.info('fx: vehicle state from ' + field + ' (' + n + ')');
    }
    stateSeen = true;
    carState = n;
    awayNow();
  };
  signals.watch('de.bmw.infrastructure.VehicleCondition', '1', {
    VehicleCondition: onCondition('VehicleCondition'),
    vehicleConditionNoCrc: onCondition('vehicleConditionNoCrc'),
  }, log).catch((e) => log.warn('fx vehicle state: ' + (e && e.message || e)));

  signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
    statusCarSpeed2: (v) => {
      const k = v && v.speedVehicleCentreOfGravity;
      if (typeof k === 'number' && k !== 65535 && k * 0.015625 > 1 && k * 0.015625 < 400) active();
    },
  }, log).catch((e) => log.warn('fx speed: ' + (e && e.message || e)));

  setInterval(() => {
    if (stateSeen || control._away || Date.now() - activeT <= IDLE_MS) return;
    log.info('fx: no vehicle state for ' + (IDLE_MS / 60000) + ' min: parked');
    control.away(true);
  }, 30000);

  signals.watch('de.bmw.body.Light', '1', {
    StatusFunctionsIndicators: (v) => control.turn(turnOf(v)),
  }, log).catch((e) => log.warn('fx turn: ' + (e && e.message || e)));

  signals.watch('de.bmw.body.DoorsWindowsRoofMirrors', '1', {
    CentralLockingSystemAndPanelStatus: (v) => control.doors(doorsOf(v)),
  }, log).catch((e) => log.warn('fx doors: ' + (e && e.message || e)));

  settings.onChange((key) => {
    if (key === 'nightDim' || key === 'dayOff') control.night(null);
    if (key === 'decorWith') {
      try { S.setDecor(settings.get('decorWith')); } catch (e) { /* ok */ }
      lights.redraw();
    }
    if (FX_KEYS.indexOf(key) >= 0) control.signals();
    if (key === 'doorCar') control.carDoorSetting();
  });

  const hold = (on) => {
    if (on) {
      control.away(true);
      return lights.hold('panic', true).catch((e) => log.warn('fx hold: ' + e));
    }
    lights.hold('panic', false);
    awayNow();
    control.signals();
    return Promise.resolve();
  };

  log.info('fx: LIN overlays ready (turn / door / hazard; no strobe)');
  return {
    lights: lights,
    control: control,
    diag: diag,
    ready: true,
    get count() { return (lights.lights && lights.lights.length) || 0; },
    get blind() { return !!lights.blind; },
    get away() { return !!control._away; },
    get turn() { return control._turn || null; },
    get doors() { return (control._doors || []).slice(); },
    error: null,
    hold: hold,
    find: find,
  };
}

module.exports = { startFx, turnOf, doorsOf, FX_KEYS };
