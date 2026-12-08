// service worker: broker content <-> offscreen engine (stockfish in a Worker)
async function ensureDoc() {
  try {
    if (chrome.offscreen.hasDocument && (await chrome.offscreen.hasDocument())) return;
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'stockfish engine worker',
    });
  } catch (e) {
    // already exists
  }
}

let lastUciok = null;

function pingOnce(timeout) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve(false); } }, timeout);
    try {
      chrome.runtime.sendMessage({ target: 'offscreen', ping: true }, (resp) => {
        const err = chrome.runtime.lastError;
        if (done) return;
        done = true; clearTimeout(t);
        if (!err && resp) lastUciok = !!resp.uciok;
        resolve(!err && resp && resp.pong);
      });
    } catch (e) {
      if (!done) { done = true; clearTimeout(t); resolve(false); }
    }
  });
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    if (await pingOnce(400)) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

async function handle(msg) {
  await ensureDoc();
  if (!(await waitReady())) return { error: 'offscreen-no-reply' };
  return await new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ error: 'engine-timeout uciok=' + lastUciok });
    }, 10000);
    try {
      chrome.runtime.sendMessage(
        { target: 'offscreen', id: msg.id, fen: msg.fen, multipv: msg.multipv, movetime: msg.movetime },
        (resp) => {
          if (done) return;
          done = true; clearTimeout(t);
          const err = chrome.runtime.lastError;
          if (err) return resolve({ error: 'deliver: ' + err.message });
          resolve(resp || { error: 'no-result' });
        }
      );
    } catch (e) {
      if (!done) { done = true; clearTimeout(t); resolve({ error: String(e) }); }
    }
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'analyze') return;
  handle(msg).then(sendResponse).catch((e) => sendResponse({ error: String(e) }));
  return true;
});
