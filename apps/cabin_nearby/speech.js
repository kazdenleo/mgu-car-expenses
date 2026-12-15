'use strict';
/**
 * Experimental TTS for Nearby: online speech audio + local player.
 * No BMW Store TTS API — may fail if the head unit has no network or no audio out.
 *
 * Provider: Google Translate TTS (unofficial, Russian). Chunks ~180 chars.
 * Players tried: mpg123, ffplay, play (sox), cvlc.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');

const UA = 'Mozilla/5.0 (compatible; MGU-CabinNearby/0.1; +experimental-tts)';
const MAX_CHARS = 180;
const PLAYERS = [
  { bin: 'mpg123', args: ['-q'] },
  { bin: 'ffplay', args: ['-nodisp', '-autoexit', '-loglevel', 'quiet'] },
  { bin: 'play', args: ['-q'] },
  { bin: 'cvlc', args: ['--play-and-exit', '--intf', 'dummy'] },
];

function getBuf(hostname, urlPath, headers) {
  return new Promise(function (resolve, reject) {
    const req = https.request({
      hostname: hostname,
      path: urlPath,
      method: 'GET',
      headers: headers || {},
      timeout: 10000,
    }, function (res) {
      const chunks = [];
      let n = 0;
      res.on('data', function (c) {
        n += c.length;
        if (n > 2 * 1024 * 1024) { req.abort(); reject(new Error('audio too large')); return; }
        chunks.push(c);
      });
      res.on('end', function () {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('TTS HTTP ' + res.statusCode));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
    });
    req.on('error', reject);
    req.on('timeout', function () { req.abort(); reject(new Error('TTS timeout')); });
    req.end();
  });
}

function chunkText(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out = [];
  let rest = s;
  while (rest.length) {
    if (rest.length <= MAX_CHARS) { out.push(rest); break; }
    let cut = rest.lastIndexOf(' ', MAX_CHARS);
    if (cut < MAX_CHARS * 0.4) cut = MAX_CHARS;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return out.slice(0, 6); // hard cap ~1 min of speech
}

function ttsUrlPath(text, lang) {
  return '/translate_tts?ie=UTF-8&client=tw-ob&tl='
    + encodeURIComponent(lang || 'ru')
    + '&q=' + encodeURIComponent(text);
}

function fetchChunk(text, lang) {
  return getBuf('translate.google.com', ttsUrlPath(text, lang), {
    'User-Agent': UA,
    'Accept': '*/*',
    'Referer': 'https://translate.google.com/',
  });
}

function which(bin) {
  return new Promise(function (resolve) {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const p = spawn(cmd, [bin], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', function (c) { out += c; });
    p.on('error', function () { resolve(null); });
    p.on('close', function (code) {
      resolve(code === 0 && out.trim() ? out.trim().split(/\r?\n/)[0] : null);
    });
  });
}

function playFile(file, player) {
  return new Promise(function (resolve, reject) {
    const args = player.args.concat([file]);
    const p = spawn(player.bin, args, { stdio: 'ignore' });
    p.on('error', reject);
    p.on('close', function (code) {
      if (code === 0) resolve();
      else reject(new Error(player.bin + ' exit ' + code));
    });
  });
}

function Speech(o) {
  this.log = o.log || { info: function () {}, warn: function () {} };
  this.dataDir = o.dataDir || null;
  this.lang = o.lang || 'ru';
  this._busy = false;
  this._proc = null;
  this.lastError = null;
  this.lastPlayer = null;
  this.status = 'idle';
}

Speech.prototype.stop = function () {
  // best-effort: no handle to previous spawn after close; status only
  this.status = 'idle';
};

Speech.prototype.cardText = function (card) {
  if (!card) return '';
  if (card.kind === 'quiz') {
    let t = (card.text || '') + '.';
    if (Array.isArray(card.answers)) {
      for (let i = 0; i < card.answers.length; i++) {
        t += ' Вариант ' + (i + 1) + ': ' + card.answers[i] + '.';
      }
    }
    return t;
  }
  const title = card.title ? (card.title + '. ') : '';
  return title + (card.text || '');
};

/**
 * Speak text. Resolves { ok, error?, player? }.
 * Downloads to dataDir/tts_chunk_N.mp3 then plays sequentially.
 */
Speech.prototype.speak = function (text) {
  const self = this;
  if (this._busy) return Promise.resolve({ ok: false, error: 'busy' });
  const parts = chunkText(text);
  if (!parts.length) return Promise.resolve({ ok: false, error: 'empty' });

  const dir = this.dataDir || require('os').tmpdir();
  this._busy = true;
  this.status = 'fetch';
  this.lastError = null;

  let player = null;
  const pickPlayer = function () {
    let chain = Promise.resolve(null);
    PLAYERS.forEach(function (pl) {
      chain = chain.then(function (found) {
        if (found) return found;
        return which(pl.bin).then(function (p) {
          return p ? pl : null;
        });
      });
    });
    return chain;
  };

  return pickPlayer().then(function (pl) {
    player = pl;
    self.lastPlayer = pl ? pl.bin : null;
    // still download even without player — so we know network TTS works
    let i = 0;
    const files = [];
    const next = function () {
      if (i >= parts.length) return Promise.resolve(files);
      const file = path.join(dir, 'tts_' + i + '.mp3');
      return fetchChunk(parts[i], self.lang).then(function (buf) {
        if (!buf || buf.length < 200) throw new Error('empty audio');
        fs.writeFileSync(file, buf);
        files.push(file);
        i++;
        return next();
      });
    };
    return next();
  }).then(function (files) {
    if (!player) {
      self.status = 'no_player';
      self.lastError = 'TTS скачан, плеер не найден (mpg123/ffplay)';
      self._busy = false;
      // cleanup
      files.forEach(function (f) { try { fs.unlinkSync(f); } catch (e) { /* ok */ } });
      return { ok: false, error: self.lastError, downloaded: true };
    }
    self.status = 'play';
    let j = 0;
    const playNext = function () {
      if (j >= files.length) return Promise.resolve();
      return playFile(files[j], player).then(function () {
        j++;
        return playNext();
      });
    };
    return playNext().then(function () {
      files.forEach(function (f) { try { fs.unlinkSync(f); } catch (e) { /* ok */ } });
      self.status = 'idle';
      self._busy = false;
      return { ok: true, player: player.bin };
    }, function (e) {
      files.forEach(function (f) { try { fs.unlinkSync(f); } catch (e2) { /* ok */ } });
      self.status = 'idle';
      self._busy = false;
      self.lastError = String(e && e.message || e);
      return { ok: false, error: self.lastError, player: player.bin };
    });
  }).catch(function (e) {
    self.status = 'idle';
    self._busy = false;
    self.lastError = String(e && e.message || e);
    self.log.warn('speech: ' + self.lastError);
    return { ok: false, error: self.lastError };
  });
};

Speech.prototype.speakCard = function (card) {
  return this.speak(this.cardText(card));
};

module.exports = { Speech: Speech, chunkText: chunkText };
