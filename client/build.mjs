// Bundles the client into client/dist (static files you can host anywhere).
//   SERVER_URL=wss://your-server.example.com npm run build
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), dist = path.join(here, 'dist');
fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist, { recursive: true });
await build({ entryPoints: [path.join(here, 'src/main.js')], bundle: true, minify: true, format: 'iife', target: ['chrome90', 'firefox90', 'safari15'], outfile: path.join(dist, 'app.js'), legalComments: 'none', logLevel: 'warning' });
for (const f of ['index.html', 'style.css']) fs.copyFileSync(path.join(here, f), path.join(dist, f));
let url = (process.env.SERVER_URL || '').trim().replace(/\/+$/, '');
if (/^https?:\/\//.test(url)) url = url.replace(/^http/, 'ws');           // accept https://host and convert to wss://host
if (url && !/^wss?:\/\//.test(url)) { console.error(`SERVER_URL must start with ws:// or wss:// (got "${url}")`); process.exit(1); }
fs.writeFileSync(path.join(dist, 'config.js'), `window.RACE_CONFIG = { serverUrl: ${JSON.stringify(url)} };\n`);
console.log(url ? `Client built. It will connect to ${url}` : 'Client built WITHOUT a server URL: it will connect to the host that serves it (same origin). For a static host set SERVER_URL=wss://your-server.');
