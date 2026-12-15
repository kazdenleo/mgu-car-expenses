'use strict';
/**
 * Thin offline anchors: a few regions + short facts.
 * Rich nearby content comes from the network when available.
 */
const REGIONS = [
  {
    id: 'msk',
    title: 'Москва',
    lat: 55.7558,
    lon: 37.6173,
    rKm: 40,
    facts: [
      { title: 'Кремль', text: 'Московский Кремль — крепость на Боровицком холме; стены и башни в основном XV века.' },
      { title: 'Метро', text: 'Первая линия московского метро открылась в 1935 году: «Сокольники» — «Парк культуры».' },
      { title: 'Садовое', text: 'Садовое кольцо получило имя от садов, которые когда-то окружали центр внутри Камер-Коллежского вала.' },
    ],
    quiz: [
      {
        q: 'В каком году открылось московское метро?',
        answers: ['1935', '1945', '1917', '1955'],
        ok: 0,
        why: 'Первый участок — 15 мая 1935.',
      },
    ],
  },
  {
    id: 'spb',
    title: 'Санкт-Петербург',
    lat: 59.9311,
    lon: 30.3609,
    rKm: 35,
    facts: [
      { title: 'Нева', text: 'Город стоит в дельте Невы; мосты разводят по ночам в навигацию.' },
      { title: 'Эрмитаж', text: 'Эрмитаж начинался как частное собрание Екатерины II и вырос в один из крупнейших музеев мира.' },
      { title: 'Белые ночи', text: 'Белые ночи — период, когда солнце почти не заходит: обычно с конца мая до середины июля.' },
    ],
    quiz: [
      {
        q: 'Как называется главная река Санкт-Петербурга?',
        answers: ['Нева', 'Волга', 'Москва-река', 'Ока'],
        ok: 0,
        why: 'Город в дельте Невы.',
      },
    ],
  },
  {
    id: 'kzn',
    title: 'Казань',
    lat: 55.7961,
    lon: 49.1064,
    rKm: 25,
    facts: [
      { title: 'Кремль', text: 'Казанский кремль — объект ЮНЕСКО; на территории — мечеть Кул-Шариф и Благовещенский собор.' },
    ],
    quiz: [],
  },
  {
    id: 'ekb',
    title: 'Екатеринбург',
    lat: 56.8389,
    lon: 60.6057,
    rKm: 25,
    facts: [
      { title: 'Урал', text: 'Екатеринбург — крупный город на границе Европы и Азии.' },
    ],
    quiz: [],
  },
  {
    id: 'nsk',
    title: 'Новосибирск',
    lat: 55.0084,
    lon: 82.9357,
    rKm: 25,
    facts: [
      { title: 'Мост', text: 'Город вырос вокруг железнодорожного моста через Обь на Транссибе.' },
    ],
    quiz: [],
  },
];

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const toR = (d) => d * Math.PI / 180;
  const dLat = toR(bLat - aLat);
  const dLon = toR(bLon - aLon);
  const x = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(toR(aLat)) * Math.cos(toR(bLat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

function nearestRegion(lat, lon) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < REGIONS.length; i++) {
    const r = REGIONS[i];
    const d = haversineKm(lat, lon, r.lat, r.lon);
    if (d < bestD) { bestD = d; best = r; }
  }
  if (!best) return null;
  if (bestD > (best.rKm || 40) * 1.5) return { region: best, distKm: bestD, far: true };
  return { region: best, distKm: bestD, far: false };
}

function localCards(lat, lon, mode) {
  const hit = nearestRegion(lat, lon);
  if (!hit || !hit.region) return [];
  const r = hit.region;
  const out = [];
  const wantFacts = mode !== 'quiz';
  const wantQuiz = mode !== 'facts';
  if (wantFacts) {
    for (let i = 0; i < (r.facts || []).length; i++) {
      const f = r.facts[i];
      out.push({
        kind: 'fact',
        source: 'local',
        region: r.title,
        title: f.title,
        text: f.text,
        distKm: hit.distKm,
      });
    }
  }
  if (wantQuiz) {
    for (let i = 0; i < (r.quiz || []).length; i++) {
      const q = r.quiz[i];
      out.push({
        kind: 'quiz',
        source: 'local',
        region: r.title,
        title: r.title,
        text: q.q,
        answers: q.answers.slice(),
        ok: q.ok,
        why: q.why || '',
        distKm: hit.distKm,
      });
    }
  }
  return out;
}

module.exports = { REGIONS, haversineKm, nearestRegion, localCards };
