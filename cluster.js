// Küp Dünya – çok sunuculu yapı (Aşama 2)
// İşçi sunucular koordinatöre kendini tanıtır ve 30 sn'de bir yük bildirir (oyuncu sayısı, RAM).
// Koordinatör numara verir ve durum sayfası gösterir: /cluster
// Roller otomatik: RENDER_EXTERNAL_URL == cluster.json'daki koordinatör ise "coord", başka bir Render adresiyse "worker",
// yerel çalışırken "solo" (hiçbir şey değişmez).
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path');

let CFG = {};
try { CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'cluster.json'), 'utf8')); } catch (e) {}
const norm = u => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
const COORD = norm(process.env.KUP_COORD || CFG.coordinator);
const SELF = norm(process.env.RENDER_EXTERNAL_URL);
const KEY = process.env.KUP_CLUSTER_KEY || '';   // doluysa işçiler bu anahtarı göndermek zorunda
const ROLE = !COORD || !SELF ? 'solo' : (SELF === COORD ? 'coord' : 'worker');
const HB_MS = 30000, STALE_MS = 100000, RAM_MB = +process.env.KUP_RAM_MB || 512;

const W = new Map();   // adres -> işçi kaydı (RAM'de; koordinatör uyuyup kalkarsa işçiler kendini yeniden bildirir)
let NEXT = 1;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function record(b) {
  const url = norm(b && b.url);
  if (!/^https?:\/\/[a-z0-9.:-]{4,100}$/.test(url) || url === COORD) return null;
  let w = W.get(url);
  if (!w) { if (W.size >= 200) return null; w = { url, no: NEXT++, first: Date.now() }; W.set(url, w); }
  w.name = String(b.name || '').slice(0, 40);
  w.seen = Date.now();
  w.rss = Math.max(0, +b.rss || 0);
  w.players = Math.max(0, b.players | 0);
  w.rooms = Math.max(0, b.rooms | 0);
  w.servers = Math.max(0, b.servers | 0);
  return w;
}

function status(getStats) {
  const now = Date.now(), list = [];
  const me = getStats();
  list.push({ no: 0, name: 'koordinatör', url: SELF, up: true, players: me.players, rooms: me.rooms, servers: me.servers, mb: Math.round(me.rss / 1048576) });
  for (const w of [...W.values()].sort((a, b) => a.no - b.no)) {
    list.push({ no: w.no, name: w.name, url: w.url, up: now - w.seen < STALE_MS, ago: Math.round((now - w.seen) / 1000),
      players: w.players, rooms: w.rooms, servers: w.servers, mb: Math.round(w.rss / 1048576) });
  }
  const up = list.filter(x => x.up);
  return { ram: RAM_MB, workers: list.length - 1, up: up.length - 1, players: up.reduce((a, x) => a + x.players, 0), list };
}

function page(st) {
  const rows = st.list.map(x => '<tr class="' + (x.up ? 'u' : 'd') + '"><td>' + (x.no ? '#' + x.no : 'K') + '</td><td><a href="' + esc(x.url) + '">' + esc(x.name || x.url.replace(/^https?:\/\//, '')) +
    '</a></td><td>' + x.players + '</td><td>' + x.mb + '/' + st.ram + '</td><td>' + (x.up ? 'açık' : 'yok') + '</td></tr>').join('');
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>Küp Dünya – Sunucular</title>' +
    '<style>body{font:15px system-ui;margin:16px;background:#111;color:#eee}table{width:100%;border-collapse:collapse}td,th{padding:8px 6px;border-bottom:1px solid #333;text-align:left}a{color:#8cf}.u td:last-child{color:#6d6}.d{opacity:.5}.d td:last-child{color:#f77}</style>' +
    '<h3>Sunucular: ' + st.up + '/' + st.workers + ' işçi açık · ' + st.players + ' oyuncu</h3><table><tr><th>No</th><th>Ad</th><th>Oyuncu</th><th>RAM MB</th><th>Durum</th></tr>' + rows + '</table>';
}

/* İstekleri karşılar; işlediyse true döner. */
function handle(req, res, u, getStats) {
  if (u === '/cluster/hb' && req.method === 'POST') {
    if (ROLE !== 'coord') { res.writeHead(404); res.end('404'); return true; }
    if (KEY && req.headers['x-kup-key'] !== KEY) { res.writeHead(403); res.end('anahtar'); return true; }
    let body = '', big = false;
    req.on('data', d => { if ((body += d).length > 4096) { big = true; req.destroy(); } });
    req.on('end', () => {
      if (big) return;
      let b; try { b = JSON.parse(body); } catch (e) { res.writeHead(400); return res.end('bad'); }
      const w = record(b);
      if (!w) { res.writeHead(400); return res.end('bad'); }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, no: w.no }));
    });
    return true;
  }
  if (u === '/cluster/status' || u === '/cluster') {
    if (ROLE !== 'coord') { res.writeHead(404); res.end('Bu sadece koordinatörde var: ' + COORD); return true; }
    const st = status(getStats);
    if (u === '/cluster/status') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(st)); }
    else { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(page(st)); }
    return true;
  }
  return false;
}

function beat(getStats) {
  const body = JSON.stringify(Object.assign({ url: SELF, name: process.env.RENDER_SERVICE_NAME || '' }, getStats()));
  let url; try { url = new URL(COORD + '/cluster/hb'); } catch (e) { return; }
  const r = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', timeout: 15000,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-kup-key': KEY } }, res => res.resume());
  r.on('error', () => {}); r.on('timeout', () => r.destroy());
  r.end(body);
}

function init(getStats) {
  console.log('Küp rolü: ' + ROLE + (ROLE === 'worker' ? ' (koordinatör ' + COORD + ')' : ''));
  if (ROLE !== 'worker') return;
  setTimeout(() => beat(getStats), 3000);
  setInterval(() => beat(getStats), HB_MS).unref();
}

module.exports = { init, handle, ROLE };
