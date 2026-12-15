'use strict';
/**
 * Nearby — GPS facts & quiz for passengers (iDrive 7/8).
 * Local: thin region seeds. Online: Wikipedia geosearch.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Parked = require('./kit/parked');
const { Position } = require('./position');
const { Feed } = require('./feed');
const { Speech } = require('./speech');

const PAGES = ['now', 'card', 'settings'];
const PAGE_TITLE = { now: 'Сейчас', card: 'Карточка', settings: 'Настройки' };
const SET_ROWS = [
  { key: 'mode', title: 'Режим' },
  { key: 'radiusKm', title: 'Радиус, км' },
  { key: 'online', title: 'Интернет' },
  { key: 'speech', title: 'Озвучка (эксперимент)' },
  { key: 'parkedOnly', title: 'Только стоянка' },
  { key: 'demo', title: 'Demo GPS' },
];

function setPref(settings, log, key, value) {
  try { settings.set(key, value, 'user'); } catch (e) {
    try { settings.set(key, value); } catch (e2) {
      log.warn('settings.set: ' + (e2 && e2.message || e2));
    }
  }
}

function fmtDist(km) {
  if (km == null || !isFinite(km)) return '';
  if (km < 1) return Math.round(km * 1000) + ' м';
  return (Math.round(km * 10) / 10) + ' км';
}

function wrapLines(text, maxLen, maxLines) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const lines = [];
  let rest = s;
  while (rest && lines.length < maxLines) {
    if (rest.length <= maxLen) { lines.push(rest); break; }
    let cut = rest.lastIndexOf(' ', maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest && lines.length === maxLines) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = last.slice(0, Math.max(0, maxLen - 1)) + '…';
  }
  return lines;
}

mgu.run({
  async background(bg) {
    const pos = new Position({ signals: bg.signals, settings: bg.settings, log: bg.log });
    await pos.start();
    const feed = new Feed({ settings: bg.settings, log: bg.log, dataDir: bg.dataDir });
    let lastRefresh = 0;
    const maybe = function () {
      const p = pos.fix();
      if (!p) return;
      const now = Date.now();
      if (now - lastRefresh < 20000) return;
      lastRefresh = now;
      feed.refresh(p).catch(function (e) { bg.log.warn('feed: ' + e); });
    };
    pos.on('fix', maybe);
    maybe();
    setInterval(maybe, 45000);
    const speech = new Speech({ log: bg.log, dataDir: bg.dataDir, lang: 'ru' });
    bg.log.info('cabin_nearby background');
    return { pos: pos, feed: feed, speech: speech };
  },

  async start(ctx) {
    const { ui, settings, log, signals: sig } = ctx;
    const guard = function (name, fn) {
      return function () {
        try { return fn.apply(this, arguments); } catch (e) {
          log.error('error in ' + name + ': ' + (e && e.stack || e));
        }
      };
    };

    let shared = ctx.background;
    if (!shared) {
      const pos = new Position({ signals: sig, settings: settings, log: log });
      await pos.start();
      const feed = new Feed({ settings: settings, log: log, dataDir: ctx.dataDir || null });
      const speech = new Speech({ log: log, dataDir: ctx.dataDir || null, lang: 'ru' });
      shared = { pos: pos, feed: feed, speech: speech };
      feed.refresh(pos.fix()).catch(function () {});
    }
    const pos = shared.pos;
    const feed = shared.feed;
    const speech = shared.speech || new Speech({ log: log, dataDir: ctx.dataDir || null, lang: 'ru' });
    const parked = Parked.watch(ctx, log);

    let page = 'now';
    let cardIdx = 0;
    let setIdx = 0;
    let flash = '';
    let flashAt = 0;
    let answered = null;
    let score = { ok: 0, bad: 0 };
    let lastSpokenIdx = -1;

    function say(msg) { flash = msg; flashAt = Date.now(); }

    function cards() { return feed.cards || []; }

    function curCard() {
      const list = cards();
      if (!list.length) return null;
      if (cardIdx < 0 || cardIdx >= list.length) cardIdx = 0;
      return list[cardIdx];
    }

    function blocked() {
      return settings.get('parkedOnly') === true && parked.moving();
    }

    function speechMode() {
      const v = settings.get('speech');
      if (v === 'tap' || v === 'auto') return v;
      return 'off';
    }

    function speakCurrent(why) {
      const mode = speechMode();
      if (mode === 'off') { say('Озвучка выкл'); return; }
      const c = curCard();
      if (!c) { say('Нет карточки'); return; }
      say(why || 'Озвучка…');
      speech.speakCard(c).then(function (r) {
        if (r && r.ok) say('Говорит (' + (r.player || '?') + ')');
        else say((r && r.error) || 'Озвучка не удалась');
      });
    }

    function maybeAutoSpeak() {
      if (speechMode() !== 'auto') return;
      if (page !== 'card') return;
      if (blocked()) return;
      if (cardIdx === lastSpokenIdx) return;
      lastSpokenIdx = cardIdx;
      speakCurrent('Автоозвучка…');
    }

    function nextCard() {
      const list = cards();
      if (!list.length) return;
      cardIdx = (cardIdx + 1) % list.length;
      answered = null;
      page = 'card';
      maybeAutoSpeak();
    }

    function cyclePage() {
      const i = PAGES.indexOf(page);
      page = PAGES[(i < 0 ? 0 : i + 1) % PAGES.length];
    }

    function doSelect() {
      if (page === 'settings') {
        setIdx = (setIdx + 1) % SET_ROWS.length;
        return;
      }
      if (page === 'card') {
        const c = curCard();
        if (c && c.kind === 'quiz' && answered == null) {
          // cycle highlight answer via Adj; Select moves selection
          if (c._pick == null) c._pick = 0;
          else c._pick = (c._pick + 1) % (c.answers || []).length;
          return;
        }
        nextCard();
        return;
      }
      page = 'card';
    }

    function doAdj() {
      if (page === 'settings') {
        const row = SET_ROWS[setIdx];
        if (row.key === 'mode') {
          const order = ['mix', 'facts', 'quiz'];
          const i = Math.max(0, order.indexOf(settings.get('mode')));
          setPref(settings, log, 'mode', order[(i + 1) % order.length]);
        } else if (row.key === 'radiusKm') {
          const steps = [3, 5, 8, 12, 20];
          const i = Math.max(0, steps.indexOf(Number(settings.get('radiusKm'))));
          setPref(settings, log, 'radiusKm', steps[(i + 1) % steps.length]);
        } else if (row.key === 'online') {
          setPref(settings, log, 'online', settings.get('online') === 'off' ? 'on' : 'off');
        } else if (row.key === 'speech') {
          const order = ['off', 'tap', 'auto'];
          const i = Math.max(0, order.indexOf(speechMode()));
          setPref(settings, log, 'speech', order[(i + 1) % order.length]);
        } else if (row.key === 'parkedOnly') {
          setPref(settings, log, 'parkedOnly', settings.get('parkedOnly') !== true);
        } else if (row.key === 'demo') {
          const order = ['auto', 'on', 'spb', 'off'];
          const i = Math.max(0, order.indexOf(settings.get('demo')));
          setPref(settings, log, 'demo', order[(i + 1) % order.length]);
        }
        feed.refresh(pos.fix()).catch(function () {});
        say('Обновлено');
        return;
      }
      if (page === 'card') {
        const c = curCard();
        if (c && c.kind === 'quiz' && answered == null) {
          if (c._pick == null) c._pick = 0;
          answered = c._pick;
          if (answered === c.ok) score.ok++; else score.bad++;
          say(answered === c.ok ? 'Верно' : 'Неверно');
          return;
        }
        if (speechMode() !== 'off') {
          speakCurrent('Озвучка…');
          return;
        }
      }
      nextCard();
    }

    function doGo() {
      if (blocked()) { say('На ходу выкл (настройка)'); return; }
      if (page === 'settings') {
        doAdj();
        return;
      }
      if (page === 'card' && speechMode() !== 'off' && curCard()) {
        speakCurrent('Озвучка…');
        return;
      }
      const p = pos.fix();
      feed.refresh(p).then(function () {
        say(feed.status === 'online' ? 'Сеть: обновлено' : (feed.status === 'local' ? 'Локально' : feed.status));
        page = 'card';
        cardIdx = 0;
        answered = null;
        lastSpokenIdx = -1;
        maybeAutoSpeak();
      }).catch(function (e) { say(String(e && e.message || e)); });
    }

    ui.onClick('BTN_PAGE', guard('page', cyclePage));
    ui.onClick('BTN_SELECT', guard('select', doSelect));
    ui.onClick('BTN_ADJ', guard('adj', doAdj));
    ui.onClick('BTN_GO', guard('go', doGo));
    ctx.onTab(guard('tab', function (i) {
      if (i >= 0 && i < PAGES.length) page = PAGES[i];
    }));

    function header(cv, t, title) {
      const tabs = PAGES.map(function (p) { return PAGE_TITLE[p]; });
      const idx = Math.max(0, PAGES.indexOf(page));
      G.frame(cv, t, tabs, idx, flash && Date.now() - flashAt < 2500 ? [{ text: flash }] : []);
      cv.text(title, 40, 100, 28, t.dim || t.text, { font: 'label' });
    }

    function drawNow(cv, t) {
      header(cv, t, 'Позиция и лента');
      const p = pos.fix();
      if (!p) {
        cv.text('Нет GPS-фикса', 800, 220, 40, t.warn || t.text, { align: 'center', font: 'bold' });
        cv.text('Включите Demo GPS в настройках или дождитесь навигации', 800, 290, 24, t.dim || t.text, { align: 'center', font: 'label' });
      } else {
        cv.text(p.label || ('GPS · ' + (p.source || '')), 800, 180, 36, t.text, { align: 'center', font: 'bold' });
        // privacy: show rounded coords only
        cv.text(p.lat.toFixed(2) + '°, ' + p.lon.toFixed(2) + '°', 800, 240, 28, t.dim || t.text, { align: 'center', font: 'num' });
        cv.text('Карточек: ' + cards().length + '   ·   ' + (feed.status || '—')
          + (feed.error ? ('   ·   ' + feed.error) : ''), 800, 310, 24, t.text, { align: 'center', font: 'label' });
        cv.text('Счёт викторины: ' + score.ok + ' верно / ' + score.bad + ' мимо', 800, 370, 24, t.dim || t.text, { align: 'center', font: 'label' });
      }
      if (blocked()) {
        cv.text('Режим «только стоянка»: ответы на ходу выкл', 800, 440, 22, t.warn || t.dim, { align: 'center', font: 'label' });
      } else {
        cv.text('Дальше — обновить · Карточка — листать ленту', 800, 440, 22, t.dim || t.text, { align: 'center', font: 'label' });
      }
    }

    function drawCard(cv, t) {
      header(cv, t, 'Интересное рядом');
      if (blocked()) {
        cv.text('На ходу выключено настройкой', 800, 260, 36, t.warn || t.text, { align: 'center', font: 'bold' });
        return;
      }
      const c = curCard();
      if (!c) {
        cv.text('Пока пусто', 800, 240, 40, t.text, { align: 'center', font: 'bold' });
        cv.text('Дальше — запросить рядом (сеть или локальные якоря)', 800, 310, 24, t.dim || t.text, { align: 'center', font: 'label' });
        return;
      }
      const badge = (c.kind === 'quiz' ? 'Вопрос' : 'Факт')
        + (c.source === 'wiki' ? ' · Вики' : (c.source === 'local' ? ' · локально' : ''))
        + (c.distKm != null ? (' · ' + fmtDist(c.distKm)) : '');
      cv.text(badge, 800, 145, 22, t.dim || t.text, { align: 'center', font: 'label' });
      cv.text(c.title || '', 800, 190, 36, t.text, { align: 'center', font: 'bold' });

      if (c.kind === 'quiz') {
        cv.text(c.text || '', 800, 245, 26, t.text, { align: 'center', font: 'label' });
        const pick = c._pick == null ? 0 : c._pick;
        for (let i = 0; i < (c.answers || []).length; i++) {
          const y = 300 + i * 42;
          const on = i === pick;
          if (on) cv.fillRect(200, y - 28, 1200, 40, 'rgba(255,255,255,0.08)');
          let col = t.text;
          if (answered != null) {
            if (i === c.ok) col = t.ok || t.text;
            else if (i === answered) col = t.danger || t.warn || t.text;
          }
          cv.text((i + 1) + '.  ' + c.answers[i], 240, y, 26, col, { font: on ? 'bold' : 'label' });
        }
        if (answered != null && c.why) {
          cv.text(c.why, 800, 490, 20, t.dim || t.text, { align: 'center', font: 'label' });
        } else {
          cv.text('Выбор — вариант · Изменить — ответить'
            + (speechMode() !== 'off' ? ' · Дальше — озвучить' : ''), 800, 500, 20, t.dim || t.text, { align: 'center', font: 'label' });
        }
      } else {
        const lines = wrapLines(c.text, 70, 6);
        for (let i = 0; i < lines.length; i++) {
          cv.text(lines[i], 800, 250 + i * 36, 26, t.text, { align: 'center', font: 'label' });
        }
        const hint = speechMode() === 'off'
          ? ((cardIdx + 1) + ' / ' + cards().length + '  ·  Выбор — следующая')
          : ((cardIdx + 1) + ' / ' + cards().length + '  ·  Изменить/Дальше — озвучить · Выбор — следующая');
        cv.text(hint, 800, 500, 20, t.dim || t.text, { align: 'center', font: 'label' });
      }
    }

    function drawSettings(cv, t) {
      header(cv, t, 'Настройки');
      for (let i = 0; i < SET_ROWS.length; i++) {
        const y = 160 + i * 48;
        const row = SET_ROWS[i];
        if (i === setIdx) cv.fillRect(80, y - 26, 1440, 44, 'rgba(255,255,255,0.08)');
        let val = settings.get(row.key);
        if (row.key === 'parkedOnly') val = val === true ? 'да' : 'нет';
        if (row.key === 'speech') {
          val = speechMode() === 'auto' ? 'авто' : (speechMode() === 'tap' ? 'по кнопке' : 'выкл');
        }
        cv.text(row.title, 120, y, 26, t.text, { font: 'label' });
        cv.text(String(val), 1480, y, 26, t.ok || t.dim, { align: 'right', font: 'bold' });
      }
      cv.text('Озвучка экспериментальная: нужен интернет и плеер на голове', 800, 470, 20, t.warn || t.dim, { align: 'center', font: 'label' });
      cv.text('Выбор — строка · Изменить / Дальше — сменить', 800, 505, 20, t.dim || t.text, { align: 'center', font: 'label' });
    }

    ctx.loop('MAIN', 6, guard('draw', async function () {
      const t = ctx.theme();
      const cv = ctx.canvas(1600, 520).clear(t.bg);
      if (page === 'now') drawNow(cv, t);
      else if (page === 'card') drawCard(cv, t);
      else drawSettings(cv, t);
      await ui.image('MAIN_GFX', cv);
    }));

    log.info('cabin_nearby started v0.1.1');
  },
});
