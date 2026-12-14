'use strict';

const COLORS = { radar: '#ff8a3d', abuseipdb: '#ff3b6b', feodo: '#b46bff', dshield: '#2ee6a6', blocklist: '#ffd23d' };
const SOURCE_NAMES = {
  radar: 'Cloudflare Radar', abuseipdb: 'AbuseIPDB', feodo: 'abuse.ch Feodo Tracker',
  dshield: 'SANS Internet Storm Center', blocklist: 'blocklist.de',
};
const REFRESH_MS = 2 * 60 * 1000;
const TICK_MS = 900;
const FEED_MAX = 40;

let events = [];
let queue = [];
let shown = 0;
let arcs = [];
let rings = [];

// ------------------------------------------------------------------ globe

const el = document.getElementById('globe');
const globe = new Globe(el)
  .globeImageUrl('/img/earth-night.jpg')
  .bumpImageUrl('/img/earth-topology.png')
  .backgroundImageUrl('/img/night-sky.png')
  .atmosphereColor('#3ee0ff')
  .atmosphereAltitude(0.18)
  // pins
  .pointLat((d) => d.from.lat)
  .pointLng((d) => d.from.lng)
  .pointColor((d) => COLORS[d.source])
  .pointAltitude((d) => (d.source === 'radar' ? 0.02 + Math.min(0.12, d.weight / 100) : 0.012))
  .pointRadius((d) => (d.source === 'radar' ? 0.35 : 0.22))
  .pointLabel((d) => tip(d))
  .onPointClick((d) => showDetails(d))
  .pointsTransitionDuration(0)
  // attack arcs
  .arcStartLat((d) => d.from.lat)
  .arcStartLng((d) => d.from.lng)
  .arcEndLat((d) => d.to.lat)
  .arcEndLng((d) => d.to.lng)
  .arcColor((d) => [hexA(COLORS[d.source], 0.15), COLORS[d.source]])
  .arcStroke(0.6)
  .arcDashLength(0.45)
  .arcDashGap(2)
  .arcDashInitialGap(1)
  .arcDashAnimateTime(1800)
  .arcAltitudeAutoScale(0.45)
  .arcsTransitionDuration(0)
  // impact rings
  .ringLat((d) => d.lat)
  .ringLng((d) => d.lng)
  .ringColor((d) => (t) => hexA(d.color, 1 - t))
  .ringMaxRadius(4)
  .ringPropagationSpeed(3)
  .ringRepeatPeriod(700);

globe.controls().autoRotate = true;
globe.controls().autoRotateSpeed = 0.35;
globe.pointOfView({ lat: 25, lng: 10, altitude: 2.3 });
el.addEventListener('pointerdown', () => { globe.controls().autoRotate = false; });

function resize() { globe.width(window.innerWidth).height(window.innerHeight); }
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- helpers

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function tip(d) {
  const where = d.to ? `${d.from.name} → ${d.to.name}` : d.from.name;
  return `<div class="globe-tip"><b>${esc(d.type)}</b><br>${esc(where)}</div>`;
}

function timeAgo(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------------------------------------------------------- details

const panel = document.getElementById('details');
document.getElementById('details-close').onclick = () => { panel.hidden = true; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') panel.hidden = true; });

function showDetails(d) {
  panel.style.setProperty('--c', COLORS[d.source]);
  document.getElementById('details-source').textContent = SOURCE_NAMES[d.source] || d.source;
  document.getElementById('details-title').textContent = d.to ? `${d.from.name} → ${d.to.name}` : d.type;
  const dl = document.getElementById('details-list');
  dl.replaceChildren();
  for (const [k, v] of Object.entries(d.details || {})) {
    if (v == null || v === '') continue;
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = /^\d{4}-\d\d-\d\d/.test(v) ? `${v} (${timeAgo(v)})` : v;
    dl.append(dt, dd);
  }
  const link = document.getElementById('details-link');
  if (d.link && /^https:\/\//.test(d.link)) { link.href = d.link; link.hidden = false; } else { link.hidden = true; }
  panel.hidden = false;
  globe.controls().autoRotate = false;
  globe.pointOfView({ lat: d.from.lat, lng: d.from.lng, altitude: 1.6 }, 1000);
}

// ------------------------------------------------------------------- feed

const feed = document.getElementById('feed');

function addToFeed(d) {
  const li = document.createElement('li');
  li.style.setProperty('--c', COLORS[d.source]);
  const dot = document.createElement('i');
  const title = document.createElement('b');
  title.textContent = d.type;
  const sub = document.createElement('span');
  const where = d.to ? `${d.from.name} → ${d.to.name}` : d.from.name;
  const ip = d.details && d.details['IP address'] ? ` · ${d.details['IP address']}` : '';
  sub.textContent = where + ip;
  li.append(dot, title, sub);
  li.onclick = () => showDetails(d);
  feed.prepend(li);
  while (feed.children.length > FEED_MAX) feed.lastChild.remove();
}

// -------------------------------------------------------------- animation

function nextEvent() {
  if (!events.length) return null;
  if (!queue.length) {
    // Radar routes are weighted by their share of attack traffic.
    const pool = [];
    for (const e of events) {
      const n = e.source === 'radar' ? Math.min(6, Math.ceil(e.weight)) : 1;
      for (let i = 0; i < n; i++) pool.push(e);
    }
    queue = shuffle(pool);
  }
  return queue.pop();
}

function tick() {
  const d = nextEvent();
  if (!d) return;
  shown++;
  document.getElementById('stat-shown').textContent = shown.toLocaleString();
  addToFeed(d);

  const color = COLORS[d.source];
  const now = Date.now();
  rings.push({ lat: d.from.lat, lng: d.from.lng, color, until: now + 2200 });
  if (d.to) {
    arcs.push({ ...d, until: now + 2600 });
    setTimeout(() => rings.push({ lat: d.to.lat, lng: d.to.lng, color, until: Date.now() + 1800 }), 1400);
  }
  prune();
}

function prune() {
  const now = Date.now();
  arcs = arcs.filter((a) => a.until > now);
  rings = rings.filter((r) => r.until > now);
  globe.arcsData(arcs).ringsData(rings);
}

setInterval(tick, TICK_MS);
setInterval(prune, 500);

// ------------------------------------------------------------------ data

async function load() {
  try {
    const res = await fetch('/api/events', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    events = data.events || [];
    queue = [];
    globe.pointsData(events);

    document.getElementById('demo-banner').hidden = !data.demo;
    document.getElementById('stat-total').textContent = events.length.toLocaleString();
    const countries = new Set(events.map((e) => e.from.code));
    document.getElementById('stat-countries').textContent = countries.size;
    for (const [k, v] of Object.entries(data.sources || {})) {
      const em = document.getElementById(`src-${k}`);
      if (em) em.textContent = v.count ? v.count.toLocaleString() : (v.ok ? '…' : 'offline');
    }
  } catch (err) {
    console.error('Could not load events', err);
  }
}

load();
setInterval(load, REFRESH_MS);
