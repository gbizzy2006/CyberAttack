'use strict';

// Global Cyber Threat: collects recent attack activity from public threat
// feeds and serves it, together with the 3D globe page, from one place.

const path = require('path');
const express = require('express');
const countries = require('world-countries');
const maxmind = require('maxmind');
const cache = require('./lib/cache');

const PORT = process.env.PORT || 3000;
// Tolerate common paste mistakes: spaces, quotes, or a leading "Bearer ".
const CF_RADAR_TOKEN = (process.env.CF_RADAR_TOKEN || '')
  .trim()
  .replace(/^["']|["']$/g, '')
  .replace(/^Bearer\s+/i, '')
  .trim();
const ABUSEIPDB_KEY = (process.env.ABUSEIPDB_KEY || '').trim();
const DEMO = process.env.DEMO === '1';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// ---------------------------------------------------------------- countries

const COUNTRY = {};
for (const c of countries) {
  if (c.cca2 && Array.isArray(c.latlng) && c.latlng.length === 2) {
    COUNTRY[c.cca2.toUpperCase()] = {
      name: c.name.common,
      lat: c.latlng[0],
      lng: c.latlng[1],
      area: c.area || 1000,
    };
  }
}

// Small, stable offset so pins in one country don't sit on top of each
// other and don't jump around between refreshes.
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function locate(code, seed) {
  const c = COUNTRY[String(code || '').toUpperCase()];
  if (!c) return null;
  const h = hash(String(seed));
  const spread = Math.min(6, Math.max(0.3, Math.sqrt(c.area) / 250));
  const dLat = (((h & 0xffff) / 0xffff) - 0.5) * spread;
  const dLng = ((((h >>> 16) & 0xffff) / 0xffff) - 0.5) * spread * 1.4;
  return {
    code: code.toUpperCase(),
    name: c.name,
    lat: Math.max(-85, Math.min(85, c.lat + dLat)),
    lng: c.lng + dLng,
  };
}

// ------------------------------------------------------ IP -> location
// City-level: DB-IP "IP to City Lite" (CC BY 4.0), bundled with the app.
// Fallback for addresses it doesn't know: ip-location-db's public-domain
// country database. No limits, nothing sent to outside services.

const dbDir = (pkg) => path.dirname(require.resolve(`${pkg}/package.json`));
let cityDb = null;
let countryDb = null;

async function loadIpDatabases() {
  [cityDb, countryDb] = await Promise.all([
    maxmind.open(path.join(dbDir('@ip-location-db/dbip-city-mmdb'), 'dbip-city-ipv4.mmdb')),
    maxmind.open(path.join(dbDir('@ip-location-db/geo-whois-asn-country-mmdb'), 'geo-whois-asn-country.mmdb')),
  ]);
}

function dbGet(db, ip) {
  try {
    return db && ip ? db.get(ip) : null;
  } catch {
    return null; // not a valid address for this database
  }
}

// "San Jose (North San Jose)" -> "San Jose"
const tidyCity = (c) => String(c || '').replace(/\s*\(.*\)\s*$/, '').trim();

// Where an attacking IP address is. Falls back to the feed's own country,
// then to the middle of the country, if the city isn't known.
function placeIP(ip, hintCode) {
  const r = dbGet(cityDb, ip);
  const code = String((r && r.country_code) || hintCode || (dbGet(countryDb, ip) || {}).country_code || '').toUpperCase();
  const country = COUNTRY[code];
  if (r && country && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)) {
    // Tiny offset so many attackers in one city don't hide each other.
    const h = hash(ip);
    return {
      code,
      name: country.name,
      city: tidyCity(r.city) || null,
      region: r.state1 || null,
      lat: r.latitude + (((h & 0xffff) / 0xffff) - 0.5) * 0.25,
      lng: r.longitude + ((((h >>> 16) & 0xffff) / 0xffff) - 0.5) * 0.25,
    };
  }
  return locate(code, ip);
}

// Location rows for the pin's details panel.
function placeDetails(from) {
  const d = {};
  if (from.city) d.City = from.city;
  if (from.region && from.region !== from.city) d.Region = from.region;
  d.Country = from.name;
  if (!from.city) d.Location = 'Approximate (country only)';
  return d;
}

// --------------------------------------------------------------- data store

const store = {
  radar: { events: [], updated: null, error: null },
  abuseipdb: { events: [], updated: null, error: null },
  feodo: { events: [], updated: null, error: null },
  dshield: { events: [], updated: null, error: null },
  blocklist: { events: [], updated: null, error: null },
};

async function getJSON(url, headers = {}) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'cyber-global-threat/1.0', ...headers },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function refresh(name, fn) {
  try {
    const events = await fn();
    store[name].events = events;
    store[name].updated = new Date().toISOString();
    store[name].error = null;
    console.log(`[${name}] ${events.length} events`);
  } catch (err) {
    store[name].error = err.message;
    console.error(`[${name}] ${err.message}`);
  }
}

// ------------------------------------------------------- Cloudflare Radar

const RADAR = 'https://api.cloudflare.com/client/v4/radar';

// Window for each request: the last hour, or the last 24 hours as a fallback.
function radarWindow(hourly) {
  if (!hourly) return 'dateRange=1d';
  const end = new Date(Math.floor(Date.now() / MIN) * MIN);
  const start = new Date(end.getTime() - HOUR);
  return `dateStart=${start.toISOString().replace(/\.\d{3}Z$/, 'Z')}&dateEnd=${end.toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
}

async function radarPairs(layer, hourly) {
  const url = `${RADAR}/attacks/${layer}/top/attacks?${radarWindow(hourly)}&limit=40&limitPerLocation=4&format=json`;
  const json = await getJSON(url, { Authorization: `Bearer ${CF_RADAR_TOKEN}` });
  const rows = (json.result && (json.result.top_0 || json.result.top)) || [];
  return rows.map((r) => ({
    from: r.originCountryAlpha2,
    to: r.targetCountryAlpha2,
    share: Number(r.value),
  }));
}

// Ask Cloudflare why a token was refused, and log the answer (never the token).
async function diagnoseRadarToken() {
  const shape = `length ${CF_RADAR_TOKEN.length}, ` +
    (/^[A-Za-z0-9_\-]+$/.test(CF_RADAR_TOKEN) ? 'characters look normal' : 'contains unexpected characters');
  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {
      headers: { Authorization: `Bearer ${CF_RADAR_TOKEN}` },
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    const status = body.result && body.result.status;
    const msgs = (body.errors || []).map((e) => `${e.code} ${e.message}`).join('; ');
    console.error(`[radar] token check: ${shape}; verify HTTP ${res.status}` +
      (status ? `, token status "${status}"` : '') + (msgs ? `, errors: ${msgs}` : ''));
  } catch (err) {
    console.error(`[radar] token check failed: ${err.message} (${shape})`);
  }
}

let radarDiagnosed = false;

async function fetchRadar() {
  if (!CF_RADAR_TOKEN) throw new Error('CF_RADAR_TOKEN is not set');
  try {
    return await fetchRadarLayers();
  } catch (err) {
    if (/HTTP 40[13]/.test(err.message) && !radarDiagnosed) {
      radarDiagnosed = true;
      await diagnoseRadarToken();
    }
    throw err;
  }
}

async function fetchRadarLayers() {
  const events = [];
  const layers = [
    ['layer7', 'DDoS / web attack (Layer 7)', 'HTTP requests mitigated by Cloudflare as attacks'],
    ['layer3', 'Network DDoS (Layer 3/4)', 'Network-layer DDoS traffic seen by Cloudflare'],
  ];
  for (const [layer, type, desc] of layers) {
    // Last hour if Cloudflare has it; network-layer data can lag, so fall
    // back to the last 24 hours for that layer alone.
    let pairs = [];
    let hourly = true;
    try {
      pairs = await radarPairs(layer, true);
    } catch (err) {
      if (/HTTP 40[13]/.test(err.message)) throw err;
      console.error(`[radar] ${layer} last hour: ${err.message}`);
    }
    if (!pairs.length) {
      hourly = false;
      try {
        pairs = await radarPairs(layer, false);
      } catch (err) {
        // Keep the other layer if one of them fails.
        console.error(`[radar] ${layer}: ${err.message}`);
        if (layer === 'layer7') throw err;
        continue;
      }
    }
    for (const p of pairs) {
      const from = locate(p.from, `radar-${layer}-${p.from}-${p.to}`);
      const to = locate(p.to, `radar-to-${p.to}`);
      if (!from || !to) continue;
      events.push({
        id: `radar-${layer}-${p.from}-${p.to}`,
        source: 'radar',
        type,
        weight: Math.max(0.5, p.share),
        share: p.share,
        from,
        to,
        time: new Date().toISOString(),
        details: {
          'Attack type': type,
          'Origin country': from.name,
          'Target country': to.name,
          'Share of global attack traffic': `${p.share.toFixed(2)}%`,
          'Time window': hourly ? 'Last hour' : 'Last 24 hours',
          'What this means': desc,
          Source: 'Cloudflare Radar',
        },
      });
    }
  }
  return events;
}

// ----------------------------------------------------------------- AbuseIPDB

const ABUSE_CATEGORIES = {
  1: 'DNS Compromise', 2: 'DNS Poisoning', 3: 'Fraud Orders', 4: 'DDoS Attack',
  5: 'FTP Brute-Force', 6: 'Ping of Death', 7: 'Phishing', 8: 'Fraud VoIP',
  9: 'Open Proxy', 10: 'Web Spam', 11: 'Email Spam', 12: 'Blog Spam',
  13: 'VPN IP', 14: 'Port Scan', 15: 'Hacking', 16: 'SQL Injection',
  17: 'Spoofing', 18: 'Brute-Force', 19: 'Bad Web Bot', 20: 'Exploited Host',
  21: 'Web App Attack', 22: 'SSH', 23: 'IoT Targeted',
};

const ABUSE = 'https://api.abuseipdb.com/api/v2';
// Free plan: 5 blacklist downloads and 1,000 IP checks per day.
const ABUSE_LIST_SIZE = 400;
const ABUSE_DETAIL_COUNT = 120;
const abuseDetails = new Map();

async function fetchAbuse() {
  if (!ABUSEIPDB_KEY) throw new Error('ABUSEIPDB_KEY is not set');
  const headers = { Key: ABUSEIPDB_KEY };
  const list = await getJSON(`${ABUSE}/blacklist?confidenceMinimum=90&limit=${ABUSE_LIST_SIZE}`, headers);
  const rows = (list.data || []).filter((r) => r.countryCode);

  // Most recently reported first, then look up details for the top ones.
  rows.sort((a, b) => String(b.lastReportedAt).localeCompare(String(a.lastReportedAt)));
  abuseDetails.clear();
  for (const r of rows.slice(0, ABUSE_DETAIL_COUNT)) {
    try {
      const info = await getJSON(
        `${ABUSE}/check?ipAddress=${encodeURIComponent(r.ipAddress)}&maxAgeInDays=30&verbose`,
        headers,
      );
      abuseDetails.set(r.ipAddress, info.data || {});
    } catch (err) {
      if (/HTTP 429/.test(err.message)) break; // daily limit reached
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }

  return rows.map((r) => {
    const from = placeIP(r.ipAddress, r.countryCode);
    if (!from) return null;
    const d = abuseDetails.get(r.ipAddress) || {};
    const counts = {};
    for (const rep of (d.reports || []).slice(0, 200)) {
      for (const c of rep.categories || []) counts[c] = (counts[c] || 0) + 1;
    }
    const cats = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([c]) => ABUSE_CATEGORIES[c])
      .filter(Boolean);
    const type = cats[0] || 'Malicious IP';
    const details = {
      'Attack type': cats.length ? cats.join(', ') : 'Reported malicious activity',
      'IP address': r.ipAddress,
      ...placeDetails(from),
      'Abuse confidence': `${r.abuseConfidenceScore}%`,
      'Last reported': r.lastReportedAt,
    };
    if (d.isp) details.ISP = d.isp;
    if (d.domain) details.Domain = d.domain;
    if (d.usageType) details['Usage type'] = d.usageType;
    if (d.totalReports != null) details['Reports (30 days)'] = String(d.totalReports);
    if (d.numDistinctUsers != null) details['Reported by'] = `${d.numDistinctUsers} different users`;
    details.Source = 'AbuseIPDB';
    return {
      id: `abuse-${r.ipAddress}`,
      source: 'abuseipdb',
      type,
      weight: 1,
      from,
      to: null,
      time: r.lastReportedAt,
      details,
      link: `https://www.abuseipdb.com/check/${encodeURIComponent(r.ipAddress)}`,
    };
  }).filter(Boolean);
}

// ------------------------------------------------------- abuse.ch Feodo

async function fetchFeodo() {
  const rows = await getJSON('https://feodotracker.abuse.ch/downloads/ipblocklist.json');
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const from = placeIP(r.ip_address, r.country);
    if (!from) return null;
    const details = {
      'Attack type': `Botnet command server (${r.malware || 'unknown malware'})`,
      'IP address': `${r.ip_address}${r.port ? ':' + r.port : ''}`,
      ...placeDetails(from),
      Malware: r.malware || 'Unknown',
      Status: r.status || 'unknown',
      'First seen': r.first_seen,
      'Last online': r.last_online,
    };
    if (r.as_name) details.Network = `${r.as_name}${r.as_number ? ' (AS' + r.as_number + ')' : ''}`;
    if (r.hostname) details.Hostname = r.hostname;
    details.Source = 'abuse.ch Feodo Tracker';
    return {
      id: `feodo-${r.ip_address}-${r.port}`,
      source: 'feodo',
      type: `Botnet C2: ${r.malware || 'unknown'}`,
      weight: 1,
      from,
      to: null,
      time: r.last_online || r.first_seen,
      details,
      link: `https://feodotracker.abuse.ch/browse/host/${encodeURIComponent(r.ip_address)}/`,
    };
  }).filter(Boolean);
}

// DShield pads addresses ("045.148.010.062"); turn them back into normal ones.
function cleanIPv4(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((n) => parseInt(n, 10));
  if (nums.some((n) => !(n >= 0 && n <= 255))) return null;
  return nums.join('.');
}

// -------------------------------------------------- SANS ISC / DShield

const DSHIELD_MAX = 300;
const DSHIELD_PER_COUNTRY = 25;

async function fetchDShield() {
  const day = (offset) => new Date(Date.now() - offset * 24 * HOUR).toISOString().slice(0, 10);
  let rows = [];
  let shape = '';
  // Ask for a long list first; fall back to shorter ones and to yesterday
  // (early in the day today's list is still short).
  search: for (const d of [day(0), day(1)]) {
    for (const n of [1000, 500, 300]) {
      const json = await getJSON(`https://isc.sans.edu/api/sources/attacks/${n}/${d}?json`);
      rows = (Array.isArray(json) ? json : Object.values(json || {}))
        .filter((r) => r && typeof r === 'object' && (r.ip || r.source));
      shape = JSON.stringify(json).slice(0, 120);
      if (rows.length >= 50) break search;
    }
  }
  if (!rows.length) throw new Error(`DShield returned no addresses: ${shape}`);
  const out = [];
  const perCountry = {};
  for (const r of rows) {
    if (out.length >= DSHIELD_MAX) break;
    const ip = cleanIPv4(r.ip || r.source);
    if (!ip) continue;
    const from = placeIP(ip);
    if (!from) continue;
    // Keep a few countries from filling the globe on their own.
    perCountry[from.code] = (perCountry[from.code] || 0) + 1;
    if (perCountry[from.code] > DSHIELD_PER_COUNTRY) continue;
    // In DShield's data, "count" is reports and "attacks" is targets hit.
    const reports = Number(r.count || 0);
    const targets = Number(r.attacks || 0);
    const details = {
      'Attack type': 'Scanning / attacking honeypot sensors',
      'IP address': ip,
      ...placeDetails(from),
    };
    if (reports) details['Reports'] = reports.toLocaleString('en-US');
    if (targets) details['Targets hit'] = targets.toLocaleString('en-US');
    if (r.firstseen) details['First seen'] = r.firstseen;
    if (r.lastseen) details['Last seen'] = r.lastseen;
    details.Source = 'SANS Internet Storm Center (DShield)';
    out.push({
      id: `dshield-${ip}`,
      source: 'dshield',
      type: 'Scanner / attacker',
      weight: 1,
      from,
      to: null,
      time: r.lastseen || new Date().toISOString(),
      details,
      link: `https://isc.sans.edu/ipinfo/${encodeURIComponent(ip)}`,
    });
  }
  if (!out.length) throw new Error('DShield addresses could not be placed on the map');
  return out;
}

// ---------------------------------------------------------- blocklist.de

const BLOCKLISTS = {
  ssh: 'SSH brute-force',
  apache: 'Web server attack',
  bruteforcelogin: 'Login brute-force',
  mail: 'Email server attack / spam',
  ftp: 'FTP brute-force',
  imap: 'IMAP/POP3 brute-force',
  sip: 'VoIP (SIP) attack',
  bots: 'Bad bot / web spam',
};
const BLOCKLIST_PER_TYPE = 50;

async function fetchBlocklist() {
  const out = [];
  const seen = new Set();
  for (const [list, type] of Object.entries(BLOCKLISTS)) {
    let text;
    try {
      const res = await fetch(`https://lists.blocklist.de/lists/${list}.txt`, {
        headers: { 'User-Agent': 'cyber-global-threat/1.0' },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      text = await res.text();
    } catch (err) {
      console.error(`[blocklist] ${list}: ${err.message}`);
      continue;
    }
    const ips = text.split(/\s+/).map(cleanIPv4).filter(Boolean);
    // Spread the sample across the whole list.
    const step = Math.max(1, Math.floor(ips.length / BLOCKLIST_PER_TYPE));
    for (let i = 0; i < ips.length && out.length < 10000; i += step) {
      const ip = ips[i];
      if (seen.has(ip)) continue;
      seen.add(ip);
      const from = placeIP(ip);
      if (!from) continue;
      out.push({
        id: `blocklist-${ip}`,
        source: 'blocklist',
        type,
        weight: 1,
        from,
        to: null,
        time: new Date().toISOString(),
        details: {
          'Attack type': type,
          'IP address': ip,
          ...placeDetails(from),
          'Time window': 'Caught attacking within the last 48 hours',
          Source: 'blocklist.de',
        },
        link: `https://www.blocklist.de/en/view.html?ip=${encodeURIComponent(ip)}`,
      });
    }
  }
  if (!out.length) throw new Error('no blocklist.de lists could be read');
  return out;
}

// ------------------------------------------------------------ demo data
// Only used when DEMO=1 (for local testing). Clearly flagged in the page.

function demoEvents() {
  const codes = ['US', 'CN', 'RU', 'BR', 'IN', 'DE', 'NL', 'VN', 'ID', 'FR', 'GB', 'KR', 'JP', 'UA', 'IR', 'SG'];
  const out = [];
  for (let i = 0; i < 160; i++) {
    const a = codes[i % codes.length];
    const b = codes[(i * 7 + 3) % codes.length];
    const from = locate(a, `demo-${i}`);
    const to = i % 3 === 0 ? locate(b, `demo-to-${b}`) : null;
    out.push({
      id: `demo-${i}`,
      source: ['radar', 'abuseipdb', 'feodo', 'dshield', 'blocklist'][i % 5],
      type: ['DDoS Attack', 'Brute-Force', 'Port Scan', 'Botnet C2', 'Web App Attack'][i % 5],
      weight: 1 + (i % 4),
      from,
      to: to && to.code !== from.code ? to : null,
      time: new Date(Date.now() - i * 60000).toISOString(),
      details: { 'Attack type': 'Demo event', Country: from.name, Note: 'Sample data for testing only', Source: 'Demo' },
    });
  }
  return out;
}

// -------------------------------------------------------------- scheduler

function every(ms, fn) {
  fn();
  setInterval(fn, ms).unref();
}

loadIpDatabases().then(() => {
  if (DEMO) return;
  every(10 * MIN, () => refresh('radar', fetchRadar));
  every(30 * MIN, () => refresh('feodo', fetchFeodo));
  every(30 * MIN, () => refresh('dshield', fetchDShield));
  every(30 * MIN, () => refresh('blocklist', fetchBlocklist));
  // Every 6 hours keeps us within AbuseIPDB's free daily limits. If a
  // download fails (for example the daily limit after several restarts),
  // try again in an hour.
  let abuseRetry = null;
  const abuse = async () => {
    clearTimeout(abuseRetry);
    await refresh('abuseipdb', fetchAbuse);
    if (store.abuseipdb.error) {
      abuseRetry = setTimeout(abuse, HOUR).unref();
      return;
    }
    // Save the new list so a restart doesn't have to download it again.
    try {
      const ok = await cache.save('abuseipdb', store.abuseipdb.events);
      store.abuseipdb.saved = ok ? `saved to KV at ${new Date().toISOString()}` : 'KV is not set up';
      console.log(`[abuseipdb] ${store.abuseipdb.saved}`);
    } catch (err) {
      store.abuseipdb.saved = err.message;
      console.error(`[abuseipdb] ${err.message}`);
    }
  };
  startAbuse(abuse);
}).catch((err) => console.error(`[ip-location] ${err.message}`));

// After a restart, reuse the saved AbuseIPDB list if there is one. Only
// download a new list once the saved one is 6 hours old.
async function startAbuse(abuse) {
  let saved = null;
  try {
    saved = await cache.load('abuseipdb');
  } catch (err) {
    store.abuseipdb.saved = err.message;
    console.error(`[abuseipdb] ${err.message}`);
  }
  if (saved && Array.isArray(saved.data)) {
    store.abuseipdb.saved = `loaded from KV (saved at ${saved.savedAt})`;
    store.abuseipdb.events = saved.data;
    store.abuseipdb.updated = saved.savedAt;
    console.log(`[abuseipdb] loaded ${saved.data.length} events saved at ${saved.savedAt}`);
    const savedAt = new Date(saved.savedAt);
    if (cache.isFresh(savedAt, new Date(), 6)) {
      const wait = Math.max(0, savedAt.getTime() + 6 * HOUR - Date.now());
      setTimeout(() => every(6 * HOUR, abuse), wait).unref();
      return;
    }
  }
  every(6 * HOUR, abuse);
}

// ------------------------------------------------------------------- web

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/api/events', (req, res) => {
  const events = DEMO
    ? demoEvents()
    : Object.values(store).flatMap((v) => v.events);
  const sources = {};
  for (const [k, v] of Object.entries(store)) {
    sources[k] = { count: v.events.length, updated: v.updated, ok: !v.error, error: v.error ? v.error.slice(0, 300) : undefined, saved: v.saved };
  }
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ demo: DEMO, generated: new Date().toISOString(), sources, events });
});

app.get('/healthz', (req, res) => res.send('ok'));

const nm = path.join(__dirname, 'node_modules');
app.use('/vendor/globe.gl.min.js', express.static(path.join(nm, 'globe.gl/dist/globe.gl.min.js'), { maxAge: '7d' }));
app.use('/vendor/three', express.static(path.join(nm, 'three/build'), { maxAge: '7d' }));
app.use('/img', express.static(path.join(nm, 'three-globe/example/img'), { maxAge: '7d' }));
// Always check for the newest page and code (a quick check when unchanged),
// so visitors never mix an old script with a new page after an update.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
}));

app.listen(PORT, () => console.log(`Listening on port ${PORT}${DEMO ? ' (demo data)' : ''}`));
