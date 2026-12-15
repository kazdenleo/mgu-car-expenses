'use strict';
/**
 * Online nearby places via Wikipedia geosearch + short extracts.
 * Node https; fails soft when the head unit has no network.
 */
const https = require('https');
const { haversineKm } = require('./seeds');

const UA = 'MGU-CabinNearby/0.1 (BMW Store app; local passenger guide)';
const HOST = 'ru.wikipedia.org';

function getJson(path) {
  return new Promise(function (resolve, reject) {
    const req = https.request({
      hostname: HOST,
      path: path,
      method: 'GET',
      headers: {
        'User-Agent': UA,
        'Accept': 'application/json',
      },
      timeout: 8000,
    }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { buf += c; if (buf.length > 800000) { req.abort(); reject(new Error('too large')); } });
      res.on('end', function () {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        try { resolve(JSON.parse(buf)); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', function () { req.abort(); reject(new Error('timeout')); });
    req.end();
  });
}

function enc(s) { return encodeURIComponent(String(s)); }

function geosearch(lat, lon, radiusM, limit) {
  const r = Math.max(1000, Math.min(20000, Number(radiusM) || 8000));
  const n = Math.max(3, Math.min(12, Number(limit) || 8));
  const path = '/w/api.php?action=query&list=geosearch&gscoord='
    + enc(lat + '|' + lon) + '&gsradius=' + r + '&gslimit=' + n + '&format=json';
  return getJson(path).then(function (j) {
    const list = (((j || {}).query) || {}).geosearch || [];
    return list.map(function (p) {
      return {
        pageid: p.pageid,
        title: p.title,
        lat: p.lat,
        lon: p.lon,
        distM: p.dist,
      };
    });
  });
}

function extracts(pageids) {
  const ids = (pageids || []).filter(Boolean).slice(0, 10);
  if (!ids.length) return Promise.resolve({});
  const path = '/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exchars=280&pageids='
    + enc(ids.join('|')) + '&format=json';
  return getJson(path).then(function (j) {
    const pages = (((j || {}).query) || {}).pages || {};
    const out = {};
    Object.keys(pages).forEach(function (k) {
      const p = pages[k];
      if (p && p.pageid && p.extract) out[p.pageid] = String(p.extract).replace(/\s+/g, ' ').trim();
    });
    return out;
  });
}

/** Fetch nearby Wikipedia places as fact cards. */
function nearbyFacts(lat, lon, radiusKm) {
  const radiusM = Math.round((Number(radiusKm) || 8) * 1000);
  return geosearch(lat, lon, radiusM, 8).then(function (places) {
    if (!places.length) return [];
    return extracts(places.map(function (p) { return p.pageid; })).then(function (ex) {
      return places.map(function (p) {
        const text = ex[p.pageid] || '';
        if (!text || text.length < 40) return null;
        const distKm = typeof p.distM === 'number'
          ? p.distM / 1000
          : haversineKm(lat, lon, p.lat, p.lon);
        return {
          kind: 'fact',
          source: 'wiki',
          region: '',
          title: p.title,
          text: text,
          distKm: distKm,
          lat: p.lat,
          lon: p.lon,
        };
      }).filter(Boolean);
    });
  });
}

module.exports = { nearbyFacts: nearbyFacts, geosearch: geosearch, extracts: extracts, findHost: function () { return HOST; } };
