# Marketing preview validation

## Slimmer homepage with the drone project — 2026-12-17

The homepage is five bands around the Wren 85 micro drone: the claim “Design hardware by describing it.”, a composer that opens the app's Home with the typed idea, one project in three kernels, three ways to work, what Tau works with and a closing with the price line. The gearbox story, its WebGL scene and its browser suite are removed.

| Check                  | Result                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit tests             | 140 pass in 11 files                                                                                                                                     |
| Typecheck and lint     | Pass; three existing warnings                                                                                                                            |
| `browser-check.ts`     | 80 route/viewport axe audits with zero violations, plus the homepage budgets, the composer hand-off with and without JavaScript, and privacy checks      |
| Homepage at 1440×900   | 4,089 px tall, 307 words in `<main>`, five bands, at most 76 words in a band; composer ends at 537 px and 175 px of the drone show above the consent bar |
| Homepage at 390×844    | 5,285 px tall, 295 words; composer ends at 468 px and 164 px of the drone show above the consent bar                                                     |
| Lighthouse, three runs | Mobile performance 97, 97, 97; desktop 100, 100, 100; accessibility, best practices and SEO 100 in all six                                               |

Node 24.22.3, installed Chrome headless on Linux, local production SSR (`scripts/serve.ts`) with `WWW_LAUNCH=true WWW_ORIGIN=https://tau.new`; lab results, not field data. Not run here: `test-download-browser`, whose pinned Playwright Chromium was not installed on the machine, so `verify-browser.ts` was run directly; Firefox, Safari and real devices.

## React Router SSR migration — 2026-10-15

[PR #660](https://github.com/taucad/tau/pull/660) converts app, renderer, scripts and tests to strict TypeScript and serves split page modules through Netlify SSR. Production build, typecheck, lint and 16 website tests pass. The shared-domain proxy has 21 passing tests. The complete browser target passes 52 route/viewport/theme audits, navigation/privacy checks and 18 live chapters with graphics lifecycle/fallback checks.

Three cold Lighthouse runs per profile: mobile performance **95, 97, 97** (median 97); desktop **100, 100, 100** (median 100). Accessibility, best practices and SEO are **100 in all six runs**. Node 26.8.1, Chrome 155, Lighthouse 13.5.0, local production SSR with gzip; these are lab results, not field or hosted guarantees. The extracted Netlify function separately returns home/pricing/sitemap 200 and unknown-page 404 without workspace module resolution. CI uses pinned Playwright Chromium and retains the raw reports.

Actual [review screenshots](./review/README.md) cover desktop themes, 3D activation, mobile navigation and pricing. Tau Brain's `docs/research/www-react-router-ssr.md` owns detailed measurements and rollout limitations. Hosted staging qualification and the paired cloud billing restriction remain recorded there; no infrastructure apply or DNS change is claimed.

## Ambient occlusion and shadows — 2026-10-05

Branch `claude/www-hero-ao-shadows-rimucd` from `9bff19b` on `main`. The parts now cast and receive a 2048 px variance shadow from a key light moved to the back left, so the carrier, hub and screws shadow the planets and the ring and planets shadow the floor. Ground-truth ambient occlusion (three's `GTAOPass`, 16 samples, Poisson-denoised) darkens tooth roots, the planets under the carrier and the floor at the base; one composite pass applies it, tone maps and encodes, and prints the floor occlusion as black coverage on the transparent canvas. The Replicad model gains C0.5 (0.25-module) 45° tip chamfers at both faces of the sun, planets and ring teeth, cut by revolved cutters at the tip diameters; `planetary.{json,bin.gz}` and the faceWidth-18 offsets are re-exported from it. A full face-edge chamfer along every tooth edge was tried and rejected: OpenCASCADE's chamfer made the gear blank about six times denser to tessellate, and the planet bore cut on it returned an empty solid. Tuned over four screenshot rounds in light and dark at 1440 × 900 and 390 × 844; half-resolution occlusion was rejected because it grained the floor and haloed the teeth. Run in a cloud container without a GPU: Node 22.22.0, Playwright Chromium with SwiftShader software WebGL; poster, stills and social card captured from the shipped `scene.mjs` with a temporary SwiftShader launch override.

| Check            | Result                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Static build     | 13 pages; noindex; analytics off                                                                                                 |
| Unit tests       | 16 pass                                                                                                                          |
| Live story       | All `check-story.mjs` gates pass with the two software-GL waits lengthened as before (hero settle 1.6 → 8 s, disposal 0.2 → 3 s) |
| Fallbacks        | Governor drop to the direct render and a simulated device without half-float targets both render (PCF shadows, no occlusion)     |
| Asset provenance | 15 refreshed size/hash pairs match the committed files                                                                           |

Payloads: live bundle 538.2 → 571.8 KB (gzip 138.7 → 147.0 KB); geometry 876.3 → 955.2 KB gzip; hero poster 88.9 → 120.7 KB at 1200 px and 53.2 → 58.4 KB at 720 px; assembled stills 17–98 KB; social card 143.9 → 151.7 KB. SwiftShader frame time for a hero drag rose from about 720 to 2,670 ms at 2880 × 1800 and from 430 to 1,370 ms at 780 × 1688; that is CPU rasterisation, not a GPU measurement. On a device whose back-to-back frames fall below 25 fps the renderer halves the occlusion samples and then drops occlusion entirely. Not run: GPU or real-device frame timing, Lighthouse, Firefox and Safari, the example's GeoSpec suite and its catalogue thumbnail (the chamfer is below thumbnail resolution).

## Hero copy and axial assembly — 2026-10-03

Hero reads “Design Verify Print.” under an “AI-native CAD” kicker; the fine print under the hero and the closing band was removed, and the copy stays centred in the hero at 1440, 1840 and 390 px. The assembly now follows the gearbox axis: spacers, pins, washers, bushed planets, sun, front spacers, ring, front carrier and front screws enter from above in that order, and the rear screws come up from below. The exploded stack is laid out from each part's measured axial extent with a 6 mm gap, the lanes gather fully before anything seats, and the camera drops slightly so the stack reads as a column, and holds it until the front screws seat.

| Check               | Result                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Unit tests          | 13 pass; the assembly test now also checks that gathered parts sit over their seats and wait in build order             |
| Build               | 13 pages                                                                                                                |
| `browser-check.mjs` | 52 route/viewport/theme audits pass                                                                                     |
| `check-story.mjs`   | Passes with four waits lengthened for software GL; unmodified it fails the same hero-idle assertion as on the base here |
| Lint and format     | Oxlint, ESLint and oxfmt clean on the changed files                                                                     |

Story stills 2–4 and the social card are regenerated; the other stills reproduce byte for byte. Not run: GPU or real-device frame timing, Lighthouse, Firefox and Safari.

## Hero polish — 2026-10-03

Branch `claude/marketing-hero-polish-kb4ruy` from `26b93cbdd` on `feature/marketing-www-design-verify-print`. The headline reads “Design, Verify, Print.” (title, footer and social card too); the studio is rebuilt for brighter, truer colour under PBR Neutral tone mapping, with a soft floor shadow; the floor drawing is projected with the hero camera, so the dial, input arc and Ø 174 mm dimension register with the gearbox. Run in a cloud container without a GPU: Node 22.22.0, Playwright 1.62.1 Chromium with SwiftShader software WebGL. Poster and stills were captured from the shipped `scene.mjs` with the recipe’s encoder settings and a temporary SwiftShader launch override.

| Check            | Result                                                                                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static build     | 13 pages; noindex in HTML and HTTP; analytics off                                                                                                                                                                                                                                                     |
| Unit tests       | 13 pass                                                                                                                                                                                                                                                                                               |
| Browser routes   | 52 route/viewport/theme audits plus interaction and privacy checks: pass, zero axe violations                                                                                                                                                                                                         |
| Live story       | All `check-story.mjs` gates pass with two waits lengthened for software GL (hero settle 1.6 → 8 s, reduced-motion disposal 0.2 → 3 s). Unmodified, the script fails the same hero-idle assertion on the unchanged baseline here; hero frames take about 445 ms before and 480 ms after on SwiftShader |
| Oxlint / ESLint  | Zero findings on every changed `.mjs`; ESLint’s Nx module-boundary rule skipped without a project graph                                                                                                                                                                                               |
| Asset provenance | 12 refreshed size/hash pairs match the committed files                                                                                                                                                                                                                                                |

Payloads: hero poster 33.6 → 88.9 KB at 1200 px and 35.8 → 53.2 KB at 720 px; assembled-gearbox stills grow to 55–73 KB; social card 131.5 → 146.1 KB. The soft shadow lives in the alpha channel, so stills now use lossless alpha: lossy alpha at quality 60–70 banded visibly, and lossless costs no more than the previous quality 90. Not run: Lighthouse, GPU or real-device frame timing, Firefox and Safari, hosted checks, and `oxfmt` on `site.css`.

## Planetary refresh — 2026-10-03

Branch `feature/marketing-www-refresh` from `abea9dd26b3fcd7bf8ac33de438a2c5908e999c7`. Measured locally on an Apple M2 Pro under heavy unrelated host load (load average 15–67), Node 24.10.0, installed Google Chrome 154 headless with ANGLE Metal, against `serve.mjs`, which reproduces the emitted headers and gzip. Before = `abea9dd26` built and served the same way. Lab numbers, not field data.

| Check           | Result                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static build    | 13 pages; noindex in HTML and HTTP; analytics off                                                                                                                                                                                            |
| Unit tests      | 13 pass, including variant mesh validation, assembly order with a fixed ring, progress mapping and a copy guard (sync never “coming soon”, Pro 10 GB, Enterprise 100 GB, no Tau Cloud on Free)                                               |
| Browser routes  | 52 route/viewport/theme audits, mobile menu, no-JS navigation, 404 and privacy: pass, zero axe A/AA violations                                                                                                                               |
| Live story      | Hero keyboard and drag; 9 chapters × 1440/390 px with axe; one canvas; zero idle, offscreen and hidden frames; stills toggle; reduced-motion disposal and no-load; no-WebGL; download failure; context loss; page exit during download: pass |
| Oxlint / ESLint | Zero findings on every `.mjs` in `src`, `scripts`, `tests` plus `scripts/tooling.js`; ESLint’s Nx module-boundary rule skipped without a project graph                                                                                       |

Lighthouse 13.5.0, two interleaved before/after runs, home page (desktop CLS 0 is from a performance-only rerun after the label-row fix; the full run before it read 0.003):

|                 | Perf | A11y | BP  | SEO | FCP   | LCP   | TBT | CLS | Transfer  |
| --------------- | ---- | ---- | --- | --- | ----- | ----- | --- | --- | --------- |
| Before, desktop | 100  | 100  | 100 | 66  | 0.3 s | 0.4 s | 0   | 0   | 221 KiB   |
| After, desktop  | 100  | 100  | 100 | 69  | 0.3 s | 0.5 s | 0   | 0   | 1,219 KiB |
| Before, mobile  | 99   | 100  | 100 | 66  | 1.2 s | 2.0 s | 0   | 0   | 221 KiB   |
| After, mobile   | 99   | 100  | 100 | 69  | 1.3 s | 2.1 s | 0   | 0   | 222 KiB   |

The only SEO failure is `is-crawlable`, from the intentional preview noindex. Desktop transfer includes the live hero, which loads after the load event and idle, never before LCP; mobile does not load it until intent or the story approaches.

Payloads (gzip): initial `site.mjs` 2.8 KB; live chunk (three.js r184 plus scene) 136 KB; `planetary.bin.gz` 792 KB; variant offsets 1.3 KB; hero poster 33 KB; story stills 0.2–45 KB each.

Frame cost (Chrome tracing, GPU-backed, `bench-r2`): hero drag GPU p50 1.21 ms / p95 1.32 ms, main-thread p50 0.4 ms; story scroll desktop GPU p50 0.79 ms / p95 1.71 ms / max 3.91 ms; phone emulation at DPR 3 GPU p50 0.48 ms / p95 0.72 ms. Idle hero and story: 0 frames. One long task at scene creation: 56 ms desktop, 51 ms phone. Hero went live about 270 ms after navigation start on localhost.

Not run: hosted Lighthouse and checks on a deployed URL, real phones, Firefox and Safari, physical tab switching (the hidden-state check is synthetic), the full Nx lint/test graph, and `oxfmt` on `site.css` (its Tailwind plugin cannot resolve `@taucad/ui` tokens in this worktree).

## Cloud QA and provenance follow-up — 2026-10-02

This selective follow-up starts from published `66b1ccda00c97e84aa8fa2fc6148296e2dceaecd`. It declares the existing QA tools, identifies marketing entry points for Knip, and corrects provenance recipe paths plus the formatted metadata's size/hash. No public asset, runtime source, test, rendering recipe or deployment configuration changed.

Executed in a fresh cloud worktree with Node 24.19.0, pnpm 11.7.0, Playwright 1.62.1 from the existing catalog resolution, axe-core 4.13.0 through its Playwright adapter (since replaced by injecting the catalog axe-core directly), Sharp 0.34.5 and system Chromium 151.0.7922.173. Build, tests and browser checks used the declared dependencies without `WWW_RENDER_TOOLS`.

| Check                | Follow-up result                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean scoped install | Removed the worktree's generated install directories; `--filter @taucad/www... --frozen-lockfile --ignore-scripts` passed and preserved the lockfile bytes                                                |
| Build and behavior   | 13 pages, noindex and analytics off; all 9 tests passed; all 42 output files byte-identical to the build at `66b1ccda`                                                                                    |
| Browser routes       | 52 route/viewport/theme audits plus interaction and privacy checks passed; zero reported axe violations                                                                                                   |
| Live scene           | 16 chapter views plus motion gates, pause/resume, reduced motion, visibility/exit gates, download and context-loss fallback passed                                                                        |
| Provenance           | All 11 recorded size/hash pairs match; all 4 recipe paths and 3 hero-source paths exist; `planetary.json` is 10,086 bytes with SHA-256 `718ce4658f341546f4afbe28a1c163b80d06475e74a04087e821a2e9f961d3bc` |
| Sharp                | All 7 recorded images decoded; native PNG encoding passed with install scripts disabled                                                                                                                   |
| Knip                 | Scoped `apps/www` analysis reports zero issues; the root Knip configuration also passes standalone TypeScript checking                                                                                    |
| Workspace metadata   | Canonical tag validation passed on 91 tracked project configurations; canonical license validation passed for all 90 workspace packages                                                                   |

Full Nx build/test execution remains blocked by unrelated app/docs configuration imports in the scoped installation; the checked-in Node build/test commands passed. Root-config Oxlint reports the same five pre-existing comment-capitalization findings in `knip.config.ts` before and after this change, with no new findings. ESLint cannot parse that root file through its existing project-service configuration because it is outside the configured TypeScript projects. No lint rule or project-service setting was changed.

Evidence for this follow-up is under `out/research/marketing-www/oct2026-qa-provenance/`, including install/build/test logs, browser and scene reports, `provenance.json`, `sharp.json`, `build-parity.json`, and the scoped Knip output. Lighthouse and offline CAD/hero capture reproduction were not rerun; the original measurements below are retained as historical implementation evidence. Hosted verification still requires the separately authorized Netlify site. No merge, deployment, grant, credential, Terraform, DNS or Fly change was made for this follow-up.

## Original implementation record — historical

Verified locally on 2026-10-02 on `feature/marketing-www-design-verify-print`, preserving the earlier marketing checkpoints and verified GeoSpec base `faecc9ac8f456b7fa5639fc0eb146012e3e499c8`. The tested source is published as draft PR #287 into GeoSpec. No external artifact upload, hosted deployment, production routing change or DNS mutation has occurred in this implementation lane.

| Check                 | Result                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static build          | 13 pages; preview noindex in HTML and HTTP; analytics disabled                                                                                                                         |
| Behavioral tests      | 9 pass: privacy/editorial gates, actual article detail generation, namespaced assets, source provenance, 34-part mesh integrity, gear equations and malformed geometry rejection       |
| Browser routes        | 52 audits: all 13 routes at desktop, 390px, 320px and dark desktop                                                                                                                     |
| Accessibility         | Zero axe A/AA violations in all 52 route audits and 16 live chapter views; automated checks do not establish full WCAG conformance                                                     |
| Scene lifecycle       | Eight chapters on desktop/mobile; no initial model/Three request; zero idle/offscreen frames; pause/resume; reduced-motion no-load/disposal; download and native context-loss fallback |
| Exit/visibility gates | Synthetic hidden-state event suppresses frames; synthetic pagehide during download prevents renderer allocation. These are gate tests, not physical tab measurements                   |
| Privacy               | Consent-before-transport, query/token exclusion, no referrer, deduplication, withdrawal, GPC and UUID fallback checks pass; deployed output has tracking off                           |
| Navigation            | Native menu/Escape, no-JavaScript navigation, real 404, no overflow at 320/390/1440px; app routes and redirects remain unchanged                                                       |
| Oxlint                | 21 files, 480 configured rules, zero findings with unchanged root configuration                                                                                                        |
| ESLint                | All 21 JavaScript files, zero findings; Nx module-boundary rule skips because a full project graph is unavailable                                                                      |
| Asset reproduction    | Both metallic hero sizes and both assembly fallback captures reproduce byte-for-byte from the committed source                                                                         |

## Performance and transfer

Lighthouse 13.5.0 with system Chromium, local HTTP, emitted security headers and gzip text compression. Mobile uses the default simulated profile; desktop uses `--preset=desktop`. Runs were sequential without concurrent browser work.

| Profile | Performance | Accessibility | Best practices | SEO | FCP   | LCP   | TBT  | CLS |
| ------- | ----------: | ------------: | -------------: | --: | ----- | ----- | ---- | --- |
| Mobile  |          99 |           100 |            100 |  69 | 1.2 s | 2.1 s | 0 ms | 0   |
| Desktop |         100 |           100 |            100 |  69 | 0.3 s | 0.4 s | 0 ms | 0   |

The only failed scored SEO audit is deliberate preview noindex. These are initial-navigation lab measurements, not hosted/field Core Web Vitals, interaction latency, an old-app performance comparison or ranking guarantees.

The initial client is 14,869 bytes raw / 5,780 bytes gzip. Optional scene code is 136,469 bytes gzip; metadata is 1,290 bytes gzip; geometry is explicitly compressed to 876,329 bytes (3,389,664 decoded). Optional resources total 1,014,088 bytes. No CAD kernel or compiler ships. The current bundle size report uses gzip level 6. Earlier aggregate transfer captures remain historical; hosted compression/cache behavior needs a deployed check.

The original GLB at `274513bab210aeb221be59a928a9fb63b742a423` is 2,806,748 raw bytes / 431,399 gzip bytes with 14 meshes and 33,290 triangles. Its SHA-256 is `68a30867ca9c12e9d6a8f4fe481d86bbd8e212fc01dd6ea1bcb1f8d57ef806da`. The newer authored assembly has 34 parts and 97,336 triangles. It is richer and larger; no renderer speedup is claimed. The initial-cost reduction comes from the static hero and deferred scene.

## Fidelity and content

The hero uses Tau’s actual `metal-morph-shapes`, TSL material and studio environment, captured at level 6 and 2× resolution before downsampling. Both 37,170 / 19,768-byte WebPs reproduced with identical SHA-256 hashes after the script migration. The assembly and exploded images also reproduced exactly. Source, material, environment, Replicad model and billing catalog remain unchanged at upstream GeoSpec `c6b30bbbdba8237312609e9eeeb27a4f27ae3a04`.

The exact historical metallic landing hero remains unconfirmed: inspected history contains point-cloud/AuthSplashback/DesignStory variants, and current main uses product screenshots and a QR-code demo. This implementation claims verified Tau-source imagery, not an exact restoration of an unidentified prior hero.

The authored Replicad source SHA-256 is `464caa7c826d12ace762c36cef7e61d279203d446827387192e52181a76b9f64`. All 34 named parts, three planets, sun and top socket screws are retained. Teeth are 24/24/72; fixed-ring carrier rotation is sun/4 and absolute planet rotation is −sun/2. Retained bushings follow planets; remaining hardware follows the carrier. Tests verify Willis and relative meshing equations across four sun turns.

No fresh passing GeoSpec result, physical simulation, print job, manufacturing approval, customer endorsement, usage metric or human-authored essay is invented. Future catalog features retain Coming soon labels. Editorial drafts never ship. Full Three.js MIT, Nano ID MIT and Geist SIL OFL notices ship with the assets. No verified installer artifact was available, so downloads remain browser access only.

## Lint and environment limits

Oxlint 1.80.0 / oxlint-tsgolint 0.16.0 and ESLint 9.32.0 used the actual root configurations and Tau plugin. All 21 source/script/test files are in the narrow JavaScript project. CommonJS helpers were migrated to ESM, package import aliases replaced internal relative imports, and explicit types plus runtime guards cover JSON, DOM and geometry boundaries. Two bounded oxlint exceptions preserve sequential operations on a shared browser page and offline capture of three original app modules. No root lint rule was weakened.

The previously reported 687 Oxlint findings are resolved. Full Nx checks remain blocked. The initial isolated tooling lacked pnpm metadata and Nx plugins; after a real filtered pnpm workspace install, the graph still requires unrelated app/docs configuration dependencies (`@taucad/vite` and Fumadocs). Neither failure is presented as a passing graph check. ESLint therefore skips Nx module boundaries. This is a passing scoped lint check, not a complete Nx graph/typecheck pass; `checkJs` remains false. Diagnostic checkJs found no runtime source errors but cannot complete the broader dependency graph.

Root oxfmt 0.36.0 passes for JavaScript, JSON and Markdown. CSS/HTML formatting cannot resolve the shared stylesheet’s absent `fumadocs-ui/css/preset.css`; existing CSS is unchanged in this follow-up. Native build/tests run on Node 24.19.0, matching the new Netlify Node 24 setting. A real pnpm 11.7.0 filtered, frozen install with scripts disabled also passes the build and all nine tests without tooling overrides. The install still materializes shared workspace/root packages; it is not claimed to install only three packages. Frozen offline lock verification and standalone build/tests are recorded with the final checkpoint.

## Routing and deployment

All marketing assets use `/_www/assets/*`; the existing app’s `/assets/*` remains reserved. No app source, auth/session behavior, billing return path or existing redirect was changed. Same-domain extraction is a reviewed proposal, not enabled routing. Preserve `/?settings=*`, legacy settings redirects, project/share/preview deep links, auth/desktop/import callbacks, worker/WASM headers, and the existing `/vision` ownership decision before a root switch. No verified server-session routing contract exists in the current root loader; never substitute client hints for authentication.

The branch incorporates upstream `02afb028efa21eeff9553e0fbb96f723c5f322f3`, making Fly review provisioning manual and PR-close destruction only. This does not establish that external Netlify integrations are paused. Scoped source publication was authorized and completed; GitHub’s actual PR merge ref retains the manual-only review workflow. Netlify project creation waits for the requested action-time GitHub authorization. Revised Tau Cloud configuration adopts the new project’s build settings in the existing staging workspace, avoiding a new HCP credential configuration; no merge or apply has occurred. DNS remains explicitly deferred.

## Evidence

Latest reports: `out/research/marketing-www/oct2026-lint-complete/`.

- `browser/browser-check.json`, `browser/{desktop,mobile,narrow,dark}.png`: complete route, accessibility, interaction and privacy evidence.
- `story/results.json`, `story/{1440,390}-chapter-{0..7}.png`: live scene behavior and screenshots.
- `lighthouse-{mobile,desktop}.report.{json,html}`: sequential lab reports.
- `oxlint.json`, `eslint.json`, `eslint-warnings.log`, `tests.tap`, `tests-workspace.tap`: scoped checks and explicit graph limitation.
- `asset-verification.json`, `bundle-size.json`: exact source/capture comparisons and transfer sizes.

Earlier evidence and the routing/deployment review remain in `out/research/marketing-www/oct2026-refresh/`. Reproduction commands and tool versions are in `README.md`. Source review: https://github.com/taucad/tau/pull/287. No hosted URL is available yet; final headers, routes, compression and cache verification require the authorized Netlify draft deployment.
