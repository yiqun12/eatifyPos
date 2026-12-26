// Use CRA's emitted filenames, including large bundles. Never cache API responses.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const seatAssets = require('./pos-assets.cjs');
const dir = process.env.BUILD_PATH || 'build';
const read = name => fs.readFileSync(path.join(dir, name));
const {files} = JSON.parse(read('asset-manifest.json'));
const assets = Object.values(files)
  .filter(name => !/\.map$/.test(name))
  .map(name => new URL(name, 'https://pos.invalid/').pathname);
// CRA can emit both CSS and JS variants of the same file and list only one.
const media = fs.readdirSync(path.join(dir, 'static/media'), {withFileTypes: true})
  .filter(entry => entry.isFile() && !entry.name.endsWith('.map'))
  .map(entry => '/static/media/' + entry.name);
const urls = new Set(['/index.html', '/seat.html', '/favicon.ico',
  '/android-chrome-192x192.png', '/android-chrome-512x512.png', ...seatAssets, ...assets, ...media]);
const hash = bytes => createHash('sha256').update(bytes).digest('base64');
const integrity = Object.fromEntries([...urls].map(url => [url, 'sha256-' + hash(read(url))]));
const worker = fs.readFileSync('public/service-worker.js', 'utf8');
const version = hash(worker + JSON.stringify(integrity));
const config = JSON.stringify({version, integrity});
fs.writeFileSync(path.join(dir, 'service-worker.js'), 'self.POS_BUILD = ' + config + ';\n' + worker);
console.log('Offline POS assets:', urls.size);
