# Tau marketing website

React Router framework application with server rendering on Netlify. Individual route modules split page code automatically. Every route returns its content, metadata and HTTP status before JavaScript; hydration adds client navigation and intent prefetching. All application, renderer, test and tooling source is strict TypeScript.

## Develop and verify

From the workspace root:

```bash
pnpm nx dev www
pnpm nx typecheck www
pnpm nx lint www
pnpm nx test www --watch=false
WWW_LAUNCH=true WWW_ORIGIN=https://tau.new pnpm nx build www
WWW_LAUNCH=true WWW_ORIGIN=https://tau.new pnpm nx run www:verify-browser
```

The browser target starts its own production server, checks SSR/404/metadata, runs the responsive axe suite with the homepage's budget and hand-off checks, then mobile and desktop Lighthouse. Install its pinned browser with `pnpm exec playwright install chromium`. `CHROME_CHANNEL=chrome` selects installed Chrome for Playwright; `CHROME_PATH` selects an executable for both Playwright and Lighthouse. Reports are written under `out/reports/www/`. CI selects this target through Nx affected and makes it part of the required affected-task gate; accessibility, best practices and SEO must score 100, with a 95 median performance floor across three cold runs per device profile. Every raw run is retained. The optimization target remains 100.

`build/client` holds public assets; `build/server/index.js` is the SSR application (one file under the Vite Environment API build), and `.netlify/v1/functions/react-router-server.mjs` is the Netlify function the adapter writes to import it; `scripts/serve.ts` serves the same `index.js` locally, and `scripts/server-bundle.ts` checks that it holds no graphics module, three.js or source map. `/_www/bundles/` contains immutable content-hashed bundles, while `/_www/assets/` contains revalidating artwork and fonts. The CAD app retains `/assets/`. Netlify must deploy the server function as well as the client directory; uploading only static files produces missing routes.

Build settings are compiled into SSR: `WWW_ORIGIN` is a verified HTTPS origin; `WWW_LAUNCH=true` permits indexing and sitemap entries. Preview builds default to noindex in HTML and HTTP and an empty sitemap. The production Netlify context uses `https://tau.new`, where the UI edge proxy serves marketing. Preview noindex is not access control. Analytics remains disabled unless the approved first-party endpoint is configured.

The homepage uses shared Tau tokens and the shared Button, Label and Textarea components. The full theme token layer supplies light/dark colors and focus treatment. Native disclosure navigation and FAQ remain usable without JavaScript. Generated wordmark geometry and offline CAD artwork retain their existing owners.

The server inlines the shared/site stylesheet to remove a render-blocking request. Hydration begins after the first paint, with pointer/keyboard intent able to start it immediately. The hero image is a `<picture>` of committed AVIF variants with WebP fallback, explicit dimensions and light and dark sources; no page loads WebGL, and the server bundle check keeps graphics modules out of SSR.

The committed Latin font subsets preserve the English marketing copy and common symbols; other glyphs fall back to system fonts. Reproduce them from the original committed fonts with `fonttools[woff]==4.60.1` (Brotli 1.2.0):

```bash
fonttools varLib.instancer apps/www/public/geist.woff2 wght=400:600 --no-recalc-timestamp -o out/research/www-react-router/geist-range.woff2
fonttools varLib.instancer apps/www/public/geist-mono.woff2 wght=400:500 --no-recalc-timestamp -o out/research/www-react-router/geist-mono-range.woff2
pyftsubset out/research/www-react-router/geist-range.woff2 --output-file=apps/www/public/geist-latin.woff2 --flavor=woff2 --unicodes='U+0000-00FF,U+03C4,U+2000-206F,U+2190-21FF' --layout-features='*' --no-hinting
pyftsubset out/research/www-react-router/geist-mono-range.woff2 --output-file=apps/www/public/geist-mono-latin.woff2 --flavor=woff2 --unicodes='U+0000-00FF,U+03C4,U+2000-206F,U+2190-21FF' --layout-features='*' --no-hinting
```

## Editorial workflow

`content/drafts/` contains outlines only and is never copied to the deployment. `content/articles.json` is empty until a human submits an article. Each published item requires `status: "published"`, `authorship: "human"`, `author`, `reviewedBy`, `date` (YYYY-MM-DD), `slug`, `title`, `description`, and a `paragraphs` array. The author and reviewer must genuinely write/review the text; these fields do not turn generated prose into human authorship. Review the change in a PR. Build validation rejects incomplete publication metadata, unsafe/duplicate slugs and future dates; article text is escaped. The blog index and `/blog/<slug>/` detail page are generated together. Image ideas are pending; no fabricated founder essay is published.

## Homepage

Five bands, in `app/routes/home.tsx` from `src/page-components.tsx` and `src/content.ts`: the hero (the claim "Design hardware by describing it.", a lead, the composer and its three example starters, the agent-plugin prompt and a desktop download link, then the drone), **One project, three kernels** (the drone's assembly, board and schematic), **Three ways to work**, **Works with** and the closing with the price line. The primary action everywhere is **Start designing**, into the browser app; downloads are secondary and hidden on phones. The page names only what a new project does by default, so it names no verification feature and carries no disclaimer.

`scripts/browser-check.ts` holds the page to its budgets at 1440 x 900 and 390 x 844 with the consent bar showing: document height at most 4,500 and 7,600 px, at most 400 words in `<main>` and 90 in a band, at most six bands, a heading of at most eight words, a lead of at most 25, at most five header links, no "GeoSpec" or "inconclusive" anywhere in the document, and a first screen that holds the claim, the whole composer and at least 120 px of the product image clear of the consent bar. `tests/site.test.tsx` checks the word, band and claim rules on the server markup, and `tests/tagline.test.ts` keeps the retired three-verb tagline out of every source the site renders from.

### Hero composer hand-off

The hero composer is a native `<form method="get" action="/">` around a `<textarea>` with no `name`. Its submit button is named `app` (`appHomeMarker`), so the address it opens is `/?app=`, which the UI's marketing edge function gives to the app's Home; without JavaScript the form still opens the app. With JavaScript, the head bootstrap (`src/entry.ts`) stores the trimmed text in same-origin `sessionStorage` under `tau-hero-idea` (`heroIdeaStorageKey`, at most `heroIdeaTextLimit` = 4,000 characters; a blank or longer idea removes the key) and Return submits. The text never enters an address, a cookie, a request or an analytics event.

The app reads the key once in `apps/ui/app/lib/marketing-idea.ts`, removes it, and Home's composer shows the text as an edit. It is not sent: the visitor presses Send. Both sides pin the key and the limit in tests (`tests/entry.test.ts` here, `marketing-idea.test.ts` there), and `scripts/browser-check.ts` checks the stored value and that no request carries the text.

## Content evidence

- Hero project: the Wren 85 micro drone, `libs/tau-examples/src/kernels/replicad/wren-85-micro-drone` (a Replicad airframe, a tscircuit flight controller and a USD assembly). The **Micro drone** starter and **Open the drone project** open it at `/s/builtin~replicad.wren-85-micro-drone`, which resolves once that example is on `main`.
- Media: the drone images are renders of that project made in Tau and the tscircuit kernel's own `pcb` and `schematic` views of its `board.tsx`, cropped and resized only. `asset-provenance.json` (`droneProject`) records each master's hash, the source commit and every derived file. The schematic image is a detail of the sheet. No capture of the project open in the workspace exists yet; `/product/` still shows the earlier workspace capture.
- Prices and customer terms: current `apps/libs/billing/src/tau-plan-catalog.ts`, cross-checked against founder-ratified private commercial authority. The closing's price line reads Pro's `priceLabel` from that catalogue. No supplier economics are included in public output.
- Works with: kernels, model families and coding agents that ship today, with where each runs. No live counts are shown.
- Routes: `/` (the app's Home, behind `?app`), `/s/builtin~<kernel>.<example>`, `/auth/sign-in`, `/?settings=billing` (the billing settings that `/settings/billing` redirects to), verified in the app source; `/legal/*` is served by this site.
- Downloads: the download page owns installer evidence (`scripts/download-live-evidence.ts`); the homepage links to it and names no installer.
- Source license: Tau-authored Apache-2.0; preserve third-party terms.

## Legal documents

This site is the only owner of Tau's legal documents. `content/legal/*.md` holds the Terms, Privacy Policy, Storage and Cookie Policy, Acceptable Use Policy, Sub-processors and Open-Source Notices; `src/legal.ts` lists them and `app/legal.server.ts` renders them on the server at `/legal/<slug>/` with the heading anchors the app, desktop and emails link to (for example `/legal/privacy/#2-improving-tau-with-your-chats`). The Markdown processor never reaches the client bundle. `pnpm update-open-source-notices` regenerates `open-source.md` from the app and desktop dependency closure; the macOS package ships the same file.

## Privacy and measurement

The consent panel offers the analytics choice on any page while no decision is recorded (DNT/GPC suppress it); **Cookie preferences** in the footer and on `/legal/cookies/` reopen it, and `/privacy/` withdraws it. The decision is the shared `tau-cookie-consent` cookie owned by `@taucad/consent` (`apps/libs/consent`); the app on the same hostname reads it to gate PostHog and offers the same choice under **Help → Cookie preferences**. The former site-only `localStorage` record is migrated once.

Tracking is off unless `WWW_ANALYTICS_ENDPOINT=/api/marketing-events` is set at build time, the only accepted endpoint; `deploy-www-review.yml` sets it for the staging and production aliases. The collector is the app site's edge function `apps/ui/netlify/edge-functions/marketing-events.ts` on the same hostname: it accepts same-origin JSON only, validates this schema, rate-limits per address, drops duplicate `event_id`s and forwards an anonymous event (no person profile, GeoIP off, no visitor IP, UA, referrer or cookies) to the app's PostHog project (`POSTHOG_CLIENT_KEY`). No provider secret or PostHog SDK is bundled in the site. A build served where that collector does not exist sends events that are refused, never anything else.

Marketing events: `marketing_page_view`, `marketing_cta_click`, `marketing_download_click` (only when real installers are added). Properties are known page, allowed placement, explicitly allowlisted campaign code, boolean returning visit and random event ID generated by the shared `@taucad/utils/id` helper, including its UUIDv4 fallback when browser `crypto.randomUUID` is unavailable. Never send full URLs, query values, referrers, DOM text, emails, project names, account IDs or bearer tokens. Consent is opt-in; DNT/GPC disable tracking; withdrawal clears local markers and aborts pending sends. No replay, autocapture or fingerprinting. The hero's agent prompt **Copy** button is the `hero-agent` placement; it sends the click, never the copied text. The hero composer is the `hero` placement however it is submitted, its example starters are `hero-starter`, and neither sends what was typed. Click dedup is per page/placement; provider must additionally deduplicate event IDs. Returning visit is a browser-local indication, not an identified user count.

`signup_completed`, `first_successful_geometry`, `first_export_completed`, `first_share_created` belong to verified app/server completion events. Do not emit them from CTA clicks. App owner must carry consent and add stable operation-scoped dedup without transmitting account PII. Parent observed no dedicated signup/download/activation events in recent PostHog schema; absence is not evidence of zero conversions. No metrics are displayed publicly.

## Same-domain integration

`apps/ui/netlify/edge-functions/marketing.ts` owns the explicit marketing document and React Router data paths. The app retains project/share/auth/settings routes, its assets, `/sitemap.xml` and crawler exclusions. Marketing assets use `/_www/`; its sitemap is exposed at `/sitemap-marketing.xml`. The production robots response appends that sitemap only when marketing is configured. `/vision` and `/legal` are marketing paths; the app has no marketing, legal or cookie-preference pages of its own.

The proxy preserves only the router's `_routes` query on data requests and does not forward cookies or authorization. Root responses remain private/no-store, and existing settings/callback and returning-app behavior stays in the app. Initial route discovery avoids a shared `/__manifest` endpoint collision. The proxy's regression tests define these boundaries.

## Netlify deployment

`netlify.toml` and the paired Tau Cloud change configure the existing dedicated marketing site: base `apps/www`, Nx `www:build`, publish `build/client` and functions `.netlify/v1/functions`. `.github/workflows/deploy-www-review.yml` uses the Netlify CLI to build and deploy the SSR function together with client assets. Node 24 matches the workspace requirement; pnpm comes from the root package manager declaration. Production context compiles launch metadata for `https://tau.new`; preview builds remain noindex.

The migration PR does not apply Terraform or change DNS. Coordinate the reviewed Tau Cloud settings plan and staging deployment with the handbook's DEL-24 hosted-qualification gate. Validate source HTML, deep links, assets, router data, canonical/noindex, 404 and app settings/callback isolation before promotion. Operational authority and rollback remain in `docs/handbooks/cloud/`.

## Reference guidance checked 2026-10-01

- Netlify draft deploys: https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli/
- Google noindex: https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag
- Web Vitals lab/field distinction: https://web.dev/articles/vitals

Lighthouse reports are lab measurements under their recorded configuration, not a field CWV or ranking guarantee.

## Reproduce assets

The drone image families are named in `droneImages` (`src/content.ts`) and derived by `scripts/optimize-assets.ts` from masters that are not in this repository: six 2400 x 1500 renders and three kernel SVGs, listed with their hashes in `asset-provenance.json`. To re-derive them:

```bash
WWW_DRONE_MASTERS=/path/to/masters CHROME_PATH=/path/to/chrome node apps/www/scripts/optimize-assets.ts
```

It writes every width as AVIF and WebP into `public/` (light and dark where the family is themed) and redraws `public/social.png` from the committed closed-canopy render. Without `WWW_DRONE_MASTERS` the committed drone files are left as they are. Update `asset-provenance.json` when a derived file changes. The board and schematic SVGs come from running the tscircuit kernel (`@taucad/tscircuit`, local parts) on the project's `board.tsx` and asking for its `pcb` and `schematic` views; they are never drawn by hand.

`capture-metal-hero.ts` reproduces the metal star on `/vision/`. `export-story-assets.ts` and `export-variant-assets.ts` regenerate the frozen geometry of `apps/libs/planetary-gearbox`, which this site no longer renders.

The default build copies committed assets to `/_www/assets/`; it never runs CAD or an image tool.

## Verify

Start `node apps/www/scripts/serve.ts`, then run `node apps/www/scripts/browser-check.ts`. `CHROME_CHANNEL=chrome` uses installed Chrome; otherwise set `CHROME_PATH`. `PORT`, `WWW_TEST_URL` and `WWW_REPORT_DIR` select the port, origin and evidence folder.

`browser-check.ts` covers all 20 routes, including every legal document, at four viewport/theme configurations with axe, the mobile menu, no-JavaScript navigation and form submission, the homepage budgets and first screen, the composer hand-off, download recommendations, 404 and privacy. Earlier results and conditions are in `VALIDATION.md`.

## Claims

Tau Cloud backup and sync come from `apps/libs/billing`: 1 GB on Free, 100 GB on Pro, custom on Enterprise. Free sync stays closed in production until the D23 gate opens (go-live checklist STO-14). Hosted verification and Enterprise signed evidence/CI keep their “Coming soon” labels on the pricing page's plan cards, which come from the shared catalogue; the homepage names neither. Tau Desktop is “in development” with no download link, because no installer is published. The blog stays empty until a human writes and reviews an article.

## Lint

Run `pnpm nx lint www` and `pnpm nx typecheck www`. Route type generation precedes both targets. Application, renderer, scripts and tests use strict TypeScript without JavaScript exclusions.
