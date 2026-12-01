# TrustAid

TrustAid discovers NGOs through Google Places and enriches their listings with information from public websites. Discover cards and profiles show programs, contact details, reports, action links and a score based on available evidence. Registration mentions link back to the page where TrustAid found them. Independent registry verification is outside the scope of this score.

## Run the website

Use Node.js 20.18.1 or later and a running MongoDB instance. From the project root in PowerShell:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
cd backend
npm ci
npm start
```

Open [Discover](http://localhost:3050/pages/discover.html) with the example port configuration. Set `GOOGLE_MAPS_SERVER_KEY` for city and nearby discovery, `GOOGLE_MAPS_BROWSER_KEY` for the map, and `MONGODB_URI` for persistent enrichment. An optional `GEMINI_API_KEY` enables AI extraction. Without an AI response, summaries come from website text, program names come from program-page headings, and the AI score component earns zero points.

## Try the scraper on one site

From `backend`, run the following with the public website you want to inspect. This prints the extracted profile and score breakdown and does not write to MongoDB or call Places.

```powershell
npm run scrape -- https://www.akshayapatra.org "The Akshaya Patra Foundation"
```

## How discovery works

1. Search by city or coordinates. The API merges existing enrichment from MongoDB by Google place ID and schedules missing or stale entries for background processing.
2. Each worker checks robots.txt, fetches the homepage, and follows up to three distinct same-site HTML links. Report PDFs are linked. Downloads have deadlines, a two MiB HTML limit, and public-address checks on redirects and connections.
3. Website disclosures, reports, contact details, and program descriptions feed the profile. AI extraction can supplement the results. The five score components are registration mentions (30), transparency (25), digital and contact signals (20), public reviews (15), and AI assessment (10).
4. Discover polls for completed jobs. The full profile provides the score breakdown and source links. Sites that block the crawler or fail to load receive an unverified status.

Successful entries are eligible for refresh after `SCRAPE_TTL_DAYS` (default 14). Failed and blocked sites have a seven-day retry interval. A website change triggers a fresh crawl. `SCRAPE_CONCURRENCY` defaults to 3 and `SCRAPE_TIMEOUT_MS` defaults to 4500. The queue runs inside one Node.js process.

## Checks

Run `npm test` from `backend`. The suite uses fixture websites and test doubles for external services and MongoDB. It exercises crawl restrictions, extraction, scoring, Mongoose validation, queue deduplication and the Express discovery, polling and profile routes. Run `npm run test:health` with the server running to check local connectivity.

API examples:

- `GET /api/ngos/nearby?location=Bangalore&radius=10`
- `GET /api/ngos/enrichment?placeIds=<placeId>`
- `GET /api/ngos/<placeId>`

