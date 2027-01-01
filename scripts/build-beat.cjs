const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'renderer', 'beat');
const read = name => fs.readFileSync(path.join(source, name), 'utf8');
const files = JSON.parse(read('asset-files.json'));
const layout = JSON.parse(read('layout.json'));
const assets = Object.fromEntries(files.map(name => [
  name, 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'assets', 'parts', name)).toString('base64')
]));
const data = 'const LAYOUT=' + JSON.stringify(layout) + ';const ASSETS=' + JSON.stringify(assets) + ';';
let html = read('shell.html')
  .replace('/* ASSETS */', () => data)
  .replace('/* STRUCTURE */', () => read('structure.mjs'))
  .replace('/* LIVE */', () => read('live.mjs'))
  .replace('/* ENGINE */', () => read('behavior.mjs'))
  .replace('/* APP */', () => read('app.js'));
// Both inline scripts are generated from repository-owned sources. Hash them so
// the same single HTML can be opened from disk or the local analysis server.
const hashes = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map(([, code]) => "'sha256-" + crypto.createHash('sha256').update(code).digest('base64') + "'");
if (hashes.length !== 2 || /\/\* (ASSETS|STRUCTURE|LIVE|ENGINE|APP) \*\//.test(html)) {
  throw new Error('Incomplete Beat Mascot HTML build');
}
const csp = [
  "default-src 'none'", "base-uri 'none'", "object-src 'none'",
  "script-src 'self' blob: " + hashes.join(' '),
  "worker-src 'self' blob:", "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' blob: data:",
  "connect-src 'self' blob: data:", "font-src 'self' data:"
].join('; ');
html = html.replace('<title>', '<meta http-equiv="Content-Security-Policy" content="' + csp + '">\n<title>');
const out = path.join(root, 'renderer', 'dist', 'desktop-beat-mascot-prototype.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(out, Buffer.byteLength(html), 'bytes');
