# Project Progress Log

A short report after each work session: what got done, and what's left.
Newest session at the top.

---

## Session: Tuesday, Dec 15, 2026

### ✅ Done
- **First tests:** you wrote `test/sun.test.mjs`, which checks the sun's position on both solstices.
- **Code review:** you renamed a test after review feedback.
- **Automatic testing:** GitHub now runs every test on each push (green ✅ / red ❌).
- **Slimmer pins:** pins are now half as wide, same height.
- **Redesign** (built on a branch, then merged):
  - Left sidebar with placeholder buttons (Live map, Alerts, Statistics, Search an IP, About)
  - Smaller live feed that you can fold away: at most 6 events on desktop, 3 on mobile
  - Colored source legend moved to the bottom left
  - New logo: **GLOBAL** (green) **CYBER** (blue) **THREAT** (red)
- **AbuseIPDB fix, part 1 & 2:**
  - Found the cause: the site re-downloads AbuseIPDB's list on every restart or wake-up, which uses up the 5 free downloads per day.
  - You wrote 2 tests first (they failed on purpose ❌), then wrote `isFresh` in `lib/cache.js` to make them pass ✅. This is the "red → green" method.

### 🔄 In progress
- **AbuseIPDB fix, part 3:** create a Cloudflare KV storage space named `cyberattack-cache`. (Step 5, where we stopped.)

### 📋 Left to do
1. Finish the AbuseIPDB fix:
   - Create a Cloudflare API token that can only use KV
   - Add the token and IDs to Render's Environment settings (never paste them in chat)
   - Write save/load code so the site reuses a list that's less than 6 hours old
   - Check the next day that AbuseIPDB (red) stays online
2. Resume design work. Bring UI inspiration.
3. Ideas for later:
   - Make the sidebar buttons work (Alerts, Statistics, Search an IP, About)
   - Alerts when the site goes down
   - "Break a test on purpose" exercise
   - Render always-on plan (no sleeping)

---

## Before Dec 15: getting the site live

- Created GitHub, Render and Cloudflare accounts
- Built the 3D globe site and put it online on Render
- Connected 5 live attack feeds: Cloudflare Radar, AbuseIPDB, abuse.ch Feodo, SANS DShield, blocklist.de
- Added city-level pins, a sun-lit day/night globe, and sidebar charts (top attackers, most attacked, attack types)
- Bought **globalcyberthreat.com** and connected it to the site
