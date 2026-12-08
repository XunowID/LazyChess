import http.server, socketserver, threading, os, shutil, tempfile, json

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT = os.path.join(ROOT, "ext")
HARNESS = os.path.join(ROOT, "harness")
PORT = 8899

tmp = os.path.join(tempfile.gettempdir(), "cc_ext_test")
prof = tmp + "_profile"
for d in (tmp, prof):
    if os.path.exists(d):
        shutil.rmtree(d)
shutil.copytree(EXT, tmp)
mf = os.path.join(tmp, "manifest.json")
m = json.load(open(mf, encoding="utf-8"))
m["content_scripts"][0]["matches"] = ["http://127.0.0.1:%d/*" % PORT]
json.dump(m, open(mf, "w", encoding="utf-8"))

os.chdir(HARNESS)
handler = http.server.SimpleHTTPRequestHandler
srv = socketserver.TCPServer(("127.0.0.1", PORT), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

fails = []

def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("  " + str(detail) if detail else ""))
    if not cond:
        fails.append(name)

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        tmp + "_profile",
        headless=False,
        ignore_default_args=["--disable-extensions"],
        args=[
            "--disable-extensions-except=" + tmp,
            "--load-extension=" + tmp,
            "--no-first-run",
            "--no-default-browser-check",
        ],
    )
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:%d/board.html" % PORT)
    page.wait_for_selector("#cc-panel", timeout=20000)
    page.wait_for_timeout(9000)

    status = page.locator("#cc-panel .cc-status").text_content()
    fen = page.locator("#cc-panel .cc-fen").text_content()
    print("=== status ===")
    print(status)
    print("fen:", fen)

    check("panel exists", True)
    check("engine drew", "drew" in status, status.splitlines()[0])
    check("eval shown", "eval" in status)
    check("fen midgame", "4p3" in fen, fen)

    lines = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    check("3 arrows", lines == 3, lines)

    # UI driven redraw: 1 option must shrink overlay without engine work
    page.click("#cc-panel .cc-cbtn[data-c='1']")
    page.wait_for_timeout(1500)
    lines1 = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    check("count=1 redraw", lines1 == 1, lines1)

    page.click("#cc-panel .cc-cbtn[data-c='3']")
    page.wait_for_timeout(4000)
    lines3 = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    check("count=3 reanalyze", lines3 == 3, lines3)

    # size slider must affect stroke width
    page.evaluate("""() => { const s=document.querySelector('#cc-panel .cc-sz');
        s.value=1.8; s.dispatchEvent(new Event('input')); }""")
    page.wait_for_timeout(300)
    w = page.evaluate("() => +document.querySelector('#cc-arrow line').getAttribute('stroke-width')")
    check("size slider", w > 8, w)

    # collapse hides body
    page.click("#cc-panel .cc-min")
    page.wait_for_timeout(200)
    vis = page.evaluate("() => getComputedStyle(document.querySelector('#cc-panel .cc-body')).display")
    check("collapse", vis == "none", vis)
    page.click("#cc-panel .cc-min")

    # drag by header must move the panel
    box0 = page.locator("#cc-panel").bounding_box()
    page.mouse.move(box0["x"] + 40, box0["y"] + 10)
    page.mouse.down()
    page.mouse.move(box0["x"] + 160, box0["y"] + 120, steps=10)
    page.mouse.up()
    page.wait_for_timeout(200)
    box1 = page.locator("#cc-panel").bounding_box()
    check("drag", abs(box1["x"] - box0["x"]) > 60 and abs(box1["y"] - box0["y"]) > 60,
          (round(box0["x"]), round(box1["x"])))

    check("no pageerrors", not errs, errs[:3])

    # burst mode: 4 plies at 250ms during engine cold start; turn tracking must survive
    page.goto("http://127.0.0.1:%d/board.html?burst=1" % PORT)
    page.wait_for_selector("#cc-panel", timeout=20000)
    page.wait_for_timeout(12000)
    status2 = page.locator("#cc-panel .cc-status").text_content()
    fen2 = page.locator("#cc-panel .cc-fen").text_content()
    lines2 = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    print("=== burst status ===")
    print(status2)
    print("fen:", fen2)
    check("burst turn w", "turn w" in status2, status2.splitlines()[1])
    check("burst fen 4 plies", "5N2/PPPP1PPP/RNBQKB1R w" in fen2, fen2)
    check("burst drew", "drew" in status2 and lines2 == 3, (status2.splitlines()[0], lines2))

    # black at bottom: user colour from clock, turn from clock, arrow direction
    page.goto("http://127.0.0.1:%d/board.html?flip=1&color=b" % PORT)
    page.wait_for_selector("#cc-panel", timeout=20000)
    page.wait_for_timeout(9000)
    st3 = page.locator("#cc-panel .cc-status").text_content()
    fe3 = page.locator("#cc-panel .cc-fen").text_content()
    ln3 = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    arr = page.evaluate("""() => { const l=document.querySelector('#cc-arrow line');
        return l ? {x1:+l.getAttribute('x1'), y1:+l.getAttribute('y1'),
                    x2:+l.getAttribute('x2'), y2:+l.getAttribute('y2')} : null; }""")
    print("=== black status ===")
    print(st3)
    print("fen:", fe3, "arrow:", arr)
    check("black user", "user b" in st3, st3.splitlines()[1])
    check("black turn b", "turn b" in st3, st3.splitlines()[1])
    check("black fen e4", "4P3/8/PPPP1PPP" in fe3, fe3)
    check("black arrows", ln3 == 3, ln3)
    check("black arrow towards white", bool(arr) and arr["y2"] < arr["y1"], arr)

    # no square-XX classes: geometry fallback must still rebuild the same FEN
    page.goto("http://127.0.0.1:%d/board.html?nosq=1" % PORT)
    page.wait_for_selector("#cc-panel", timeout=20000)
    page.wait_for_timeout(9000)
    st4 = page.locator("#cc-panel .cc-status").text_content()
    fe4 = page.locator("#cc-panel .cc-fen").text_content()
    ln4 = page.evaluate("() => document.querySelectorAll('#cc-arrow line').length")
    print("=== nosq status ===")
    print(st4)
    print("fen:", fe4)
    check("nosq fen midgame", "4p3/4P3" in fe4, fe4)
    check("nosq drew", "drew" in st4 and ln4 == 3, (st4.splitlines()[0], ln4))

    ctx.close()

srv.shutdown()
print("RESULT:", "PASS" if not fails else "FAIL " + str(fails))
