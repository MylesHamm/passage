# Passage

A public dashboard of the 2026 regional war from the Gulf to the Red Sea, centered on the Strait of Hormuz. Live at https://myleshamm.github.io/passage/. `README.md` says what each page shows; this file says how to work on it.

## Layout

- `dist/`: the site exactly as it ships. Plain ES modules and CSS, no bundler and no framework. Edit it directly.
  - `pages/`: one module per page. `site/`: the shared frame, icons, data loading and motion stories. `ops/`: panels, maps and events. `terrain/`: the 3D terrain and ships.
  - `site/explode/`: the topographic home map, drawn with HTML in Canvas.
  - `data/war-events.json`: the curated war events.
- `lib/`: collectors and stores, shared by `server.mjs` (local) and `cloud/` (the Cloudflare Worker and its one Durable Object).
- `lib/site-pages.mjs` expands the `<!-- passage:nav -->`, `<!-- passage:footer -->`, `<!-- icon:name -->` and `<!-- passage:method-faq -->` markers, both locally and in the Pages build.
- `test/` and `cloud/test/`: Node's test runner. `scripts/`: checks, builds and the home page capture tool.

## Commands

Node 22.13 or newer. No keys are needed for any of these.

```sh
npm ci
npm test                # everything, about 430 tests
npm run check           # syntax of every module
npm run check:events    # after any change to war-events.json
npm run cloud:check     # bundles the Worker without deploying
npm run build:pages -- --out build/pages-check --base-path /passage/   # needs a new or empty folder
OPENWATERS_DISABLED=true PORT=4192 npm start                           # the local site
```

A change is done when `npm test` and `npm run check` pass and you have looked at the result in a browser. Say what you ran and what it printed.

## Rules that hold everywhere

- **Every figure is real, dated and sourced.** Nothing is invented, estimated or filled in between observations, and nothing counts up. Missing stays missing.
- A claim made by one side stays marked as a claim. Passage never says an event caused a price move.
- **Data costs $0.** No paid sources, no ACLED, and never bypass a paywall, login, CAPTCHA or bot protection.
- Open Waters is read from its event stream, never `/v1/vessels` (`docs/AIS-SNAPSHOT-PROVENANCE.md`). Positions keep their credit.
- Keys live only in `.env` and Worker secrets. Never print, log or commit one.

## Copy and design

`test/site-pages.test.mjs` and `test/design-system.test.mjs` enforce most of this.

- Page copy: plain and short. No hyphenated words except proper names such as Bab el-Mandeb, no dashes, US spelling, no exclamation marks, no filler.
- Type sizes, spacing, radii and dark surfaces come from fixed steps. Flat backgrounds, one easing curve, no transition under 200 ms, reduced motion respected.
- The live Hormuz map is the most important part of the site. Do not shrink, hide or replace it.
- `README.md` and `docs/PUBLIC-README.md` stay byte identical.

## The topographic home map

Only Chrome and Edge 157 and later draw it. Support is decided by probing the feature, never by browser name. Every other browser, reduced motion and `?flat` must keep the ordinary page, and any failure must restore it.

- Check it with `node scripts/explode-shots.mjs --steps 0,0.2,0.45,0.7,1` against a running local site, then look at the images in `build/explode-shots`. It reports errors and whether links still take clicks. `--url '…/?flat' --expect-flat` checks the ordinary page.
- Place pieces only through `updateElementGeometry`. A CSS transform on a drawn piece distorts its picture.
- Measure pieces with `offsetLeft` chains. Inside the canvas, `getBoundingClientRect` follows the drawn position.

## Git

- Branch from the latest `main` and open a pull request. Never push to `main`: only the six hour events updater does that, and it changes only `war-events.json`, so pull before you start and again before you merge.
- Commit as `Myles Hamm <265132541+MylesHamm@users.noreply.github.com>`, set for the commit only.
- Auto merge is off. "Check Passage" must pass first. It also runs `npm audit`, so a new advisory can fail it with no code fault: read the failing step before changing code.
- War events follow `docs/EVENTS-UPDATE.md`. A commit to that file on `main` goes live in about 15 minutes with no publish.

## Release

Merging changes nothing on the live site except war events. Publishing and deploying are separate, and each needs Myles's go-ahead.

1. If `cloud/` or `lib/` changed what the collector serves, deploy the Worker first with `npm run cloud:deploy`. It needs a signed in Wrangler, so it runs on Myles's Mac. Raise `APP_VERSION` in `cloud/wrangler.jsonc` with the version in `package.json`.
2. Wait until `/api/health` reports the new version, about four minutes, then run `node scripts/check-hosted-api.mjs` with `PASSAGE_API_BASE` set.
3. Run the **Publish reviewed Passage** workflow on `main`.
4. Check the live pages, both with the canvas and with `?flat`.

`docs/HOSTING.md` has the full procedure and the free plan limits.
