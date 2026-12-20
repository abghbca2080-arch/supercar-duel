// WebSocket client: auto-reconnect with session resume, latency estimate.
export function resolveServerUrl() {
  const cfg = (window.RACE_CONFIG && window.RACE_CONFIG.serverUrl) || '';
  const q = new URLSearchParams(location.search).get('server');
  if (q) return q;
  if (cfg) return cfg;
  if (location.protocol === 'file:') return '';
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;     // same origin: the game server also serves the site
}
export class Net {
  constructor() {
    this.ws = null; this.url = ''; this.status = 'idle'; this.handlers = new Map(); this.statusHandlers = [];
    this.manual = false; this.attempt = 0; this.timer = 0; this.pingTimer = 0; this.welcomed = false; this.rtt = 0; this.name = 'Player';
    this.token = ''; try { this.token = sessionStorage.getItem('duel.token') || ''; } catch (e) { /* ignore */ }
  }
  on(t, fn) { if (!this.handlers.has(t)) this.handlers.set(t, []); this.handlers.get(t).push(fn); return () => this.handlers.set(t, this.handlers.get(t).filter((x) => x !== fn)); }
  onStatus(fn) { this.statusHandlers.push(fn); }
  _status(s) { this.status = s; this.statusHandlers.forEach((f) => f(s)); }
  _emit(t, m) { (this.handlers.get(t) || []).slice().forEach((f) => f(m)); }
  connect(url, name) { this.url = url; this.name = name || this.name; this.manual = false; this.attempt = 0; this._open(); }
  _open() {
    clearTimeout(this.timer); this._status(this.attempt === 0 ? 'connecting' : 'reconnecting');
    let ws; try { ws = new WebSocket(this.url); } catch (e) { this._fail(); return; }
    this.ws = ws;
    ws.onopen = () => { this.attempt = 0; this._status('open'); this.send({ t: 'hello', name: this.name, token: this.token }); this._ping(); this.pingTimer = setInterval(() => this._ping(), 2000); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'welcome') { this.token = m.token; this.welcomed = true; try { sessionStorage.setItem('duel.token', m.token); } catch (e) { /* ignore */ } }
      if (m.t === 'pong') { const r = performance.now() - m.c; this.rtt = this.rtt ? this.rtt * 0.7 + r * 0.3 : r; }
      this._emit(m.t, m);
    };
    ws.onclose = () => { clearInterval(this.pingTimer); this.welcomed = false; if (this.manual) { this._status('idle'); return; } this._fail(); };
    ws.onerror = () => {};
  }
  _fail() { this.attempt++; this._status('reconnecting'); this.timer = setTimeout(() => this._open(), Math.min(4000, 300 * Math.pow(1.6, Math.min(this.attempt, 8)))); }
  _ping() { this.send({ t: 'ping', c: performance.now() }); }
  get open() { return !!(this.ws && this.ws.readyState === 1 && this.welcomed); }
  send(o) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }
  request(msg, okTypes, ms = 7000) {
    return new Promise((resolve, reject) => {
      const offs = []; const done = (fn, v) => { offs.forEach((f) => f()); clearTimeout(to); fn(v); };
      const to = setTimeout(() => done(reject, new Error('The server did not respond. Please try again.')), ms);
      okTypes.forEach((t) => offs.push(this.on(t, (m) => done(resolve, m))));
      offs.push(this.on('error', (m) => done(reject, new Error(m.message || m.code))));
      if (!this.send(msg)) done(reject, new Error('Not connected to the game server.'));
    });
  }
  ready(ms = 8000) {
    return new Promise((resolve, reject) => {
      if (this.open) return resolve();
      const to = setTimeout(() => { off(); reject(new Error(this.url ? `Could not reach the game server (${this.url}).` : 'The game server address is not configured.')); }, ms);
      const off = this.on('welcome', () => { clearTimeout(to); off(); resolve(); });
    });
  }
}
