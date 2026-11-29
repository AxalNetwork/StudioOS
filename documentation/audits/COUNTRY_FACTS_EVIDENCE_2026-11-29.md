# First-wave country facts: official-source evidence, 2026-11-29 (#6714)

Prepared on **2026-11-29** against `main` at `936900aa5b`, for #6714 (plan key C6 of #6680). It covers the first-wave forms: Delaware (`us_de_ccorp`, `us_de_llc`), the UK (`uk_ltd`), Singapore (`sg_pte`) and Estonia (`ee_oy`). Each cell compares the official page with what catalogue version 1 holds. Version 1 is a draft seed in `cloudflare-worker/sql/migrations/202611161600_6690_formation_catalogue_seed_v1.sql` (D6690).

> **Status: AI-prepared evidence, awaiting a named reviewer.** An AI agent prepared this pack. No named person has read these sources or checked this work, and nothing here is a source check in the issue's sense (date, checker, result). No fact was marked `recorded`. No catalogue data, fee amount or offer mode was changed, and no form became orderable. This is not legal advice.

## How to read it

- **Read on:** every page below was fetched on 2026-11-29, as plain HTTPS from an automated client. The quotes are short extracts of the page text as served that day. Where a page carries its own date, it is given.
- **Verdicts:**
  - `matches`: the official page says what the catalogue says.
  - `differs`: the official page gives another value, quoted.
  - `disputed`: two official pages disagree.
  - `unresolved`: the page could not be read, or does not settle the point. The reason is always given.
- **Not used:** search-engine summaries, law-firm pages and memory. A cell with no official page that was read is `unresolved`, whatever the likely answer.

### What was not checked

- **The owner's playbook (#6696) is not in the repository.** So the playbook's own values, its review date and its source IDs could not be compared, and neither could INDEX2 or EE2 (see the last section). Every "catalogue says" below is version 1, the legacy-parity seed, not the playbook.
- **Statutes were not read.** Delaware's Code, the UK Acts on legislation.gov.uk, Singapore Statutes Online and Riigi Teataja were all left unread. Only registry and government guidance pages were read.
- **PDFs were not read.** That includes Delaware's fee schedule and form PDFs on `corpfiles.delaware.gov`, a host the session could not reach.
- **Compliance events and pack steps** were checked only where a cell below names them.
- **Wyoming (`us_wy_ccorp`)** is not first-wave and was not checked.

## United States: Delaware

| Cell (form · key) | Catalogue v1 says | Official source read | Observed wording | Verdict |
| --- | --- | --- | --- | --- |
| `us_de_ccorp` · `certificate_title` (provisional) | "Certificate of Formation — Delaware C-Corporation" | https://corp.delaware.gov/howtoform/ (page modified 2026-02-26); https://corp.delaware.gov/corpformscorp09/ (modified 2026-10-15) | "CERTIFICATE OF INCORPORATION / FORMATION FORMS". The corporation form links to `Corp_Forms/Incorporation - Stock.pdf`, and the LLC form to `LLC_Forms/LLC Formation.pdf`. | **differs.** For a corporation the filing is a certificate of *incorporation*, and the same seed's own pack item already says "Certificate of Incorporation (Delaware C-Corp)". The title text was not read inside the form PDF. |
| `us_de_llc` · `certificate_title` (provisional) | "Certificate of Formation — Delaware Limited Liability Company" | https://corp.delaware.gov/corpformsllc09/ (modified 2026-08-01) | The LLC form is listed as "Formation" (`LLC Formation.pdf`). | **matches** the term. The PDF's own title was not read. |
| `us_de_ccorp` · fee line `state_filing_fee` (no amount) | Payee Delaware Division of Corporations; amount not recorded | https://corp.delaware.gov/fee/ (modified 2026-08-01) | "We have a list of fees for your convenience." The list is the PDF `https://corpfiles.delaware.gov/Fee_Schedule/AugustFee2026.pdf`. | **unresolved.** The PDF is on `corpfiles.delaware.gov`, which the session's proxy refused (403 on CONNECT). The amount stays unrecorded. |
| `us_de_llc` · fee line `state_filing_fee` (no amount) | As above | As above | As above | **unresolved**, for the same reason. |
| `us_de_ccorp` · `compliance_event_1` (provisional) | "Min ~$450/yr for early-stage; due March 1." | https://corp.delaware.gov/paytaxes/ (modified 2026-11-25); https://corp.delaware.gov/howtoform/ | "due annually on or before March 1st". "Non-Exempt Domestic Corporations – $50.00" (annual report fee). "The minimum tax is currently $175.00, using the Authorized Shares Method and the Minimum Tax using the Assumed Par Value Capital Method is $400.00" | **differs.** The due date matches. The official minimum is $175 in tax plus the $50 report fee under the Authorized Shares Method. "~$450" equals only the other method's $400 minimum plus $50. Which method applies depends on the company's shares, and a reviewer should word it. |
| `us_de_llc` · `compliance_event_1` (provisional) | "Flat $300/yr Delaware LLC tax — due June 1." | https://corp.delaware.gov/alt-entitytaxinstructions/ (modified 2026-11-25); https://corp.delaware.gov/howtoform/ (modified 2026-02-26) | Newer page: "required to pay an annual tax of $400.00 … due on or before June 1st". Older page: "they are required to pay an annual tax of $300.00. Taxes for these entities are to be received no later than June 1st". | **disputed.** Two official Delaware pages disagree. The newer one says $400, so the catalogue's $300 differs from it. The due date matches. The amount stays disputed until the Division or counsel confirms it. |
| Remote formation (both forms) | Not a recorded fact. The seed's legacy text calls Delaware "the default for VC-backed startups" | https://corp.delaware.gov/howtoform/ | "Delaware law requires that every business entity have and maintain a Registered Agent in the State of Delaware … The registered agent must have a physical street address in Delaware." "You may either use our Document Filing and Certificate Request Service or mail in your completed request" | **unresolved** as a single fact. Filing can be done online or by mail, and a Delaware registered agent is required. The page says nothing either way about where founders live. |
| Beneficial-ownership step (US packs) | No beneficial-ownership step appears in `us_de_ccorp` or `us_de_llc` (nor `us_wy_ccorp`) | https://www.fincen.gov/boi ("ALERT [Updated August 11, 2026]") | "U.S. companies are exempt from the Beneficial Ownership Information (BOI) reporting requirements and therefore, are no longer required to file BOI reports." The rule was "first introduced in the interim final rule published on March 26, 2025" and made permanent by a final rule on August 11 (2026, per the alert). | **matches.** The packs hold no such step, so there is nothing to remove. A company formed outside the US and registered to do business in a state is still a "reporting company". That is out of scope here. |

## United Kingdom: private limited company

| Cell | Catalogue v1 says | Official source read | Observed wording | Verdict |
| --- | --- | --- | --- | --- |
| `uk_ltd` · fee line `state_filing_fee` (no amount) | Payee Companies House; GBP; amount not recorded | https://www.gov.uk/government/publications/companies-house-fees/companies-house-fees ("Updated 25 September 2026"); https://www.gov.uk/limited-company-formation/register-your-company | Fee table, Incorporation row: "£100 / £100 / £124" (online / software / paper). "Same day incorporation £156". Register page: "It costs £100 and can be paid by debit or credit card." "Postal applications take 8 to 10 days and cost £124" | **unresolved in the catalogue** (no amount) and **readable**: £100 online. Only a named reviewer can enter it, with this page and date. |
| `uk_ltd` · `compliance_event_1` (provisional) | "File the annual confirmation statement (£34 online)." | Companies House fees page, as above | "Confirmation statement fee (with your first statement in the 12 month payment period) £50 / £50 / £110" | **differs.** The official fee is £50 online. |
| `uk_ltd` · `certificate_title` (provisional) | "Certificate of Incorporation — United Kingdom Private Limited Company" | https://www.gov.uk/limited-company-formation/register-your-company | "You'll get a 'certificate of incorporation'." | **matches** the document's name. |
| Who must verify identity | Not a recorded fact | https://www.gov.uk/guidance/verifying-your-identity-for-companies-house ("Last updated: 19 November 2026") | "You'll need to verify your identity if you are: a director … a person with significant control (PSC) … an Authorised Corporate Service Provider (ACSP)". "We'll introduce identity verification at a later date for: people who file at Companies House … corporate directors of companies". The update log on https://www.gov.uk/guidance/verify-your-identity-for-companies-house says, 19 November 2026: "The 12 month transition period for identity verification has now passed." | **readable; no catalogue value to compare.** Directors and PSCs must verify now. Filers and corporate directors come later. |
| A director may verify directly | Not a recorded fact | https://www.gov.uk/guidance/verify-your-identity-for-companies-house ("Last updated: 23 November 2026") | "You can verify yourself online with GOV.UK One Login if you have one of the following types of photo ID". The 'Verifying' page adds: "This service uses GOV.UK One Login to verify your identity. It is free of charge." | **readable**: yes, directly and free, through GOV.UK One Login. An ACSP is the alternative. |
| A firm verifying or filing for clients must be a registered ACSP | Not a recorded fact | https://www.gov.uk/guidance/applying-to-register-as-a-companies-house-authorised-agent ("Last updated: 19 June 2026"); the 'Verifying' page, as above | "To verify the identity of clients for Companies House, agents must register as an Authorised Corporate Service Provider (ACSP)." "They must be registered with a UK Anti-Money Laundering (AML) supervisory body." | **Verifying: readable, yes. Filing: unresolved.** These pages state the ACSP requirement only for verifying clients. They say identity verification for "people who file at Companies House" comes "at a later date". No page read states that a firm must be an ACSP to file for clients. |
| Remote formation | The legacy text lists no residency limit | https://www.gov.uk/limited-company-formation/appoint-directors-and-company-secretaries; register page, as above | "A director must be 16 or over." "Directors do not have to live in the UK but companies must have a UK registered office address." Registration is online ("Register now"), by post, by an agent or by software. | **readable**: remote formation is allowed, but the company needs a UK registered office address. |
| Seeded source `Companies House, fees` | https://www.gov.uk/government/publications/companies-house-fees | That URL | It answers 200 and is the publication page holding the fee table above. | **matches** (live). |

## Singapore: private limited company

**Every Singapore cell is unresolved.** On 2026-11-29 these official pages each answered **HTTP 403 from the site itself** to two attempts by an automated client:

- https://www.acra.gov.sg/
- https://www.acra.gov.sg/how-to-guides/setting-up-a-local-company
- https://sso.agc.gov.sg/Act/CSPA2024
- https://sso.agc.gov.sg/Act/CoA1967

The 403 was the site's own answer, not a proxy refusal. https://www.bizfile.gov.sg/ answered 200, but only with a JavaScript application shell that has no readable text.

| Cell | Catalogue v1 says | Verdict |
| --- | --- | --- |
| `sg_pte` · fee line `state_filing_fee` (no amount) | Payee ACRA; SGD; amount not recorded | **unresolved.** The site refused automated access (403). |
| `sg_pte` · `certificate_title` (provisional) | "Certificate of Incorporation — Singapore Private Limited Company" | **unresolved** (403). |
| `sg_pte` · local resident director | The legacy text says "Need SG-resident director"; step 2 says "Engage a Singapore-resident director (or nominee director service)" | **unresolved** (403 on ACRA and on Singapore Statutes Online). |
| `sg_pte` · company secretary | Step 3: "Appoint a company secretary within 6 months" | **unresolved** (403). |
| The provider act (corporate service providers) | Not a recorded fact | **unresolved** (403). The Act's name and its commencement were not read, so none is given here. |
| Remote formation | Not a recorded fact | **unresolved** (403). |
| Seeded source `ACRA, fees for company incorporation` | https://www.acra.gov.sg/ (the site's home page, not a fee page) | **unresolved** (403). Even if the site were readable, this source URL names no fee page. A reviewer needs a deeper URL. |

A named reviewer must read these pages in a browser.

## Estonia: private limited company (OÜ)

| Cell | Catalogue v1 says | Official source read | Observed wording | Verdict |
| --- | --- | --- | --- | --- |
| `ee_oy` · address and contact person (EE2) | Step 2: "Engage a Company Service Provider for the registered address". `compliance_event_2`: "Renew contact-person service" | https://www.e-resident.gov.ee/start-a-company/ (page modified 2026-11-10) | "Every country requires an official address for a company. In Estonia, this means obtaining either a legal address or a contact person service from licensed service providers." "You must use a licensed service provider to fulfil the legal address and contact person legal requirements." It gives "200 - 400 € / year" as the typical cost. | **matches** in substance, from the government's e-Residency programme page. The statute was not read: Riigi Teataja (https://www.riigiteataja.ee/) answered 200 but serves a JavaScript application with no readable text. Source EE2 is unknown (see below). |
| `ee_oy` · fee line `state_filing_fee` (no amount) | Payee Estonian e-Business Register; EUR; amount not recorded | https://www.e-resident.gov.ee/start-a-company/ | "Company registration state fee = €265" (the same page shows "265 € online 15 min - 1 hour") | **unresolved in the catalogue** (no amount). €265 was read on the e-Residency programme page, not on the register's or the State Fees Act's own page. A reviewer should confirm it at the source the playbook names before it is entered. |
| `ee_oy` · remote formation | The legacy text says "Fully remote."; cons: "Need e-Residency first" | As above | "Register a company in Estonia rapidly and 100% online." "Once you have your e-Residency card, you can log into the e-Business Register and register your company fully online." | **matches.** |
| `ee_oy` · `certificate_title` (provisional) | "Certificate of Registration — Estonian Private Limited Company" | None that settles it | — | **unresolved.** No page read names the document the register issues. |
| Seeded source `Estonian e-Business Register, state fees` | https://www.rik.ee/en/e-business-register | That URL | It answered **HTTP 404** on 2026-11-29. The register's portal page is https://www.rik.ee/en/e-business-register/e-business-register-portal (200). | **broken.** The seeded source URL no longer resolves. |

## Sources named only in the playbook

| Source | Verdict |
| --- | --- |
| INDEX2 | **unresolved.** The ID comes from the owner's playbook, which is not in the repository (#6696). The publisher's report could not be found or checked. The issue asks to replace INDEX2 or mark it broken, and that needs the playbook entry. |
| EE2 | **unresolved** for the same reason. The Estonia address and contact-person cell above is the nearest official reading. |

## Summary for the owner: what differs from the catalogue

These differences are from catalogue version 1, the seed. The playbook itself could not be compared.

1. **Delaware corporation certificate title:** "Certificate of Formation" should read Certificate of *Incorporation*. The seed's own pack item already uses the right term.
2. **Delaware corporation annual cost:** "~$450/yr" against an official minimum of $175 tax plus a $50 report fee (Authorized Shares Method). $450 matches only the other method's minimum.
3. **Delaware LLC annual tax:** two official pages disagree, the newer giving $400 and the older $300. This is disputed, and the catalogue's $300 differs from the newer page.
4. **UK confirmation statement:** £34 against an official £50 online.
5. **Estonia seeded source URL:** it returns 404.
6. **Singapore:** nothing could be read. The sites refused automated access (403).

**Readable and ready for a reviewer to enter:**

- UK incorporation £100 online, £124 paper (Companies House fees, updated 25 September 2026).
- UK identity verification: directors and PSCs must verify. A director may verify directly through GOV.UK One Login. Agents who verify for clients must be ACSPs. Whether an agent must be an ACSP to *file* for clients is still open.
- FinCEN: US companies are exempt from BOI reporting, and the US packs hold no such step.
- Estonia: remote formation, the contact-person requirement and €265, all from the e-Residency programme page.

**Still required before any fact is `recorded` or any form is orderable:**

- a named reviewer's own reading and source check of each cell;
- #6696's playbook, for its values and source IDs;
- #6702's editor, to record the checks.
