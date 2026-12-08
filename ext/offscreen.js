// offscreen document: dedicated Stockfish Worker, answers analyze on the same channel
let sf = null;
let active = null;
let pvMap = {};
let engineErr = null;
let sfReady = false;
const queue = [];
const MOVETIME = 400;
const JOB_TIMEOUT = 8000;

function init() {
  try {
    sf = new Worker('stockfish.js');
    sf.onmessage = (e) => onLine(typeof e.data === 'string' ? e.data : String(e.data));
    sf.onerror = (e) => {
      engineErr = 'worker: ' + (e.message || 'load failed');
      flushError(engineErr);
    };
    sf.postMessage('uci');
    sf.postMessage('isready');
    console.log('[cc] engine worker started');
  } catch (e) {
    engineErr = 'init: ' + String(e);
    console.error('[cc] engine init', e);
    flushError(engineErr);
  }
}

function flushError(err) {
  while (queue.length) queue.shift().resolve({ error: err });
  if (active) { clearTimeout(active.timer); active.resolve({ error: err }); active = null; }
}

function analyze(fen, multipv, movetime) {
  if (engineErr) return Promise.resolve({ error: engineErr });
  return new Promise((resolve) => {
    queue.push({ fen, multipv, movetime: movetime || MOVETIME, resolve });
    pump();
  });
}

function pump() {
  if (active || !queue.length || !sf) return;
  active = queue.shift();
  pvMap = {};
  active.timer = setTimeout(() => {
    // engine stuck: reset worker so next search starts clean
    try { sf.terminate(); } catch (e) {}
    const err = { error: 'engine-no-bestmove' };
    active.resolve(err);
    active = null;
    sfReady = false;
    init();
    while (queue.length) queue.shift().resolve({ error: 'engine-reset' });
  }, JOB_TIMEOUT);
  sf.postMessage('setoption name MultiPV value ' + active.multipv);
  sf.postMessage('position fen ' + active.fen);
  sf.postMessage('go movetime ' + active.movetime);
}

function onLine(line) {
  if (!line) return;
  if (line.startsWith('uciok')) { sfReady = true; return; }
  if (line.startsWith('info') && line.indexOf(' multipv ') >= 0) {
    const mi = line.match(/multipv (\d+)/);
    if (!mi) return;
    const idx = +mi[1];
    const cp = line.match(/score cp (-?\d+)/);
    const mate = line.match(/score mate (-?\d+)/);
    const pv = line.match(/ pv (\S+)/);
    if (pv) pvMap[idx] = { uci: pv[1], cp: cp ? +cp[1] : null, mate: mate ? +mate[1] : null };
  } else if (line.startsWith('bestmove')) {
    const best = line.split(' ')[1];
    const moves = Object.keys(pvMap).sort((a, b) => a - b).map((k) => pvMap[k]);
    if (!moves.length && best) moves.push({ uci: best, cp: null, mate: null });
    if (active) {
      clearTimeout(active.timer);
      active.resolve({ moves, best });
      active = null;
      pump();
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.ping) { sendResponse({ pong: true, uciok: sfReady }); return; }
  analyze(msg.fen, msg.multipv, msg.movetime)
    .then((res) => sendResponse(res))
    .catch((e) => sendResponse({ error: String(e) }));
  return true; // keep channel open until sendResponse
});

init();
