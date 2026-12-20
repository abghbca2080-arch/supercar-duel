"""End-to-end test with real browsers: two players (plus a refused third) over real WebSockets.
Needs: pip install playwright && playwright install chromium.   Run: python3 tests/two-browsers.py"""
import asyncio, os, subprocess, sys, time, json
from playwright.async_api import async_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PORT = int(os.environ.get('PORT', 8095))
ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--enable-webgl']
URL = f'http://127.0.0.1:{PORT}/?q=low&fps=10'
env = dict(os.environ, PORT=str(PORT), LAPS='1', COUNTDOWN='3', RECONNECT_GRACE='14')
srv = subprocess.Popen(['node', 'server/server.js'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
time.sleep(1.5)
R = []
def check(n, ok, info=''): R.append(bool(ok)); print('PASS' if ok else 'FAIL', n, info, flush=True)

# in-page driver: pure-pursuit using the SAME keyboard path a human uses (synthetic KeyboardEvents on window)
DRIVER = """(skill) => {
  const g = window.__game, T = g.track, keys = {};
  const press = (code, down) => { if (!!keys[code] === down) return; keys[code] = down; window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true })); };
  let hint = 0, tick = 0;
  window.__driver = setInterval(() => {
    const L = g.latest; if (!L || L.st !== 2) return; const me = g.view[window.__state.slot]; const N = T.N; let best = 1e18, bi = hint;
    for (let k = -40; k <= 40; k++) { const i = (hint + k + N) % N, d = (me.x - T.x[i]) ** 2 + (me.z - T.z[i]) ** 2; if (d < best) { best = d; bi = i; } } hint = bi;
    const look = Math.max(12, Math.abs(me.v) * 0.5), ti = (bi + Math.round(look / T.step)) % N, dx = T.x[ti] - me.x, dz = T.z[ti] - me.z;
    const fx = -Math.sin(me.yaw), fz = -Math.cos(me.yaw), lx = fz, lz = -fx, err = Math.atan2(dx * lx + dz * lz, dx * fx + dz * fz);
    let maxK = 0; for (let k = 0; k < 80; k += 6) maxK = Math.max(maxK, Math.abs(T.curv[(bi + Math.round((me.v * 0.6 + k) / T.step)) % N]));
    const vt = Math.min(skill, Math.sqrt(11 / Math.max(maxK, 1e-3)));
    press('ArrowUp', me.v < vt); press('ArrowDown', me.v > vt + 4);
    tick++; const duty = Math.min(1, Math.abs(err) * 2.4), on = ((tick % 4) + 0.5) / 4 < duty;   // tap the key in proportion to the steering needed
    press('ArrowLeft', err > 0 && on); press('ArrowRight', err < 0 && on);
  }, 40);
}"""

FREEZE = "()=>{const g=window.__game; if(g&&g.raf){cancelAnimationFrame(g.raf); g.raf=0;}}"
THAW = "()=>{const g=window.__game; if(g) g.updateRunning();}"
async def freeze(*pgs):
    for p in pgs: await p.evaluate(FREEZE)
async def thaw(*pgs):
    for p in pgs: await p.evaluate(THAW)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=ARGS)
        mk = lambda w, h: b.new_context(viewport={'width': w, 'height': h})
        cA, cB, cC = await mk(720, 405), await mk(720, 405), await mk(480, 270)
        A, Bp, C = await cA.new_page(), await cB.new_page(), await cC.new_page()
        errs = []
        for pg, n in ((A, 'A'), (Bp, 'B'), (C, 'C')): pg.on('pageerror', lambda e, n=n: errs.append(f'{n}: {e}'))
        await A.goto(URL, timeout=120000); await A.wait_for_selector('#btn-create', timeout=60000)
        titles = await A.eval_on_selector_all('#home .big b', 'els=>els.map(e=>e.textContent)')
        check('home page has PLAY ONLINE / CREATE ROOM / JOIN ROOM', titles == ['PLAY ONLINE', 'CREATE ROOM', 'JOIN ROOM'], str(titles))
        await A.screenshot(path='/tmp/shot_home.png')
        # ---- Player 1 creates a room
        await A.fill('#name', 'Alice'); await A.click('#btn-create')
        await A.wait_for_function("document.querySelector('#create-code').textContent.trim().length===5 && /^[A-Z0-9]+$/.test(document.querySelector('#create-code').textContent)", timeout=30000)
        code = (await A.inner_text('#create-code')).strip()
        check('Create Room shows a 5-character room code', len(code) == 5, code)
        await A.screenshot(path='/tmp/shot_create.png')
        # ---- Player 2 (different browser session) joins with the code
        await freeze(A)
        await Bp.goto(URL, timeout=120000); await Bp.wait_for_selector('#btn-join', timeout=60000)
        await Bp.fill('#name', 'Bob'); await Bp.click('#btn-join'); await Bp.fill('#join-code', code); await Bp.click('#btn-join-go')
        await Bp.wait_for_selector('#lobby:not([hidden])', timeout=60000)
        await A.wait_for_selector('#lobby:not([hidden])', timeout=30000)
        ta, tb = await A.inner_text('#lobby'), await Bp.inner_text('#lobby')
        check('both players land in the same lobby and see both names', all(n in ta and n in tb for n in ('Alice', 'Bob')) and code in ta and code in tb)
        check('lobby shows connection status', 'Connected' in ta and 'Connected' in tb)
        check('Start Race not available before both ready', await A.is_disabled('#btn-start') and await Bp.is_hidden('#btn-start'))
        # ---- a THIRD browser must be refused
        await freeze(A, Bp)
        await C.goto(URL, timeout=120000); await C.wait_for_selector('#btn-join', timeout=60000); await C.fill('#name', 'Carl'); await C.click('#btn-join'); await C.fill('#join-code', code); await C.click('#btn-join-go')
        await C.wait_for_selector('#toast.show', timeout=15000); tt = await C.inner_text('#toast')
        check('third player is refused (room full) in the real UI', 'full' in tt.lower() and await C.is_hidden('#lobby'), tt)
        await cC.close(); await thaw(A, Bp)
        # ---- colours
        before = await A.evaluate("window.__state.room.players[1].color")
        await Bp.click('#p1 .sw:not(.on):not([disabled]) >> nth=2'); await A.wait_for_timeout(600)
        after = await A.evaluate("window.__state.room.players[1].color")
        check('Player 2 colour change is visible to Player 1', before != after, f'{before}->{after}')
        await A.screenshot(path='/tmp/shot_lobby.png')
        # ---- ready / start
        await A.click('#btn-ready'); await A.wait_for_timeout(500)
        check('Start still disabled until the other player is ready', await A.is_disabled('#btn-start'))
        await Bp.click('#btn-ready'); await A.wait_for_function("!document.querySelector('#btn-start').disabled", timeout=15000)
        check('Start Race enabled for the host once both are ready', True)
        await A.click('#btn-start')
        await A.wait_for_selector('#countdown:not([hidden])', timeout=20000); await Bp.wait_for_selector('#countdown:not([hidden])', timeout=20000)
        cdA = await A.inner_text('#countdown'); check('countdown shown on both screens', cdA.strip().isdigit(), cdA)
        await A.screenshot(path='/tmp/shot_countdown.png')
        await A.wait_for_function("window.__game.latest && window.__game.latest.st===2", timeout=30000, polling=200)
        REC = "()=>{ window.__rec={}; window.__net.on('snap', m=>{ window.__rec[m.T]=JSON.stringify([m.st,m.c]); }); }"
        await A.evaluate(REC); await Bp.evaluate(REC)
        await A.evaluate(DRIVER, 44); await Bp.evaluate(DRIVER, 40)
        await A.wait_for_timeout(9000)
        SN = "window.__game.snaps.map(s=>({T:s.T,c:s.cars}))"
        sa, sb = await A.evaluate(SN), await Bp.evaluate(SN)
        mx = lambda sn, slot: max(s['c'][str(slot)]['v'] for s in sn if str(slot) in s['c']) * 3.6
        check('each player sees BOTH cars moving in real time', all(mx(sn, k) > 30 for sn in (sa, sb) for k in (0, 1)), f'A sees max {mx(sa,0):.0f}/{mx(sa,1):.0f} km/h, B sees {mx(sb,0):.0f}/{mx(sb,1):.0f}')
        ra_, rb_ = await A.evaluate("window.__rec"), await Bp.evaluate("window.__rec")
        common = set(ra_) & set(rb_)
        check('both browsers receive identical authoritative state (same server snapshots)', len(common) > 20 and all(ra_[t] == rb_[t] for t in common), f'{len(common)} shared snapshots')
        sp = int(await A.inner_text('#hud-speed')); check('HUD shows speed', sp > 30, f'{sp} km/h')
        hud = await A.inner_text('#hud'); check('HUD shows both names, lap counter and race position', all(s in hud for s in ('Alice', 'Bob', '1/1')) and any(x in hud for x in ('1st', '2nd')))
        pa, pb = await A.inner_text('#hud-pos'), await Bp.inner_text('#hud-pos'); check('positions differ between the two players (1st vs 2nd)', {pa, pb} == {'1st', '2nd'}, f'{pa}/{pb}')
        await A.screenshot(path='/tmp/shot_race_A.png'); await Bp.screenshot(path='/tmp/shot_race_B.png')
        # ---- finish + winner
        await A.wait_for_selector('#result:not([hidden])', timeout=150000); await Bp.wait_for_selector('#result:not([hidden])', timeout=30000)
        ra, rb = await A.inner_text('#result h2'), await Bp.inner_text('#result h2')
        check('winner announced on both screens', ('WIN' in ra) and ('WIN' in rb) and (('YOU WIN' in ra) != ('YOU WIN' in rb)), f'A: {ra} | B: {rb}')
        await A.screenshot(path='/tmp/shot_result.png')
        # ---- rematch
        await A.click('#btn-rematch'); await A.wait_for_selector('#lobby:not([hidden])', timeout=20000); await Bp.wait_for_selector('#lobby:not([hidden])', timeout=20000)
        check('rematch returns both players to the lobby', True)
        # ---- disconnect mid-race -> forfeit
        await A.click('#btn-ready'); await Bp.click('#btn-ready'); await A.wait_for_function("!document.querySelector('#btn-start').disabled", timeout=15000); await A.click('#btn-start')
        await A.wait_for_function("window.__game.latest && window.__game.latest.st===2", timeout=30000, polling=200)
        await A.evaluate("()=>{ window.__saw=''; const n=document.getElementById('notice'); new MutationObserver(()=>{ if(!n.hidden) window.__saw=n.textContent; }).observe(n,{attributes:true,childList:true,characterData:true,subtree:true}); }")
        await cB.close()
        await A.wait_for_selector('#result:not([hidden])', timeout=90000); rr = await A.inner_text('#result'); note = await A.evaluate('window.__saw')
        check('remaining player is told the opponent disconnected', 'disconnected' in note.lower(), note)
        check('opponent forfeits after the grace period: you win', 'YOU WIN' in rr and 'left the race' in rr, rr.replace('\n', ' | ')[:90])
        pe = [e for e in errs if 'Failed to load' not in e]; check('no JavaScript errors in any page', not pe, str(pe[:3]))
        await b.close()
try: asyncio.run(main())
finally: srv.terminate()
print(f'\n{sum(R)}/{len(R)} checks passed'); sys.exit(0 if R and all(R) else 1)
