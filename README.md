<p align="center">
  <img src="ext/icons/icon128.png" width="128" alt="Lazy Chess icon">
</p>

# Lazy Chess

A Chrome extension that shows Stockfish suggestions as arrows on live chess.com boards. The engine is bundled inside the extension, so it runs fully offline with no server, no account, and no external requests.

The extension reads the board from the page, rebuilds the position as FEN, asks a local Stockfish worker for the top moves, and draws the result as SVG arrows on top of the board.

## Features

- Runs Stockfish locally in an offscreen document. Nothing is sent anywhere.
- Up to three suggestion arrows, each with a move number and an evaluation label.
- Detects the side you play and the side to move from the page itself, including flipped boards.
- Rebuilds the position from piece square classes, so piece animations and drags do not corrupt the FEN.
- Arrows are restored automatically if the page re-renders the board.
- Draggable, collapsible control panel with a diagnostic readout.
- Settings persist in `chrome.storage.local` and survive page reloads.

## How it works

1. A content script polls the board every 200 ms.
2. Each piece carries a `square-XY` class that gives its file and rank. This is used first, with a geometry fallback for boards that do not expose it.
3. Board orientation is calibrated by comparing the drawn position of each piece with its square class, so manual board flips are handled as well.
4. The side you play is read from the bottom player clock, and the side to move from the highlighted clock.
5. The position is converted to FEN. Castling rights and en passant are derived by diffing consecutive positions.
6. The FEN is sent to the background worker, which forwards it to a Stockfish instance running in an offscreen document.
7. The engine is asked for `multipv` lines with a `movetime` budget. Results come back as UCI moves plus scores.
8. The content script converts the squares to pixel coordinates and draws arrows in an SVG layer inside the board element.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable Developer mode.
4. Click Load unpacked and select the `ext` folder.
5. Open any chess.com game. The panel appears in the top left corner of the page.

Reloading the extension after an update requires reopening chess.com tabs, because content scripts are injected on page load.

## Control panel

| Control | Function |
| --- | --- |
| Checkbox `arrows aktif` | Enable or disable arrows and analysis |
| `jumlah` 1 / 2 / 3 | Number of suggestion lines |
| `speed` slider | Engine thinking time per move, 150 ms to 800 ms |
| `ukuran` slider | Arrow thickness scale, 0.6x to 1.8x |
| `opacity` slider | Arrow transparency |
| Checkbox `nomor` | Show move order numbers on arrows |
| `diagnostik` | Current FEN, engine state, drawn arrow count |
| `reset setelan` | Restore default settings |
| Drag the header | Move the panel |
| `-` button | Collapse the panel body |
| `x` button or `Alt+H` | Hide and show the panel |

The status line shows the engine state, the side to move, the side you play, the top move, its evaluation, and how many draws have happened this session. Engine states such as `opp turn`, `no board`, or `ERR` tell you why no arrow is shown.

## Settings

Stored as a single object under the `cfg` key in `chrome.storage.local`.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Arrows on or off |
| `count` | `3` | Number of lines, 1 to 3 |
| `movetime` | `400` | Engine time per position in milliseconds |
| `size` | `1.0` | Arrow scale |
| `opacity` | `0.9` | Arrow opacity |
| `numbers` | `true` | Show move numbers |
| `visible` | `true` | Panel visibility |
| `collapsed` | `false` | Panel collapsed state |
| `x`, `y` | `12`, `12` | Panel position |

## Limitations

- Joining a game in progress or spectating gives no move history, so castling rights and en passant are unknown until they can be inferred. A game started from the first move is accurate.
- Positions are read every 200 ms. A move made and taken back within one poll interval is invisible to the extension.
- Boards without clock elements fall back to detecting the turn by diffing positions.
- Analysis is capped by `movetime`. The asm.js build is slower than the native engine, so very deep analysis is not practical.
- The extension depends on chess.com DOM class names. If chess.com changes its markup, board capture stops until the selectors are updated.
- Only chess.com is supported. The manifest limits content scripts to that host.

## Development

The extension has no build step. Edit the files in `ext` and reload the extension in Chrome.

A local test harness runs the extension against a fake board page in Chromium and checks board capture, FEN output, arrow rendering, flipped boards, fast move bursts, and the geometry fallback.

```bash
pip install playwright
python -m playwright install chromium
python harness/run_test.py
```

The harness prints one PASS or FAIL line per check and a final result. It copies the extension to a temporary folder and rewrites the manifest match pattern so the extension loads on a local page.

Icons are generated from `logo.png`:

```bash
python tools/make_icons.py
```

## Third party

`ext/stockfish.js` is Stockfish 10 compiled to asm.js by the stockfish.js project. Stockfish is licensed under the GNU General Public License v3. The rest of this repository is MIT licensed.

## License

MIT. See [LICENSE](LICENSE).
