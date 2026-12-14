# Cyber Global Threat

A live 3D globe of cyber attack activity around the world, at **cyberglobalthreat.com**.

## Where the data comes from

| Feed | What it shows | Refresh |
|---|---|---|
| Cloudflare Radar | Top DDoS attack routes (origin → target country), last hour | every 10 min |
| AbuseIPDB | Recently reported attacking IP addresses, with attack type, ISP and report counts | every 6 hours (free plan limit) |
| abuse.ch Feodo Tracker | Botnet command-and-control servers | every 30 min |
| SANS Internet Storm Center (DShield) | IPs attacking honeypot sensors worldwide, with attack counts | every 30 min |
| blocklist.de | IPs caught brute-forcing SSH, logins, mail, FTP and web servers (last 48 hours) | every 30 min |

Attacker locations (city, region, country) come from
[IP Geolocation by DB-IP](https://db-ip.com) (IP to City Lite, CC BY 4.0), with the
public-domain [ip-location-db](https://github.com/sapics/ip-location-db) country
database as a fallback. Both are bundled with the app.

Pins for attacking IP addresses are placed at the attacker's city; Cloudflare's routes are by country.
The animation replays this recent activity; it is not a packet-by-packet stream.

## Settings (on Render, under Environment)

- `CF_RADAR_TOKEN`: Cloudflare API token with "Read Cloudflare Radar data"
- `ABUSEIPDB_KEY`: AbuseIPDB API key

Never commit these keys to the repository.

## Run locally

```
npm install
npm run demo      # sample data, no keys needed
npm start         # real data; set the two keys first
```
Then open http://localhost:3000.
