// three.js is used only for our own day/night layer; the globe library
// keeps its own built-in copy.
import * as THREE from '/vendor/three/three.module.js';
import { sunPosition } from '/sun.mjs';

await new Promise((resolve, reject) => {
  const tag = document.createElement('script');
  tag.src = '/vendor/globe.gl.min.js';
  tag.onload = resolve;
  tag.onerror = reject;
  document.head.append(tag);
});

const COLORS = { radar: '#ff8a3d', abuseipdb: '#ff3b6b', feodo: '#b46bff', dshield: '#2ee6a6', blocklist: '#ffd23d' };
const SOURCE_NAMES = {
  radar: 'Cloudflare Radar', abuseipdb: 'AbuseIPDB', feodo: 'abuse.ch Feodo Tracker',
  dshield: 'SANS Internet Storm Center', blocklist: 'blocklist.de',
};
const REFRESH_MS = 2 * 60 * 1000;
const TICK_MS = 900;
// Most events shown in the live feed at once: 6 on desktop, 3 on phones.
const isPhone = window.matchMedia('(max-width: 760px)');
const feedMax = () => (isPhone.matches ? 3 : 6);

let events = [];
let pinSig = '';
let queue = [];
let shown = 0;
let arcs = [];
let rings = [];

// ------------------------------------------------------------------ globe

const el = document.getElementById('globe');
// NASA Blue Marble map tiles: more detail loads as you zoom in.
const NASA_TILES = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8';

const globe = new Globe(el)
  .globeImageUrl('/img/earth-day.jpg')
  .globeTileEngineUrl((x, y, l) => `${NASA_TILES}/${l}/${y}/${x}.jpeg`)
  .globeTileEngineMaxLevel(8)
  .backgroundImageUrl('/img/night-sky.png')
  .atmosphereColor('#3ee0ff')
  .atmosphereAltitude(0.18)
  // pins
  .pointLat((d) => d.from.lat)
  .pointLng((d) => d.from.lng)
  .pointColor((d) => COLORS[d.source])
  .pointAltitude(pinHeight)
  .pointRadius((d) => (d.source === 'radar' ? 0.18 : 0.11)) // pin width
  .pointResolution(6) // 6-sided sticks: look the same, half the work
  // Draw all pins as one object instead of ~1,000 separate ones. This is
  // the biggest speed-up on slower computers. Hover and click are handled
  // by pinAt() below, since merged pins can't detect the mouse themselves.
  .pointsMerge(true)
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
  .ringAltitude(0.006)
  .ringPropagationSpeed(3)
  .ringRepeatPeriod(700)
  .ringResolution(32);

// High-resolution screens can have 4x the pixels to draw. Past 1.5x the
// difference is hard to see, so cap it there.
globe.renderer().setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

function pinHeight(d) {
  return d.source === 'radar' ? 0.02 + Math.min(0.12, d.weight / 100) : 0.012;
}

globe.controls().autoRotate = true;
globe.controls().autoRotateSpeed = 0.35;
globe.pointOfView({ lat: 25, lng: 10, altitude: 2.3 });
el.addEventListener('pointerdown', () => { globe.controls().autoRotate = false; });

// ------------------------------------------------------- pin hover/click
// Find the pin under the mouse: project each pin's stick onto the screen
// and pick the closest one within a few pixels.

const PICK_PX = 10;
const pinTip = document.createElement('div');
pinTip.className = 'globe-tip pin-tip';
pinTip.hidden = true;
document.body.appendChild(pinTip);

function distToSegment(x, y, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len)) : 0;
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

function pinAt(x, y) {
  const cam = globe.camera().position;
  const r2 = globe.getGlobeRadius() ** 2;
  let best = null;
  let bestDist = PICK_PX;
  for (const d of events) {
    // Skip pins on the far side of the Earth.
    const p = globe.getCoords(d.from.lat, d.from.lng, 0);
    if (p.x * cam.x + p.y * cam.y + p.z * cam.z < r2) continue;
    const base = globe.getScreenCoords(d.from.lat, d.from.lng, 0);
    const top = globe.getScreenCoords(d.from.lat, d.from.lng, pinHeight(d));
    const dist = distToSegment(x, y, base, top);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

function localXY(e) {
  const box = el.getBoundingClientRect();
  return [e.clientX - box.left, e.clientY - box.top];
}

let hoverFrame = 0;
el.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    const d = e.buttons ? null : pinAt(...localXY(e));
    el.style.cursor = d ? 'pointer' : '';
    pinTip.hidden = !d;
    if (d) {
      pinTip.innerHTML = `<b>${esc(d.type)}</b><br>${esc(d.to ? `${d.from.name} → ${d.to.name}` : place(d.from))}`;
      pinTip.style.left = `${e.clientX + 14}px`;
      pinTip.style.top = `${e.clientY + 14}px`;
    }
  });
});
el.addEventListener('pointerleave', () => { pinTip.hidden = true; });

// A click is a press and release without dragging the globe.
let pressAt = null;
el.addEventListener('pointerdown', (e) => { pressAt = [e.clientX, e.clientY]; });
el.addEventListener('pointerup', (e) => {
  if (!pressAt || Math.hypot(e.clientX - pressAt[0], e.clientY - pressAt[1]) > 6) return;
  const d = pinAt(...localXY(e));
  if (d) showDetails(d);
});

// ------------------------------------------------------- day and night
// Works out where the sun is overhead right now, then darkens the other
// half of the Earth and shows its city lights.


const nightTexture = new THREE.TextureLoader().load('/img/earth-night.jpg');
nightTexture.generateMipmaps = false;
nightTexture.minFilter = THREE.LinearFilter;

const nightMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: {
    nightTexture: { value: nightTexture },
    sunDirection: { value: new THREE.Vector3(1, 0, 0) },
  },
  vertexShader: `
    varying vec3 vPos;
    void main() {
      vPos = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D nightTexture;
    uniform vec3 sunDirection;
    varying vec3 vPos;
    void main() {
      vec3 n = normalize(vPos);
      float lat = degrees(asin(clamp(n.y, -1.0, 1.0)));
      float lng = 90.0 - degrees(atan(n.z, n.x));
      vec2 uv = vec2(fract((lng + 180.0) / 360.0), (lat + 90.0) / 180.0);
      float sun = dot(n, sunDirection);
      float night = 1.0 - smoothstep(-0.12, 0.06, sun);
      vec3 lights = texture2D(nightTexture, uv).rgb * 1.3;
      gl_FragColor = vec4(lights, night * 0.93);
    }
  `,
});

// Kept a little above the map so the two never flicker against each other.
const nightLayer = new THREE.Mesh(
  new THREE.SphereGeometry(globe.getGlobeRadius() * 1.004, 160, 80),
  nightMaterial,
);
globe.scene().add(nightLayer);

// A complete Earth image just under the NASA map squares, so while sharper
// squares load you see the Earth rather than gaps into space.
const dayTexture = new THREE.TextureLoader().load('/img/earth-blue-marble.jpg');
dayTexture.generateMipmaps = false;
dayTexture.minFilter = THREE.LinearFilter;
const baseLayer = new THREE.Mesh(
  new THREE.SphereGeometry(globe.getGlobeRadius() * 0.997, 160, 80),
  new THREE.ShaderMaterial({
    uniforms: { dayTexture: { value: dayTexture } },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D dayTexture;
      varying vec3 vPos;
      void main() {
        vec3 n = normalize(vPos);
        float lat = degrees(asin(clamp(n.y, -1.0, 1.0)));
        float lng = 90.0 - degrees(atan(n.z, n.x));
        vec2 uv = vec2(fract((lng + 180.0) / 360.0), (lat + 90.0) / 180.0);
        gl_FragColor = vec4(texture2D(dayTexture, uv).rgb * 0.9, 1.0);
      }
    `,
  }),
);
globe.scene().add(baseLayer);

const clock = document.getElementById('clock');
function updateSun() {
  const now = new Date();
  const s = sunPosition(now);
  const p = globe.getCoords(s.lat, s.lng, 0);
  nightMaterial.uniforms.sunDirection.value.set(p.x, p.y, p.z).normalize();
  clock.textContent = `(${now.toISOString().slice(11, 16)} UTC)`;
}
updateSun();
setInterval(updateSun, 30 * 1000);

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

// "Santa Clara, United States", or just the country if the city isn't known.
function place(p) {
  return p.city && p.city !== p.name ? `${p.city}, ${p.name}` : p.name;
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
const feedPanel = document.getElementById('feed-panel');
const feedToggle = document.getElementById('feed-toggle');

// The live feed can be folded down to just the latest attack. On phones it
// starts folded, to keep the globe clear.
function setFeedOpen(open) {
  feedPanel.classList.toggle('collapsed', !open);
  feedToggle.setAttribute('aria-expanded', String(open));
}
feedToggle.onclick = () => setFeedOpen(feedPanel.classList.contains('collapsed'));
setFeedOpen(!isPhone.matches);

function addToFeed(d) {
  const li = document.createElement('li');
  li.style.setProperty('--c', COLORS[d.source]);
  const dot = document.createElement('i');
  const title = document.createElement('b');
  title.textContent = d.type;
  const sub = document.createElement('span');
  const where = d.to ? `${d.from.name} → ${d.to.name}` : place(d.from);
  const ip = d.details && d.details['IP address'] ? ` · ${d.details['IP address']}` : '';
  sub.textContent = where + ip;
  li.append(dot, title, sub);
  li.onclick = () => showDetails(d);
  feed.prepend(li);
  while (feed.children.length > feedMax()) feed.lastChild.remove();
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
    setTimeout(() => {
      rings.push({ lat: d.to.lat, lng: d.to.lng, color, until: Date.now() + 1800 });
      globe.ringsData(rings);
    }, 1400);
    globe.arcsData(arcs);
  }
  globe.ringsData(rings);
}

// Remove finished arcs and rings, and only redraw if something was removed.
function prune() {
  const now = Date.now();
  const a = arcs.filter((x) => x.until > now);
  const r = rings.filter((x) => x.until > now);
  if (a.length !== arcs.length) globe.arcsData((arcs = a));
  if (r.length !== rings.length) globe.ringsData((rings = r));
}

setInterval(tick, TICK_MS);
setInterval(prune, 500);

// --------------------------------------------------------------- insights

// Attack categories, with a plain-English explanation shown on request.
const CATEGORIES = [
  { id: 'ddos', name: 'DDoS attacks', color: '#ff8a3d',
    test: /ddos|layer 7|layer 3|ping of death/i,
    info: 'Floods a website or network with junk traffic from many machines at once, to slow it down or knock it offline.' },
  { id: 'ssh', name: 'SSH brute-force', color: '#ff3b6b',
    test: /ssh/i,
    info: 'Bots guessing usernames and passwords, thousands of times a minute, to break into servers through SSH, the remote-login tool that administrators use.' },
  { id: 'login', name: 'Password guessing', color: '#ff5f8f',
    test: /brute|login|ftp|imap/i,
    info: 'Automated password guessing against login pages, email accounts (IMAP/POP3) and file-transfer (FTP) accounts.' },
  { id: 'scan', name: 'Port scanning', color: '#2ee6a6',
    test: /scan/i,
    info: 'Probing internet-connected machines for open "doors" (running services) to attack later. Usually the first step of a break-in.' },
  { id: 'web', name: 'Website attacks', color: '#ffd23d',
    test: /web server|web app|sql/i,
    info: 'Attempts to exploit weaknesses in websites, such as SQL injection (tricking a site\'s database) or attacking outdated website software.' },
  { id: 'botnet', name: 'Botnet command servers', color: '#b46bff',
    test: /botnet|c2/i,
    info: 'Computers that control networks of infected machines (botnets), sending them orders to steal data, send spam or spread malware.' },
  { id: 'mail', name: 'Email attacks & spam', color: '#ffb03d',
    test: /mail|spam/i,
    info: 'Servers sending spam or attacking mail servers, often to spread phishing emails or malware.' },
  { id: 'voip', name: 'Phone system (VoIP) attacks', color: '#3ee0ff',
    test: /voip|sip/i,
    info: 'Attacks on internet phone systems, usually to make fraudulent calls at the victim\'s expense.' },
  { id: 'bot', name: 'Bad bots', color: '#c9a7ff',
    test: /bot/i,
    info: 'Automated programs that scrape websites, post spam comments or search for vulnerable pages to attack.' },
  { id: 'hack', name: 'Hacking & hijacked devices', color: '#ff7a7a',
    test: /hack|exploit|iot|malicious/i,
    info: 'Addresses reported for break-in attempts, or devices (including smart home gadgets) that were hacked themselves and now attack others.' },
  { id: 'fraud', name: 'Phishing & fraud', color: '#ffe08a',
    test: /phish|fraud|spoof|dns/i,
    info: 'Fake sites, messages or tricks designed to steal passwords, money or personal details.' },
  { id: 'other', name: 'Other malicious activity', color: '#8193b8',
    test: /./,
    info: 'Other harmful activity reported by security researchers that doesn\'t fit the groups above.' },
];

function categoryOf(e) {
  return CATEGORIES.find((c) => c.test.test(e.type)) || CATEGORIES[CATEGORIES.length - 1];
}

function flyTo(lat, lng) {
  globe.controls().autoRotate = false;
  globe.pointOfView({ lat, lng, altitude: 1.4 }, 1200);
}

// Ranked list with bars. Shows 5, with "Show more" for the next 5.
function renderRanks(id, rows, format, color) {
  const list = document.getElementById(id);
  const more = document.querySelector(`.more[data-list="${id}"]`);
  list.replaceChildren();
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Waiting for data…';
    list.append(li);
    more.hidden = true;
    return;
  }
  const max = rows[0].value || 1;
  rows.slice(0, 10).forEach((r, i) => {
    const li = document.createElement('li');
    if (i >= 5) li.className = 'extra';
    const name = document.createElement('span');
    name.textContent = r.name;
    const val = document.createElement('b');
    val.textContent = format(r.value);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    fill.style.setProperty('--w', `${Math.max(3, (r.value / max) * 100)}%`);
    fill.style.setProperty('--c', color);
    bar.append(fill);
    li.append(name, val, bar);
    li.title = `Show ${r.name} on the globe`;
    li.onclick = () => flyTo(r.lat, r.lng);
    list.append(li);
  });
  more.hidden = rows.length <= 5;
}

document.querySelectorAll('.more').forEach((btn) => {
  btn.onclick = () => {
    const list = document.getElementById(btn.dataset.list);
    const open = list.classList.toggle('expanded');
    btn.textContent = open ? 'Show less' : 'Show more';
  };
});

function groupBy(items, key) {
  const m = new Map();
  for (const it of items) {
    const k = key(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(it);
  }
  return m;
}

function renderInsights() {
  // Top attacking countries: attacking IP addresses on the map, per country.
  const ipEvents = events.filter((e) => e.source !== 'radar');
  const attackers = [...groupBy(ipEvents, (e) => e.from.code)].map(([, list]) => ({
    name: list[0].from.name,
    value: list.length,
    lat: list[0].from.lat,
    lng: list[0].from.lng,
  })).sort((a, b) => b.value - a.value);
  renderRanks('top-attackers', attackers, (v) => v.toLocaleString(), COLORS.abuseipdb);

  // Most attacked countries: share of DDoS attack traffic aimed at them
  // (Cloudflare's application and network layers averaged).
  const radar = events.filter((e) => e.source === 'radar' && e.to);
  const layers = new Set(radar.map((e) => e.type)).size || 1;
  const targets = [...groupBy(radar, (e) => e.to.code)].map(([, list]) => ({
    name: list[0].to.name,
    value: list.reduce((sum, e) => sum + (e.share ?? e.weight), 0) / layers,
    lat: list[0].to.lat,
    lng: list[0].to.lng,
  })).sort((a, b) => b.value - a.value);
  renderRanks('top-targets', targets, (v) => `${v.toFixed(1)}%`, COLORS.radar);

  // Attack types, with an optional explanation for each.
  const counts = new Map();
  for (const e of events) {
    const c = categoryOf(e);
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const list = document.getElementById('attack-types');
  const openIds = new Set([...list.querySelectorAll('[aria-expanded="true"]')].map((b) => b.dataset.id));
  list.replaceChildren();
  [...counts].sort((a, b) => b[1] - a[1]).forEach(([c, n]) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'row';
    row.style.setProperty('--c', c.color);
    const dot = document.createElement('i');
    const name = document.createElement('span');
    name.textContent = c.name;
    const count = document.createElement('b');
    count.textContent = n.toLocaleString();
    const btn = document.createElement('button');
    btn.className = 'info';
    btn.textContent = 'i';
    btn.dataset.id = c.id;
    btn.setAttribute('aria-label', `What is ${c.name}?`);
    const text = document.createElement('p');
    text.textContent = c.info;
    const open = openIds.has(c.id);
    text.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.onclick = () => {
      const show = text.hidden;
      text.hidden = !show;
      btn.setAttribute('aria-expanded', String(show));
    };
    row.append(dot, name, count, btn);
    li.append(row, text);
    list.append(li);
  });
}

// On phones, start with the sections folded to keep the screen clear.
if (window.matchMedia('(max-width: 760px)').matches) {
  document.querySelectorAll('.section').forEach((d) => { d.open = false; });
}

// ------------------------------------------------------------------ data

async function load() {
  try {
    const res = await fetch('/api/events', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    // Only rebuild the pins when the data actually changed.
    const next = data.events || [];
    const sig = next.map((e) => e.id).join('|');
    if (sig !== pinSig) {
      pinSig = sig;
      events = next;
      queue = [];
      globe.pointsData(events);
      renderInsights();
    }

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
