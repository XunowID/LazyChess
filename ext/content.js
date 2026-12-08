// content script: board capture -> FEN -> engine -> multi-arrow overlay + control panel
(() => {
  'use strict';

  const VERSION = 'v1.8';
  const TICK_MS = 200;
  const ENGINE_TIMEOUT = 16000;

  // ---------- settings ----------
  const DEFAULT = {
    enabled: true, count: 3, movetime: 400, size: 1.0, opacity: 0.9,
    numbers: true, visible: true, collapsed: false, x: 12, y: 12,
  };
  let cfg = { ...DEFAULT };

  function saveCfg() {
    try { chrome.storage.local.set({ cfg }); } catch (e) {}
  }
  function loadCfg(cb) {
    try {
      chrome.storage.local.get('cfg', (o) => {
        if (o && o.cfg) cfg = { ...DEFAULT, ...o.cfg };
        cb && cb();
      });
    } catch (e) { cb && cb(); }
  }

  // ---------- FEN core ----------
  const ingrid = (g) => g.flat().join('|');

  function fenFromGrid(grid, turn, cast, ep) {
    const rows = [];
    for (let rk = 7; rk >= 0; rk--) {
      let row = '', e = 0;
      for (let f = 0; f < 8; f++) {
        const p = grid[rk][f];
        if (!p) { e++; continue; }
        if (e) { row += e; e = 0; }
        row += p[0] === 'w' ? p[1].toUpperCase() : p[1];
      }
      if (e) row += e;
      rows.push(row);
    }
    return `${rows.join('/')} ${turn} ${cast || '-'} ${ep || '-'} 0 1`;
  }

  const S = { grid: null, turn: 'w', cast: 'KQkq', ep: '-' };

  function applyDiff(prev, next) {
    const changes = [];
    for (let rk = 0; rk < 8; rk++)
      for (let f = 0; f < 8; f++)
        if (prev[rk][f] !== next[rk][f]) changes.push([f, rk, prev[rk][f], next[rk][f]]);

    if (!changes.length) return { ok: false };
    if (changes.length > 6) return { ok: false, reset: true };

    const froms = changes
      .filter(([f, rk, a, b]) => a && a[0] === S.turn && (!b || b[0] !== S.turn))
      .map(([f, rk, a]) => [f, rk, a]);
    const tos = changes
      .filter(([f, rk, a, b]) => b && b[0] === S.turn && (!a || a[0] !== S.turn))
      .map(([f, rk, b]) => [f, rk, b]);
    if (!froms.length) return { ok: false };

    for (const [f, rk, pc] of froms) {
      if (pc[1] === 'k')
        S.cast = pc[0] === 'w' ? S.cast.replace(/[KQ]/g, '') : S.cast.replace(/[kq]/g, '');
      if (pc[1] === 'r') {
        if (pc[0] === 'w' && rk === 0) {
          if (f === 0) S.cast = S.cast.replace('Q', '');
          if (f === 7) S.cast = S.cast.replace('K', '');
        }
        if (pc[0] === 'b' && rk === 7) {
          if (f === 0) S.cast = S.cast.replace('q', '');
          if (f === 7) S.cast = S.cast.replace('k', '');
        }
      }
    }
    if (!S.cast) S.cast = '-';

    S.ep = '-';
    const pawn = froms.find((x) => x[2][1] === 'p');
    if (pawn) {
      const to = tos.find((t) => t[2] === pawn[2]);
      if (to && Math.abs(to[1] - pawn[1]) === 2) {
        const mid = (to[1] + pawn[1]) / 2;
        S.ep = 'abcdefgh'[pawn[0]] + (mid + 1);
      }
    }
    return { ok: true };
  }

  // ---------- board reader ----------
  const boardEl = () =>
    document.querySelector('wc-chess-board#board-single') ||
    document.querySelector('wc-chess-board') ||
    document.querySelector('#board-single') ||
    document.querySelector('.board');

  function piecesOf(b) {
    let out = [...b.querySelectorAll('.piece')];
    if (b.shadowRoot) out = out.concat([...b.shadowRoot.querySelectorAll('.piece')]);
    return out.filter((el) => !el.closest('.element-pool') && !el.closest('.captured-pieces'));
  }

  function colorOf(el) {
    for (const t of String(el.className).split(/\s+/)) {
      if (/^[wb][pnbrqk]$/.test(t)) return t;
    }
    return null;
  }
  function squareOf(el) {
    const m = String(el.className).match(/\bsquare-([1-8])([1-8])\b/);
    return m ? [+m[1] - 1, +m[2] - 1] : null;
  }

  // Empirical orientation: compare each piece's square id with where it is drawn.
  // Survives class renames and board flips done through chess.com's own UI.
  function detectFlipped(b) {
    if (b.classList.contains('flipped')) return true;
    const br = b.getBoundingClientRect();
    if (br.width < 100) return false;
    const u = br.width / 8;
    let hit = 0, tot = 0;
    for (const el of piecesOf(b)) {
      const s = squareOf(el);
      if (!s) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      tot++;
      if (Math.abs((r.left + r.width / 2 - br.left) / u - (s[0] + 0.5)) < 0.4) hit++;
    }
    return tot >= 4 ? hit < tot / 2 : false;
  }

  // Side at the bottom = user's side. chess.com marks it on the bottom clock.
  function userColor(b) {
    const bot = document.querySelector('.clock-bottom');
    if (bot) {
      if (bot.classList.contains('clock-white')) return 'w';
      if (bot.classList.contains('clock-black')) return 'b';
    }
    return detectFlipped(b) ? 'b' : 'w';
  }

  // chess.com flags the side to move; authoritative, beats move-diff guessing.
  function turnFromClock() {
    const t = document.querySelector('.clock-player-turn');
    if (!t) return null;
    if (t.classList.contains('clock-white')) return 'w';
    if (t.classList.contains('clock-black')) return 'b';
    return null;
  }

  function readGrid() {
    const b = boardEl();
    if (!b) return null;
    const br = b.getBoundingClientRect();
    if (br.width < 100) return null;
    const u = br.width / 8;
    const flip = detectFlipped(b);
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (const el of piecesOf(b)) {
      const pc = colorOf(el);
      if (!pc) continue;
      let f, rk;
      const s = squareOf(el);
      if (s) {
        f = s[0]; rk = s[1];
      } else {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        f = Math.floor((r.left + r.width / 2 - br.left) / u);
        rk = Math.floor((br.bottom - (r.top + r.height / 2)) / u);
        if (flip) { f = 7 - f; rk = 7 - rk; }
      }
      if (f < 0 || f > 7 || rk < 0 || rk > 7) continue;
      grid[rk][f] = pc;
    }
    return grid;
  }

  // ---------- overlay ----------
  const PALETTE = ['#f39c12', '#3aa0ff', '#38d39f'];

  function ensureSvg(b) {
    let svg = b.querySelector('#cc-arrow');
    if (svg) return svg;
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'cc-arrow';
    svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483000';
    if (getComputedStyle(b).position === 'static') b.style.position = 'relative';
    b.appendChild(svg);
    return svg;
  }

  function center(name, W, flipped) {
    const f = 'abcdefgh'.indexOf(name[0]);
    const rk = +name[1] - 1;
    const u = W / 8;
    return flipped
      ? [(7 - f + 0.5) * u, (rk + 0.5) * u]
      : [(f + 0.5) * u, (7 - rk + 0.5) * u];
  }

  function drawArrows(moves) {
    const b = boardEl();
    if (!b) return;
    const W = b.getBoundingClientRect().width;
    if (W < 100) return;
    const svg = ensureSvg(b);
    svg.setAttribute('viewBox', `0 0 ${W} ${W}`);
    const fl = detectFlipped(b);
    const defs = PALETTE.map((c, i) =>
      `<marker id="ccm${i}" markerWidth="3" markerHeight="3" refX="1.5" refY="1.5" orient="auto">` +
      `<path d="M0,0 L3,1.5 L0,3 Z" fill="${c}"/></marker>`).join('');
    let body = '';
    const n = Math.max(1, Math.min(cfg.count, PALETTE.length));
    moves.slice(0, n).forEach((m, i) => {
      if (!m || !m.uci || m.uci.length < 4) return;
      const [x1, y1] = center(m.uci.slice(0, 2), W, fl);
      const [x2, y2] = center(m.uci.slice(2, 4), W, fl);
      const base = i === 0 ? 0.016 : 0.010;
      const w = W * base * cfg.size;
      const op = (i === 0 ? 0.9 : 0.55) * cfg.opacity;
      body += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${PALETTE[i]}" ` +
        `stroke-width="${w.toFixed(1)}" stroke-linecap="round" marker-end="url(#ccm${i})" opacity="${op.toFixed(2)}"/>`;
      if (cfg.numbers) {
        const r = W * 0.016 * cfg.size;
        body += `<circle cx="${x2}" cy="${y2}" r="${r.toFixed(1)}" fill="${PALETTE[i]}" opacity="0.92"/>`;
        body += `<text x="${x2}" y="${y2}" text-anchor="middle" dominant-baseline="central" ` +
          `font-size="${(W * 0.023 * cfg.size).toFixed(1)}" font-family="system-ui,sans-serif" ` +
          `font-weight="700" fill="#111">${i + 1}</text>`;
      }
    });
    svg.innerHTML = `<defs>${defs}</defs>${body}`;
  }

  function clearArrow() {
    const b = boardEl();
    const svg = b && b.querySelector('#cc-arrow');
    if (svg) svg.innerHTML = '';
  }

  let lastMoves = [];
  function redraw() {
    if (cfg.enabled && lastMoves.length) {
      try { drawArrows(lastMoves); } catch (e) {}
    }
  }
  function forceRefresh() { reqFen = ''; renderToken++; }

  // ---------- engine bridge ----------
  function analyze(fen) {
    return new Promise((resolve) => {
      const id = Math.random().toString(36).slice(2);
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        resolve({ error: 'timeout' });
      }, ENGINE_TIMEOUT);
      try {
        chrome.runtime.sendMessage(
          { type: 'analyze', id, fen, multipv: Math.max(1, Math.min(cfg.count, 3)), movetime: cfg.movetime },
          (res) => {
            if (done) return;
            done = true;
            clearTimeout(t);
            const err = chrome.runtime.lastError;
            if (err) return resolve({ error: err.message });
            if (!res) return resolve({ error: 'empty' });
            if (res.error) return resolve({ error: res.error });
            resolve(res);
          }
        );
      } catch (e) {
        clearTimeout(t);
        resolve({ error: String(e) });
      }
    });
  }

  // ---------- panel ----------
  const P = {};

  function styleOnce() {
    if (document.getElementById('cc-style')) return;
    const s = document.createElement('style');
    s.id = 'cc-style';
    s.textContent = `
      #cc-panel{position:fixed;z-index:2147483647;width:230px;display:flex;flex-direction:column;
        font:12px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;color:#e8e8e8;
        background:rgba(18,20,24,.94);border:1px solid rgba(255,255,255,.12);
        border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.45);
        backdrop-filter:blur(8px);user-select:none;overflow:hidden}
      #cc-panel .cc-head{display:flex;align-items:center;gap:6px;cursor:move;
        padding:8px 10px;background:rgba(255,255,255,.05);font-weight:600}
      #cc-panel .cc-head b{color:#f39c12}
      #cc-panel .cc-title{display:flex;align-items:center;gap:6px}
      #cc-panel .cc-logo{width:18px;height:18px;border-radius:5px;display:block}
      #cc-panel .cc-dot{width:8px;height:8px;border-radius:50%;background:#888;margin-left:auto}
      #cc-panel .cc-btn{cursor:pointer;padding:0 6px;opacity:.7;font-size:14px;line-height:1}
      #cc-panel .cc-btn:hover{opacity:1}
      #cc-panel .cc-body{padding:8px 10px 10px;display:flex;flex-direction:column;gap:7px}
      #cc-panel.cc-collapsed .cc-body{display:none}
      #cc-panel .cc-status{font-family:ui-monospace,Consolas,monospace;font-size:11px;
        color:#bbb;background:rgba(0,0,0,.35);border-radius:6px;padding:6px 8px;white-space:pre-wrap}
      #cc-panel .cc-row{display:flex;align-items:center;gap:6px;color:#ccc}
      #cc-panel .cc-row>span{flex:1}
      #cc-panel input[type=range]{flex:1;accent-color:#f39c12;min-width:0}
      #cc-panel input[type=checkbox]{accent-color:#f39c12}
      #cc-panel .cc-cbtn{cursor:pointer;border:1px solid rgba(255,255,255,.18);
        background:rgba(255,255,255,.05);color:#ddd;border-radius:5px;
        padding:1px 8px;font:inherit}
      #cc-panel .cc-cbtn.on{background:#f39c12;color:#111;border-color:#f39c12;font-weight:700}
      #cc-panel summary{cursor:pointer;color:#9aa;font-size:11px}
      #cc-panel #cc-fen{font-family:ui-monospace,Consolas,monospace;font-size:10px;
        color:#8a8;word-break:break-all;margin-top:4px}
    `;
    document.documentElement.appendChild(s);
  }

  function buildPanel() {
    styleOnce();
    if (!document.getElementById('cc-panel')) {
      const panel = document.createElement('div');
      panel.id = 'cc-panel';
      panel.innerHTML = `
        <div class="cc-head">
          <span class="cc-title"><img class="cc-logo" src="${chrome.runtime.getURL('icons/icon32.png')}" alt="">Lazy Cat Chess <b>${VERSION}</b></span>
          <span class="cc-dot"></span>
          <span class="cc-btn cc-min" title="collapse">–</span>
          <span class="cc-btn cc-x" title="hide (Alt+H)">×</span>
        </div>
        <div class="cc-body">
          <div class="cc-status"></div>
          <label class="cc-row"><input type="checkbox" class="cc-en"> arrows aktif</label>
          <div class="cc-row"><span>jumlah</span>
            <button class="cc-cbtn" data-c="1">1</button>
            <button class="cc-cbtn" data-c="2">2</button>
            <button class="cc-cbtn" data-c="3">3</button>
          </div>
          <div class="cc-row"><span>speed</span><input type="range" class="cc-mt" min="150" max="800" step="50"><i class="cc-mtv"></i></div>
          <div class="cc-row"><span>ukuran</span><input type="range" class="cc-sz" min="0.6" max="1.8" step="0.1"><i class="cc-szv"></i></div>
          <div class="cc-row"><span>opacity</span><input type="range" class="cc-op" min="0.4" max="1" step="0.05"><i class="cc-opv"></i></div>
          <label class="cc-row"><input type="checkbox" class="cc-num"> nomor</label>
          <details><summary>diagnostik</summary><div class="cc-fen">-</div>
            <div class="cc-row"><button class="cc-cbtn cc-reset">reset setelan</button></div>
          </details>
        </div>`;
      document.documentElement.appendChild(panel);
    }
    P.panel = document.getElementById('cc-panel');
    P.head = P.panel.querySelector('.cc-head');
    P.dot = P.panel.querySelector('.cc-dot');
    P.status = P.panel.querySelector('.cc-status');
    P.fen = P.panel.querySelector('.cc-fen');
    P.en = P.panel.querySelector('.cc-en');
    P.mt = P.panel.querySelector('.cc-mt');
    P.sz = P.panel.querySelector('.cc-sz');
    P.op = P.panel.querySelector('.cc-op');
    P.num = P.panel.querySelector('.cc-num');
    P.cbtns = [...P.panel.querySelectorAll('.cc-cbtn')];
    P.mtv = P.panel.querySelector('.cc-mtv');
    P.szv = P.panel.querySelector('.cc-szv');
    P.opv = P.panel.querySelector('.cc-opv');

    P.en.addEventListener('change', () => {
      cfg.enabled = P.en.checked; saveCfg();
      if (!cfg.enabled) clearArrow(); else forceRefresh();
    });
    P.num.addEventListener('change', () => { cfg.numbers = P.num.checked; saveCfg(); redraw(); });
    P.mt.addEventListener('input', () => { cfg.movetime = +P.mt.value; P.mtv.textContent = cfg.movetime + 'ms'; });
    P.mt.addEventListener('change', () => { saveCfg(); forceRefresh(); });
    P.sz.addEventListener('input', () => { cfg.size = +P.sz.value; P.szv.textContent = cfg.size.toFixed(1) + 'x'; redraw(); });
    P.sz.addEventListener('change', saveCfg);
    P.op.addEventListener('input', () => { cfg.opacity = +P.op.value; P.opv.textContent = cfg.opacity.toFixed(2); redraw(); });
    P.op.addEventListener('change', saveCfg);
    P.cbtns.forEach((btn) => btn.addEventListener('click', () => {
      cfg.count = +btn.dataset.c; saveCfg(); syncControls(); forceRefresh();
    }));
    P.panel.querySelector('.cc-reset').addEventListener('click', () => {
      const keep = { x: cfg.x, y: cfg.y, visible: cfg.visible };
      cfg = { ...DEFAULT, ...keep };
      saveCfg(); syncControls(); forceRefresh();
    });

    P.panel.querySelector('.cc-min').addEventListener('click', () => {
      cfg.collapsed = !cfg.collapsed; saveCfg(); syncControls();
    });
    P.panel.querySelector('.cc-x').addEventListener('click', () => {
      cfg.visible = false; saveCfg(); syncControls();
    });

    // drag
    let drag = null;
    P.head.addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('cc-btn')) return;
      drag = { dx: e.clientX - P.panel.offsetLeft, dy: e.clientY - P.panel.offsetTop };
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      cfg.x = Math.max(0, Math.min(window.innerWidth - 60, e.clientX - drag.dx));
      cfg.y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy));
      P.panel.style.left = cfg.x + 'px';
      P.panel.style.top = cfg.y + 'px';
    });
    window.addEventListener('mouseup', () => { if (drag) { drag = null; saveCfg(); } });

    syncControls();
  }

  function syncControls() {
    if (!P.panel) return;
    P.panel.classList.toggle('cc-collapsed', !!cfg.collapsed);
    P.panel.style.display = cfg.visible ? 'flex' : 'none';
    P.panel.style.left = cfg.x + 'px';
    P.panel.style.top = cfg.y + 'px';
    P.en.checked = !!cfg.enabled;
    P.num.checked = !!cfg.numbers;
    P.mt.value = cfg.movetime; P.mtv.textContent = cfg.movetime + 'ms';
    P.sz.value = cfg.size; P.szv.textContent = (+cfg.size).toFixed(1) + 'x';
    P.op.value = cfg.opacity; P.opv.textContent = (+cfg.opacity).toFixed(2);
    P.cbtns.forEach((b) => b.classList.toggle('on', +b.dataset.c === +cfg.count));
  }

  // ---------- status ----------
  const stats = { engine: 'idle', turn: '-', user: '-', move: '-', eval: '-', drawn: 0 };

  function fmtEval(m) {
    if (!m) return '-';
    if (m.mate != null) return '#' + m.mate;
    if (m.cp != null) return (m.cp >= 0 ? '+' : '') + (m.cp / 100).toFixed(2);
    return '-';
  }

  function paint() {
    if (!P.panel) return;
    P.dot.style.background =
      /^ERR|THROW|drawerr/.test(stats.engine) ? '#e05555' :
      /thinking/.test(stats.engine) ? '#f0c040' :
      /drew|ok/.test(stats.engine) ? '#38d39f' : '#888';
    P.status.textContent =
      `engine: ${stats.engine}\nturn ${stats.turn} · user ${stats.user}\n` +
      `move ${stats.move} · eval ${stats.eval} · drawn ${stats.drawn}`;
    P.fen.textContent = `${S.grid ? 'ok' : '-'}  ${stats.fen}`;
  }

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'h' || e.key === 'H')) {
      cfg.visible = !cfg.visible; saveCfg(); syncControls();
    }
  });

  // ---------- main loop ----------
  let reqFen = '';
  let renderToken = 0;
  let inflight = false;
  let lastFlip = null;

  function drawArrowsSafe(moves) {
    if (!cfg.enabled || !moves || !moves.length) return;
    try { drawArrows(moves); } catch (e) { stats.engine = 'drawerr ' + e.message; }
  }

  // chess.com re-renders / re-creates the board mid-game; put the arrows back.
  function ensureArrows() {
    if (!cfg.enabled || !lastMoves.length) return;
    const b = boardEl();
    if (!b) return;
    const svg = b.querySelector('#cc-arrow');
    if (!svg || !svg.querySelector('line')) drawArrowsSafe(lastMoves);
  }

  async function tick() {
    try {
      const b = boardEl();
      if (!b) { stats.engine = 'no board'; paint(); return; }
      const g = readGrid();
      if (!g) { paint(); return; }

      // always track the board, even while the engine is busy
      let moved = false;
      if (!S.grid) {
        S.grid = g;
      } else if (ingrid(S.grid) !== ingrid(g)) {
        const res = applyDiff(S.grid, g);
        if (res.reset) { S.turn = 'w'; S.cast = 'KQkq'; S.ep = '-'; }
        else if (res.ok) moved = true;
        S.grid = g;
      }

      // side-to-move from chess.com's own clock beats move-diff guessing
      const ct = turnFromClock();
      if (ct) S.turn = ct;
      else if (moved) S.turn = S.turn === 'w' ? 'b' : 'w';

      const fen = fenFromGrid(S.grid, S.turn, S.cast, S.ep);
      stats.fen = fen;
      stats.turn = S.turn;
      const user = userColor(b);
      stats.user = user;

      if (!cfg.enabled) { clearArrow(); lastMoves = []; stats.engine = 'off'; paint(); return; }

      if (S.turn !== user) {
        renderToken++;
        clearArrow();
        lastMoves = [];
        reqFen = '';
        stats.engine = 'opp turn';
        paint();
        return;
      }

      const flip = detectFlipped(b);
      if (flip !== lastFlip) { lastFlip = flip; drawArrowsSafe(lastMoves); }

      if (fen === reqFen) { ensureArrows(); paint(); return; }
      if (inflight) { stats.engine = 'thinking...'; paint(); return; }

      reqFen = fen;
      const token = ++renderToken;
      stats.engine = 'thinking...';
      paint();
      inflight = true;
      const res = await analyze(fen);
      inflight = false;
      if (token !== renderToken) { paint(); return; }

      if (res.error) {
        stats.engine = 'ERR ' + res.error;
        paint();
        const mine = fen;
        setTimeout(() => { if (reqFen === mine) reqFen = ''; }, 2000); // retry, throttled
        return;
      }

      stats.engine = 'ok (' + res.moves.length + ' pv)';
      lastMoves = res.moves || [];
      stats.move = res.moves[0] ? res.moves[0].uci : '-';
      stats.eval = fmtEval(res.moves[0]);
      try {
        drawArrows(lastMoves);
        stats.drawn++;
        stats.engine = 'drew ' + stats.move;
      } catch (e) {
        stats.engine = 'drawerr ' + e.message;
      }
      paint();
    } catch (e) {
      inflight = false;
      stats.engine = 'THROW ' + e.message;
      paint();
    }
  }

  loadCfg(() => { buildPanel(); syncControls(); setInterval(tick, TICK_MS); });
})();
