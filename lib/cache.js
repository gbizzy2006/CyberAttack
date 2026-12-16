function isFresh(saved, now, maxHours) {
  const hoursOld = (now - saved) / (1000 * 60 * 60);
  return hoursOld < maxHours;
}

// ------------------------------------------------------------------------
// Cloud save spot (Cloudflare Workers KV). Render's free plan wipes its disk
// whenever the site sleeps, so feed data is saved here to survive restarts.
// Works like a Python dict in the cloud: save(name, data) / load(name).

function kvUrl(name) {
  const account = (process.env.CF_ACCOUNT_ID || '').trim();
  const namespace = (process.env.CF_KV_NAMESPACE_ID || '').trim();
  const token = (process.env.CF_KV_TOKEN || '').trim();
  if (!account || !namespace || !token) return null;
  return {
    url: `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/${encodeURIComponent(name)}`,
    headers: { Authorization: `Bearer ${token}` },
  };
}

// Save data under a name, stamped with the time it was saved.
async function save(name, data) {
  const kv = kvUrl(name);
  if (!kv) return false;
  const res = await fetch(kv.url, {
    method: 'PUT',
    headers: { ...kv.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ savedAt: new Date().toISOString(), data }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`KV save failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return true;
}

// Load what was saved under a name: { savedAt, data }, or null if nothing.
async function load(name) {
  const kv = kvUrl(name);
  if (!kv) return null;
  const res = await fetch(kv.url, { headers: kv.headers, signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV load failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

module.exports = { isFresh, save, load };
