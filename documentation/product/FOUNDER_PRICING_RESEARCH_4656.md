# Founder pricing research kit (#4656)

The owner chose **A** on 2026-11-29: start the founder interviews and a small paid pilot now. Investor and advisor/operating-partner research waits until #4653 closes. This kit makes that work runnable. The owner runs it: recruiting people, holding the interviews and taking any payment are the owner's.

Read these first; this kit does not repeat them:

- [`PRICING_EVIDENCE_4656.md`](../audits/PRICING_EVIDENCE_4656.md): the competitor snapshot, the funnel reconciliation and the **measurement contract for a pilot**. Every rate below is computed under that contract.
- [`D4656.md`](../architecture/decisions/D4656.md) and [`ANALYTICS_FUNNEL.md`](../architecture/ANALYTICS_FUNNEL.md): what the funnel records today.
- [`D4656-p2.md`](../architecture/decisions/D4656-p2.md): the owner's answer, and confirmation that nothing here is enabled, charged or sent.

The prices under test stay the hypotheses on the pricing page: Founder **$20/month** and **$100/month**. This kit proposes no price change.

## 1. Segments

Run the two founder segments separately, and never pool their answers or rates.

| Segment | Who qualifies | What we are learning |
| --- | --- | --- |
| **V — validating** | Working on an idea or early product, with no priced round planned in the next 6 months. | Whether validation work (interviews, demand, sizing, research) is something they already pay for. |
| **F — actively fundraising** | Talking to investors now, or planning a round within 3 months. | Whether a complete fundraising workflow is worth the premium over the substitutes they already use. |

Investors, advisors and operating partners are **out of scope** until #4653 closes.

## 2. Recruitment and screener

**Target:** 6–8 completed interviews per segment. Stop a segment early once three interviews in a row add no new purchase trigger or alternative.

**Sources the owner may use:**
- the existing waitlist and registered accounts that consented to contact;
- personal network introductions;
- the studio's founder community.

Do not buy lists, and do not message anyone who has not agreed to be contacted.

**Screener (5 questions, asked before booking):**

1. Which describes you today? Idea / building a product / have paying customers / raising now / raised in the last 12 months.
2. Are you speaking to investors, or do you plan to in the next 3 months? Yes / no. This assigns the segment: yes → F, otherwise V.
3. In the last 3 months, what tools or services did you use for validation or fundraising? Open text.
4. Did you pay for any of them yourself or through the company? Yes / no / not sure.
5. Are you, a co-founder, an employee or a family member working at Axal or a competitor? Exclude if yes.

Keep a mix within each segment. Aim for at least two people who paid for a substitute and at least two who used only free tools.

**Consent note (read or sent before the call):**

> Thank you for agreeing to talk with us about how you work. The conversation takes about 40 minutes. With your permission we will take notes, and record audio only if you say yes. Notes are used only to improve Axal's product and pricing. They are stored without your name, and never shared outside the Axal team. You can skip any question or stop at any time. Taking part does not commit you to buy anything, and we will not try to sell to you during the call. If you later ask us to delete your notes, we will.

Record the consent answers (notes yes/no, audio yes/no) on the note sheet. Personal data in the notes follows the platform's existing retention and processing rules (`documentation/operations/PROCESSING_AND_RETENTION_5510.md`). Keep names on a separate contact list, never in the note sheet.

## 3. Interview guide

**Rules for the interviewer:**
- Ask about past behaviour, not hypotheticals.
- Ask about the last real time, not what they usually do.
- Never name an Axal price, and never ask "would you pay $X?".
- Do not demo Axal before section E.

| Section | Questions (both segments unless marked) |
| --- | --- |
| **A. Context** (5 min) | What are you building, and where is it today? Who else works on it? |
| **B. Last real workflow** (10 min) | Tell me about the last time you [V: tested whether people want this / F: prepared for or ran an investor conversation]. Walk me through it from the start. What did you produce at the end? What took longest? What went wrong? |
| **C. Alternatives and spend** (8 min) | What did you use for each step: tools, people, templates, services? What did each cost, in money or time? Who paid? Have you dropped any of them? Why? |
| **D. Trigger and barriers** (7 min) | What made you start looking for something better? What would have to be true before you switched what you use today? What would stop you: data, teammates, investors' habits, contracts? |
| **E. Expected paid outcome** (7 min) | If something did this for you, what result would make it clearly worth paying for? How would you know, after a month? F only: what result would you expect by the time the round closes? |
| **F. Renewal** (3 min) | Think of a tool you kept paying for after the first month. Why did you keep it? And one you cancelled: why? |

**Close:** may we contact you again for a short paid pilot? Record yes/no.

## 4. Note-taking template

Fill one sheet per interview. Each field maps to a part of the measurement contract.

| Field | Allowed values | Feeds |
| --- | --- | --- |
| Interview ID | `V-01`, `F-01` … | Segment split |
| Date, interviewer | — | Cohort dating |
| Segment | V / F | Segment split (never pooled) |
| Consent | notes y/n, audio y/n | Retention |
| Stage (screener Q1) | the screener values | Segment context |
| Last workflow: output | Free text, then one code: deck, data room, investor list, update, interview set, sizing, other | Audience-specific "first useful output" definition |
| Alternatives used | List: name, cost per month, who paid, still used y/n | Competitor table in the evidence record |
| Spend today | Monthly amount in the stated currency, or `unknown` | Willingness-to-pay context (not a price test) |
| Purchase trigger | Free text, then one code: deadline, investor ask, failed attempt, team growth, other | Trigger frequency |
| Switching barriers | Codes: data lock-in, teammates, investor habit, contract, cost, trust, other | Barriers |
| Expected paid outcome | Free text; the measurable result they named | Pilot success definition |
| Renewal reason / cancel reason | Free text | Continued-use definition (days 31–60) |
| Pilot follow-up | yes / no | Pilot recruitment |
| Quotes | Verbatim, at most three | Evidence |

After each segment, write a one-page summary. List the outcomes most often named, the substitutes and their spend, and the barriers, with counts (for example "4 of 7").

## 5. Small paid pilot

**Starts** once at least five interviews in a segment are complete, and their "expected paid outcome" answers define that segment's first useful output.

**Cohort:**
- 10–15 founders per segment, drawn from interviewees who said yes and from new sign-ups who match the screener;
- one selection-week cohort per segment, under the contract's cohort rule.

Counts are reported with rates, because these cohorts are small.

**Offer:**
- the current list plans at **$20/month** and **$100/month**, through the normal pricing page and checkout;
- no discount, so the measured price is the hypothesis;
- complimentary or trial access is recorded and reported apart from paid conversion, as the contract requires;
- monthly billing only for the pilot, so that renewal falls inside the observation window.

**Measured per step:**

| Funnel step | Recorded today by | Gap |
| --- | --- | --- |
| Pricing view | `pricing_view` (`PricingPage.jsx`), consented browsers only | — |
| Plan selection | `pricing_plan_selected`, with stable `plan` and `interval` | — |
| Registration | `register_submit` / `register_success`, by `mode` | Google sign-up has no success event (ANALYTICS_FUNNEL.md) |
| Verification | `verify_email_result(outcome=success)` | OAuth and magic-link completion reconciled separately |
| First useful output | `firstOutputCohort` (`cloudflare-worker/src/services/firstOutputCohort.ts`, D10451): per creation-week cohort, accounts with a persisted output of the chosen kind (`deck_export` or `recorded_interview`) within 7 days of sign-up, over every account created that week. `null` until the week has passed day 7; counts only. `dashboard_first_view` is a first visit, not an output | No caller yet: the read is defined and tested, and serving it waits on the owner. Which output kind stands for which segment is the owner's choice |
| Payment | **No funnel event.** Billing records, read by HQ through `GET /api/admin/revenue/summary` | A browser-to-account link stays missing unless consent allows it |
| Continued use, days 31–60 | `firstOutputCohort` (D10451): among accounts with a first payment (the earliest live `financial_events` charge not refunded or withdrawn in full), those with the same kind of output in days 31–60 after it, over every such payer | No caller yet. `null` until every payer in the cohort has passed day 60. Complimentary access writes no charge, so it is never a payer, and no record lets it be counted apart |
| Renewal / cancel | Billing records; a cancellation reason only where recorded | Reasons are often unrecorded |

First useful output and continued use are now a tested read on the account population (D10451, #10451): aggregate counts per creation week, never joined to the browser funnel, so they sit beside the browser rows above and are not a conversion rate from them. They are a ready measurement method, not an observation: no figure has been read from production and nothing here is customer evidence. The cancellation reason is still a gap, and needs its own task and a check that it fits the consent rules in the evidence record.

**Success and stop thresholds per segment.** These are set before the pilot starts and are not changed during it.

| Signal | Continue at this price | Revisit price or packaging | Stop the pilot early |
| --- | --- | --- | --- |
| Selectors who pay within 30 days | ≥ 3 of the cohort | 1–2 | 0 after the full cohort has passed day 30 |
| Payers with a first useful output within 7 days | ≥ 60% | 30–59% | < 30% (an activation problem, not a price signal) |
| Payers still using it in days 31–60 | ≥ 50% | 25–49% | — |
| Contribution margin per payer (below) | Positive | Break-even | Negative at both prices |
| Refund requests or complaints about the charge | — | — | Any charge dispute, or a billing defect |

These thresholds are directional for cohorts this small. They tell the owner whether the hypothesis survives, not what the right price is.

**Contribution-margin inputs the owner supplies** for the same cohort and period, as the contract requires:
- net collected revenue, excluding tax and after refunds;
- AI model cost per account (the AI usage ledger);
- data and provider charges;
- storage;
- payment processing fees;
- support time and any human service time, at an hourly cost.

Leave the margin **unmeasured** if any of these is missing.

## 6. Output

At the end of the pilot, write a decision record, either D4656 part 3 or a later part, with:
- per-segment counts and rates;
- the interview summaries;
- the margin, or a statement that it is unmeasured;
- keep or change for each founder price.

Investor and advisor research follows the same kit once #4653 closes.
