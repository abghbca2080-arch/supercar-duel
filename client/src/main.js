import { Net, resolveServerUrl } from './net.js';
import { Game } from './game.js';
import { CAR_COLORS } from './colors.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ordinal = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : '–');
const fmt = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`; };
const fmt3 = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`; };

const S = { room: null, slot: -1, created: false, results: null, busy: false, color: 0, solo: false };
const net = new Net();
let game;
try { game = new Game($('#scene'), { send: (m) => net.send(m) }); }
catch (e) { const f = $('#fatal'); f.hidden = false; f.innerHTML = '<div><h2>Your browser could not start 3D graphics</h2><p class="dim">Please enable hardware acceleration / WebGL, or try the latest Chrome, Edge or Firefox.</p></div>'; throw e; }
window.__game = game; window.__net = net; window.__state = S;

// Pointer events allow simultaneous touches and release cleanly on cancellation.
for (const button of document.querySelectorAll('[data-control]')) {
  const action = button.dataset.control;
  const release = (e) => { if (e) e.preventDefault(); game.keys[action] = false; button.classList.remove('pressed'); };
  button.addEventListener('pointerdown', (e) => {
    if (!game.inputOn) return;
    e.preventDefault(); button.setPointerCapture(e.pointerId); game.keys[action] = true; button.classList.add('pressed');
  });
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
}

/* ---------- helpers ---------- */
let toastT = 0;
function toast(msg, isErr) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (isErr ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), 3600); }
function show(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; $('#ui').hidden = !id; }
function name() { return ($('#name').value.trim() || 'Player').slice(0, 14); }
try { $('#name').value = localStorage.getItem('duel.name') || ''; S.color = +(localStorage.getItem('duel.color') || 0) % CAR_COLORS.length; } catch (e) { /* ignore */ }
$('#name').addEventListener('input', () => { try { localStorage.setItem('duel.name', $('#name').value); } catch (e) { /* ignore */ } });

function swatchHtml(cur, taken = -1) { return CAR_COLORS.map((c, i) => `<button type="button" class="sw${i === cur ? ' on' : ''}" data-c="${i}" title="${c.name}" ${i === taken ? 'disabled' : ''} style="--c:${c.hex}"></button>`).join(''); }
function renderHomeColors() { $('#home-colors').innerHTML = swatchHtml(S.color); }
$('#home-colors').addEventListener('click', (e) => { const b = e.target.closest('.sw'); if (!b) return; S.color = +b.dataset.c; try { localStorage.setItem('duel.color', S.color); } catch (x) { /* ignore */ } renderHomeColors(); });
renderHomeColors();

async function ensure() {
  if (net.open) return;
  const url = resolveServerUrl();
  if (!url) throw new Error('Open this page from a web server (http/https), not as a file.');
  if (net.status === 'idle' || net.url !== url) net.connect(url, name());
  await net.ready(9000);
}
async function run(fn, btn) {
  if (S.busy) return; S.busy = true; if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message || String(e), true); }
  finally { S.busy = false; if (btn) btn.disabled = false; }
}

/* ---------- home actions ---------- */
$('#btn-quick').onclick = (e) => run(async () => { await ensure(); S.created = false; onJoined(await net.request({ t: 'quick', name: name(), color: S.color }, ['joined'])); }, e.currentTarget);
$('#btn-solo').onclick = () => {
  S.room = { state: 'racing', laps: game.track.laps, track: game.track.name, players: [{ name: name(), color: S.color }, null] };
  S.slot = 0; S.results = null; S.solo = true; game.startSolo(name(), S.color); show(''); $('#hud').hidden = false; $('#result').hidden = true; $('#hud-leave').hidden = false;
  renderPlates(S.room); $('#plate0 span').textContent = 'Solo race'; $('#plate1').innerHTML = '';
};
$('#btn-create').onclick = (e) => run(async () => { await ensure(); S.created = true; onJoined(await net.request({ t: 'create', name: name(), color: S.color }, ['joined'])); }, e.currentTarget);
$('#btn-join').onclick = () => { show('join'); $('#join-code').focus(); };
$('#btn-join-back').onclick = () => show('home');
$('#join-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join-go').click(); });
$('#btn-join-go').onclick = (e) => run(async () => {
  const code = $('#join-code').value.trim().toUpperCase(); if (code.length !== 5) throw new Error('Enter the 5-character room code.');
  await ensure(); S.created = false; onJoined(await net.request({ t: 'join', code, name: name(), color: S.color }, ['joined']));
}, e.currentTarget);
const pre = new URLSearchParams(location.search).get('room');
if (pre) { show('join'); $('#join-code').value = pre.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); } else show('home');

/* ---------- room handling ---------- */
function onJoined(m) {
  S.slot = m.slot; S.room = m.room; S.results = null; $('#result').hidden = true; game.setRoom(m.room, m.slot);
  if (m.resumed) toast('Reconnected');
  renderRoom();
}
net.on('room', (m) => { S.room = m.room; renderRoom(); });
net.on('snap', (m) => game.onSnap(m));
net.on('results', (m) => { S.results = m.results; showResults(); });
net.on('left', () => goHome());
net.on('error', (m) => { if (!S.busy) toast(m.message, true); });
net.on('event', (m) => { if (m.type === 'lap' && m.slot === S.slot) toast(`Lap ${m.lap} done · ${fmt3(m.time)}`); });
net.onStatus((s) => { $('#conn').hidden = s === 'open' || !S.room; });
function goHome() { S.room = null; S.slot = -1; S.results = null; S.created = false; S.solo = false; game.solo = null; game.clearRoom(); $('#hud').hidden = true; $('#result').hidden = true; $('#countdown').hidden = true; $('#notice').hidden = true; $('#conn').hidden = true; show('home'); }
function confirmLeave() {
  const racing = S.room && (S.room.state === 'countdown' || S.room.state === 'racing');
  $('#leave-title').textContent = racing ? 'Leave the race?' : 'Leave this room?';
  $('#leave-message').textContent = S.solo ? 'Your solo run will end and you will return to the main menu.' : racing
    ? 'Are you sure you want to surrender? Your opponent will be awarded the win.'
    : 'Are you sure you want to leave? You will return to the main menu.';
  $('#leave-confirm').textContent = S.solo ? 'END SOLO RUN' : racing ? 'SURRENDER & LEAVE' : 'LEAVE ROOM';
  $('#leave-dialog').showModal();
}
$('#leave-cancel').onclick = () => $('#leave-dialog').close();
$('#leave-confirm').onclick = () => {
  $('#leave-dialog').close();
  if (!S.solo) net.send({ t: 'leave' }); goHome();
};
for (const b of document.querySelectorAll('[data-leave]')) b.onclick = confirmLeave;

function renderRoom() {
  const r = S.room; if (!r) return;
  game.setRoom(r, S.slot);
  if (r.state === 'lobby') {
    game.setMode('attract'); $('#hud').hidden = true; $('#result').hidden = true; $('#countdown').hidden = true; $('#notice').hidden = true;
    const n = r.players.filter(Boolean).length;
    if (n === 1 && S.created) { $('#create-code').textContent = r.code; show('create'); } else { renderLobby(r); show('lobby'); }
  } else {
    show(''); $('#hud').hidden = false; game.setMode('play'); game.inputOn = r.state === 'countdown' || r.state === 'racing';
    $('#hud-leave').hidden = r.state === 'finished';
    renderPlates(r); $('#notice').hidden = true;
    const opp = r.players[1 - S.slot];
    if (opp && !opp.connected && r.state !== 'finished') { $('#notice').hidden = false; $('#notice').textContent = `${opp.name} disconnected – waiting for them to return…`; }
    if (r.state === 'finished') showResults();
  }
}
function renderLobby(r) {
  $('#lobby-code').textContent = r.code; $('#lobby-track').textContent = `${r.track} · ${r.laps} lap${r.laps === 1 ? '' : 's'}`;
  $('#lobby-kind').textContent = r.players.filter(Boolean).length === 1 ? 'SEARCHING FOR AN OPPONENT…' : 'LOBBY';
  const other = r.players[1 - S.slot] ? r.players[1 - S.slot].color : -1;
  [0, 1].forEach((i) => {
    const p = r.players[i], el = $('#p' + i);
    if (!p) { el.className = 'pcard empty'; el.innerHTML = `<div class="no">${i + 1}</div><div class="nm dim">Waiting for player…</div><div class="st">—</div>`; return; }
    const me = i === S.slot, taken = me ? (r.players[1 - i] ? r.players[1 - i].color : -1) : -1;
    el.className = 'pcard'; el.style.setProperty('--c', CAR_COLORS[p.color].hex);
    el.innerHTML = `<div class="no" style="--c:${CAR_COLORS[p.color].hex}">${i + 1}</div><div class="nm">${esc(p.name)}${me ? ' <em>YOU</em>' : ''}${p.host ? ' <em>HOST</em>' : ''}</div>
      <div class="st ${!p.connected ? 'bad' : p.ready ? 'ok' : ''}">${!p.connected ? 'DISCONNECTED' : p.ready ? 'READY' : 'NOT READY'}</div>
      <div class="conn"><i class="${p.connected ? '' : 'off'}"></i>${p.connected ? 'Connected' : 'Reconnecting…'} · ${CAR_COLORS[p.color].name}</div>
      ${me ? `<div class="swatches" data-mine>${swatchHtml(p.color, taken)}</div>` : '<div></div>'}`;
  });
  const me = r.players[S.slot], both = r.players.every(Boolean), allReady = both && r.players.every((p) => p.ready && p.connected), host = r.host === S.slot;
  const rb = $('#btn-ready'); rb.textContent = me && me.ready ? 'READY ✔ (click to cancel)' : 'READY'; rb.classList.toggle('on', !!(me && me.ready)); rb.hidden = !both;
  const sb = $('#btn-start'); sb.hidden = !host || !both; sb.disabled = !allReady;
  $('#lobby-msg').textContent = !both ? `Share the code ${r.code} with a friend, or wait for a matched player.` : allReady ? (host ? 'Both ready – start the race!' : 'Both ready – waiting for the host to start.') : 'Both players must press READY before the race can start.';
}
$('#lobby').addEventListener('click', (e) => { const b = e.target.closest('[data-mine] .sw'); if (b && !b.disabled) { S.color = +b.dataset.c; try { localStorage.setItem('duel.color', S.color); } catch (x) { /* ignore */ } net.send({ t: 'color', c: S.color }); } });
$('#btn-ready').onclick = () => { const me = S.room && S.room.players[S.slot]; net.send({ t: 'ready', v: !(me && me.ready) }); };
$('#btn-start').onclick = () => net.send({ t: 'start' });
async function copy(text, msg) { try { await navigator.clipboard.writeText(text); toast(msg); } catch (e) { toast(text); } }
$('#copy-code').onclick = () => copy(S.room.code, 'Room code copied');
$('#create-code').onclick = () => copy(S.room.code, 'Room code copied');
$('#copy-link').onclick = () => copy(`${location.origin}${location.pathname}?room=${S.room.code}`, 'Invite link copied');

function renderPlates(r) {
  [0, 1].forEach((i) => { const p = r.players[i], el = $('#plate' + i); if (!p) { el.innerHTML = ''; return; }
    el.className = 'plate' + (i === 1 ? ' right' : '') + (i === S.slot ? ' me' : '');
    el.innerHTML = `<div class="no" style="--c:${CAR_COLORS[p.color].hex}">${i + 1}</div><div><b>${esc(p.name)}${i === S.slot ? ' (you)' : ''}</b><span>${p.connected ? 'Connected' : 'Disconnected'}</span></div>`; });
}
function showResults() {
  if (S.solo && game.solo) {
    const box = $('#result'); box.hidden = false;
    box.innerHTML = `<div class="card"><h2 class="win">RACE COMPLETE</h2><div class="sub">You finished ${game.track.laps} laps in ${fmt3(game.solo.time)}.</div><div class="row"><button class="primary" id="btn-rematch">RACE AGAIN</button><button class="danger" id="btn-quit">MAIN MENU</button></div></div>`;
    $('#btn-rematch').onclick = () => $('#btn-solo').click(); $('#btn-quit').onclick = goHome; return;
  }
  const res = S.results, r = S.room; if (!res || !r) return;
  const won = res.winner === S.slot, box = $('#result'); box.hidden = false;
  const why = res.reason === 'forfeit' ? `${esc(res.quitter || 'The other player')} left the race.` : 'First across the line after ' + r.laps + (r.laps === 1 ? ' lap.' : ' laps.');
  box.innerHTML = `<div class="card"><h2 class="${won ? 'win' : ''}">${won ? 'YOU WIN!' : esc(res.winnerName) + ' WINS'}</h2><div class="sub">${why}</div>
    ${res.rows.map((x) => `<div class="r"><span>${x.slot === res.winner ? '🏆 ' : ''}${esc(x.name)}${x.slot === S.slot ? ' (you)' : ''}</span><span>${x.finished ? fmt3(x.time) : 'Lap ' + Math.min(r.laps, x.laps + 1) + '/' + r.laps}</span></div>`).join('')}
    <div class="row"><button class="primary" id="btn-rematch">REMATCH</button><button class="danger" id="btn-quit">LEAVE</button></div></div>`;
  $('#btn-rematch').onclick = () => { net.send({ t: 'rematch' }); $('#btn-rematch').disabled = true; };
  $('#btn-quit').onclick = confirmLeave;
}

/* ---------- HUD loop ---------- */
setInterval(() => {
  const r = S.room; if (!r || $('#hud').hidden) { return; }
  const h = game.hud();
  $('#hud-speed').textContent = h.speed; $('#hud-lap').textContent = `${h.lap}/${h.laps}`; $('#hud-pos').textContent = ordinal(h.pos); $('#hud-timer').textContent = h.st >= 2 ? fmt(h.rt) : '0:00.0';
  const cd = $('#countdown');
  if (h.st === 1) { cd.hidden = false; cd.className = ''; cd.textContent = Math.max(1, Math.ceil(h.cd)); }
  else if (h.st === 2 && h.rt < 1.6) { cd.hidden = false; cd.className = 'go'; cd.textContent = 'GO!'; } else cd.hidden = true;
  if (S.solo && h.st === 3 && $('#result').hidden) showResults();
  for (let i = 0; i < 2; i++) { const p = r.players[i]; if (p) { const sp = $('#plate' + i + ' span'); if (sp) sp.textContent = p.connected ? `Lap ${Math.min(r.laps, game.view[i].lap + 1)}/${r.laps}` : 'Disconnected'; } }
}, 100);
