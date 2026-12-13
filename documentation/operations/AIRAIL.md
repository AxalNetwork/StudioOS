# Eadwyn AI rail: models per page, adding a model, billing, consumption

The runbook for the Eadwyn AI rail on every page (D720, #1874). It answers
four questions:
- how a page gets its models;
- how to add a model when Cloudflare publishes one;
- how members are billed;
- where a member's consumption is shown.

Secret and variable names only. No value belongs in this file, in the repo, or
in an issue.

**What is on `main`** (D781 part 2, #2106). Each section below describes the
code as it is. What is still open is in the last table; D781's closing PR
brings this file up to it.

| Part | Task | On `main`? |
| --- | --- | --- |
| Every Workers AI model in one catalogue (`services/ai/catalogue.ts`), priced in each unit | D760 (#2017) | yes |
| Router shapes and `rail_<kind>` tasks | D761 (#2018) | yes |
| Each run records its charge beside its cost; HQ's token margin | D762 (#2019), PR 1 | yes |
| Members pay the billed price: `billingMode` reads `AI_BILLING` | D762 (#2019) | no |
| Llama Guard 3 8B checks every run's input and output inside `run()` | D763 (#2020) | yes |
| The model matrix (`railMatrix.json`, `GET /api/ai/rail`) | D764 (#2089) | yes |
| The run path records each run's page, option and record | D765 (#2090), D770 (#2095) | yes |
| The page map (`frontend/src/lib/railPages.js`) | D768 (#2092) | yes |
| The switch and Worker-backed model cards on every rail | D769 (#2088) | yes |
| A member's consumption by page and option, and HQ's catalogue/member-run reads | D776 (#2093) | yes |
| A plan's monthly allowance is 25% of its price; no daily cap for members | D783 (#2124) | yes |
| The every-page guard: three parts per canvas page, and the render check | D781 (#2106) | yes |

## 1. How a page gets its models

- **The page map.** `frontend/src/lib/railPages.js` (D768) gives every route its page key, `<Profile> · <Section>` or `<Profile> · <Section> · <Module>`, in the canvas's names. A second route that answers the same key has an alias row that says why. A canvas board with no route of its own is in `RAIL_BOARD_ALIASES`. `RailPageProvider` (`ui/railCrumbs.js`), at the app shell, reads the key from the route and gives it to every rail below it, and the rail's `<aside>` carries it as `data-page-key`.
- **The matrix.** `scripts/build-rail-matrix.mjs` writes `cloudflare-worker/src/services/ai/railMatrix.json` from the canvas data and `scripts/lib/railMatrixOverrides.json`. `cloudflare-worker/test/rail_matrix_d764.test.ts` holds the committed file equal to the script's output. Each page key has one row (its kind and router task: a page lists its kind's job, `RAIL_KIND_JOBS`, and stores no models since D4313 part 3), its options have their own rows, and an option's `models[0]` is the default.
- **The Worker's read.** `GET /api/ai/rail?page=<key>[&option=<key>]` answers a page's models with their prices, the member's pick and mode, and the billing mode. `PUT /api/ai/rail/pick` and `PUT /api/ai/rail/mode` store the pick and the switch. The contract is in `documentation/architecture/ROUTE_MAP.md`, "Eadwyn AI rail Worker contract".
- **What the rail draws today.** `WorkerRail.jsx` reads the page's or open option's row from `GET /api/ai/rail`, through D769's `useRailRow`. `railView` in `frontend/src/ui/railModels.js` shapes that response. Picks and the mode use `/api/ai/rail/pick` and `/api/ai/rail/mode`; an off-canvas page with no matrix row says why models are Not recorded.
- **The switch.** "Eadwyn on this page" is in every rail's settings sheet, the gear in its header (D9834, #9834; it was "Turn off AI assistance on this page" on the rail itself). With it off the rail says "Eadwyn is off on this page." A run on a page the member turned off is refused 403 `assist_off`, "AI assistance is off on this page." Saving is never refused.
- **The working rail (D9834).** The rail lists the member's proposals waiting on the page (`GET /api/ai/rail/proposals?page=&status=proposed`), each with Review, and one trust line; the models, prices, guard and usage are in the settings sheet. When the proposals read fails the rail says "Eadwyn is unavailable." and that the page still works. The 44px spine reads "Eadwyn" with the waiting count.
- **The guards.**
  - `frontend/test/airail_every_page_d781.test.mjs` fails on any canvas page with no page-map key, no matrix row or no switch.
  - The six `frontend/test/airail_render_*_d781.test.mjs` files render the real App at every route in the page map, as a member of its profile. They fail on a route that does not draw exactly one rail with its page key, unless the route is listed in `RENDER_NOT_YET` (`frontend/test/_airailRender.mjs`). A listed route that passes must be deleted from the list, so the list only shrinks.

## 2. Adding a model Cloudflare publishes

1. **The catalogue.** Add one row to `cloudflare-worker/src/services/ai/catalogue.ts`:
   - id, name, kind, capabilities and context window;
   - status, and the `paid_only` and `partner` flags;
   - its raw unit prices as decimal strings, exactly as Cloudflare prints them, and their neuron figures;
   - its docs URL.

   A model is offered only when it is GA or partner and has a price. `cloudflare-worker/test/ai_catalogue_d760.test.mjs` pins every price to what was read.
2. **The router.** If a task runs it, name it in `ROUTE` (`cloudflare-worker/src/services/aiRouter.ts`) as a primary, a fallback or an alternate.
3. **The matrix.** Name it in `scripts/lib/railMatrixOverrides.json` for the options it fits (a page lists its kind's job, so for a page, add it to that job in `modelUseCases.ts`), run `node scripts/build-rail-matrix.mjs`, and commit `railMatrix.json`. The matrix test refuses a model the catalogue does not offer, or one that cannot do the option's work.
4. **The rail's card.** The rail reads the model's name, role, line and unit prices from the Worker's matrix row; no parallel frontend card table is needed.
5. **Gated models.**
   - A partner model new to the platform (Deepgram, Leonardo, Black Forest Labs) is offered only while `AI_PARTNER_MODELS = "on"`.
   - A paid-only model is demoted below the row's first non-paid model of the same shape until `AI_PAID_MODELS = "on"`.

   The owner sets both after accepting the terms and confirming Workers Paid.

## 3. Billing

- **What a member pays.** `billingMode` (`cloudflare-worker/src/services/ai/pricing.ts`) decides whether a run settles at Cloudflare's cost or at the billed price, cost × `AI_MARKUP` (1.25). On `main` it answers `cost` whatever `AI_BILLING` says. D762's billing PR (#2019) makes it read the variable. `AI_BILLING = "charged"` is already set in both vars blocks of `wrangler.toml`, so that PR's deploy is when members start paying the billed price.
- **One price everywhere.** `/api/ai/rates`, `/api/ai/pricing`, `/api/ai/catalogue` and `/api/ai/rail` quote each model at `cost` and `billed` for the caller's licence, and `billing` says which one a run settles at.
- **Exceptions.** The `admin` licence always pays cost. The organisation cap, the KV spend buckets and the kill switch count Cloudflare's cost, because Cloudflare's bill is what they protect.
- **Recorded.** `ai_usage_logs.est_cost_usd` is what the run cost Cloudflare, and `charged_microusd` is what the member paid (migration 493). A run is paid from the member's allowance first, then their tokens, through D629's hold. One dollar of tokens buys one dollar of AI use (D755, `AI_TOKEN_PACKS.md`).
- **The allowance.** A member's monthly allowance is 25% of the price of their paid plans (D783, `services/planAllowance.ts`); no paid plan means none, so runs use tokens. Members have no daily cap (`daily_capped: false`). Only the admin licence keeps HQ-configured daily/monthly caps, with deployment defaults as fallback.
- **A member's own spend limit.** A member may cap what their runs are charged in a UTC month, the allowance included (D788, `services/aiSpendLimit.ts`, `GET`/`PUT /api/ai-budget/limit`). The hold refuses a run that would pass it (402 `spend_limit`) in the same conditional write that places the hold, and a settled run sends an in-app and email notice the first time the month passes 50%, 80% and 100%. No limit is the default.
- **The copy.** `/plans-and-pricing` says "Each run is paid from your AI allowance first, then from your tokens." under "How AI is priced". The owner's price sentence, "Model prices are Cloudflare's published rates plus 25%.", joins it once #2019 charges that price. D783's per-plan allowance lines are on the plan cards (#2124).

- **Auto-reload (D794, #2219).** Opt-in, off by default. A member chooses a pack and a threshold on Billing and saves a card (an off-session SetupIntent). When a settled run takes their token balance below the threshold, the `ai_auto_reload` job charges the card off-session for that pack, as an ordinary pack order credited by the webhook. Five orders a day, the $1,000 ceiling and the holds apply. D788's monthly spend limit stops a reload that would pass it, and tells the member once. D791's Pause AI joins `reloadBlocked` when it merges. A declined card turns auto-reload off and tells the member. Runbook: `AI_TOKEN_PACKS.md` › Auto-reload.

## 4. Where a member's consumption is shown

- **`/account/usage`** (D641, D642): the allowance and paid balance, the days, where it was spent, the models and the receipts. Its charged tab reads `GET /api/ai-budget/runs?group=option` (D776): the member's runs this month by page and by option, with what each was charged and how much of it came from the allowance and how much from tokens.
- **The rail's Usage box:** the member's allowance and balance, from `GET /api/ai-budget/me` and `GET /api/ai-budget/top-up`.
- **HQ** (Super Admin):
  - **AI allowances,** `/admin/platform/allowances`: plan amounts and held runs.
  - **One member's ledger:** `GET /api/ai-budget/members/:userId`.
  - **Revenue's token line:** the quarter's token spend, its share of Cloudflare's cost, and the margin (D762 §6).

**D776 (#2093), as built.** Each account's consumption is shown by page and by option. The new run rows are `GET /api/ai-budget/runs`. On HQ › AI allowances, HQ reads how members are charged and the models offered (`GET /api/ai/catalogue/hq`), and one member's month and each run (`GET /api/ai-budget/members/:userId/runs`, logged on every read).

## Still open

| Part | Task |
| --- | --- |
| Routes that do not yet draw one rail with their page key (`RENDER_NOT_YET`) | #2097–#2101, and the off-canvas pages |
| `billingMode` reads `AI_BILLING`; the price sentence on `/plans-and-pricing` | D762 (#2019) |
