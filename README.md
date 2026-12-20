# Supercar Duel – 2-player online 3D racing

Race a friend in real time, in the browser. One player creates a room and shares a 5-letter code; the other joins with it.
Built with **Three.js** (3D) and **Node.js + WebSockets** (server-authoritative multiplayer).

* Exactly **2 players per room** – a third person is refused ("room full").
* **Play Online** (matches you with another waiting player), **Create Room** / **Join Room** (share a code or invite link).
* Lobby with connection status, car colour choice, Ready buttons; the room creator starts the race when both are ready.
* Countdown → 3 laps → winner screen → rematch. Speed, lap counter and race position on screen.
* The **server runs the physics of both cars**; browsers only send keyboard input. Disconnected players get 20 s to come back automatically, otherwise the opponent wins.

Controls: **W / ↑** accelerate · **S / ↓** brake · **A / ←** left · **D / →** right.

```
client/    website (Three.js)  ->  built into client/dist (static files)
server/    Node.js WebSocket game server (also serves client/dist if present)
shared/    track + car physics used by the server (and the client for rendering the track)
tests/     automated tests (network test + two-real-browsers test)
```

## Run it on your computer

Requires Node.js 18+.

```bash
npm install
npm run build        # builds the website into client/dist
npm start            # server + website on http://localhost:8080
```

Open <http://localhost:8080> in two browser windows (or on two computers in the same network using your PC's LAN IP, e.g. `http://192.168.1.20:8080`), create a room in one and join in the other.

## Deploy online (so a friend on another network can play)

WebSockets need a host that keeps a Node process running (not a "serverless function" platform).

### Option A – one service (simplest, recommended)

The server also serves the website, so the page automatically connects to the same address. Nothing to configure.

**Render.com** (has a free tier):
1. Push this project to GitHub.
2. Render → *New* → *Blueprint* → pick the repo (it reads `render.yaml`) – or *New Web Service* with build command `npm ci && npm run build` and start command `npm start`.
3. When it is live, open `https://<your-service>.onrender.com` and share that URL.

Other hosts that run a Node process or Docker container work the same way (Railway, Fly.io, a VPS…). A `Dockerfile` is included.
HTTPS is provided by the host; the browser then uses secure WebSockets (`wss://`) automatically.

> Free tiers sleep after inactivity: the first visit can take ~30–60 s to wake the server.

### Option B – website and server on different hosts

1. Deploy the **server** (as above – it works fine without the website files). Note its URL, e.g. `https://duel-server.onrender.com`.
2. Build/deploy the **client** on a static host with the environment variable **`SERVER_URL=wss://duel-server.onrender.com`**:
   * **Netlify**: connect the repo (settings in `netlify.toml`), add the env var `SERVER_URL`.
   * **Vercel**: connect the repo (`vercel.json`), add `SERVER_URL`.
   * **GitHub Pages**: set a repository *variable* `SERVER_URL` and enable Pages → "GitHub Actions" (workflow in `.github/workflows/pages.yml`).
3. Optional hardening on the server: `ALLOWED_ORIGINS=https://your-site.netlify.app`.

The build step writes `SERVER_URL` into `client/dist/config.js`. If the website is on https, `SERVER_URL` **must** be `wss://` (browsers block `ws://` from https pages).

### Configuration (environment variables)

| Variable | Where | Meaning |
|---|---|---|
| `PORT` | server | Port to listen on (hosts usually set it) – default 8080 |
| `LAPS` | server | Laps per race – default 3 |
| `ALLOWED_ORIGINS` | server | Comma-separated website origins allowed to connect (default: any) |
| `RECONNECT_GRACE` | server | Seconds a dropped player has to return mid-race – default 20 |
| `MAX_ROOMS` | server | Safety limit – default 200 |
| `SERVER_URL` | client build | `wss://…` address of the game server (Option B) |

`GET /health` returns `{ok:true,…}` for uptime monitors.

## Tests

```bash
npm test                         # starts the real server; 26 checks over real WebSockets
pip install playwright && playwright install chromium
python3 tests/two-browsers.py    # two (+1 refused) real browsers: create/join, lobby, race, winner, rematch, disconnect
```

## Known limitations

* Cars are simulated on the server and shown with ~0.1 s interpolation. There is no client-side prediction yet, so steering feels slightly delayed on slow connections (roughly your ping + 0.1 s).
* One circuit, one car model (six colours), no sound.
* Rooms live in server memory: restarting the server ends all rooms.
* Free hosting tiers may sleep and have limited CPU; a busy shared CPU can make races stutter.
