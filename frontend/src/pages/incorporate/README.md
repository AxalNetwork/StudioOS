# frontend/src/pages/incorporate — Incorporate

D1414 (#3696, INC1–INC7): the flow at `/incorporate` that turns one of your
own projects, or a new one, into a company filed by Axal VC, built to the
owner's canvases `design/incoming/Incorporate Flow Page.dc.html` and
`design/incoming/Incorporate · Boards.dc.html`. `frontend/src/pages/IncorporatePage.jsx`
`design/incoming/Incorporate · Boards.dc.html`. `../IncorporatePage.jsx`
re-exports `IncorporateFlow.jsx`, so `App.jsx` and `LegalEnginePage.jsx` keep
their import.

| File | What it is |
|---|---|
| `IncorporateFlow.jsx` | The six steps (goals, compare, company details, review, pay & file, done), `?project=<id>` prefill, Start fresh, the device draft, the order and Stripe. |
| `IncorporationTimeline.jsx` | After payment: Submitted, Packet ready and Filed from the order's own row (D601), the EIN row (D579), and the company line only when the order carries `company_uid`. |
| `IncorporateHqRead.jsx` | D4360 (#4360, INC5g): HQ reading one order read only, at `/incorporate?order=<id>` for an admin (opened from Lab › Formation): D1463's access pill, the timeline with `readOnly` (no Add EIN, no bank step), and no Pay and submit. The read is `GET /api/admin/incorporations`. |
| `IncorporateDone.jsx` | "[Company] is on its way", Back to the project, Open company (only with `company_uid`), and the next steps: the 83(b) deadline and the cap table. |
| `incorporateModel.js` | Pure: the steps and their words, the recommendation, the jurisdiction card, your own projects, the prefill, the co-founder agreement's status, the timeline and the 83(b) line, the device draft. |
| `itemisedQuoteModel.js` | D4357, pure: the review step's itemised quote, its Not recorded lines, each source and its day, and the total of the known lines. |
| `incorporateAdapter.js` | The seam to what is not on main: `orderCompany` (#3855, the order's `company_uid`), `askPanel` (#3706); and D6708's `formationOptionsSwitch` and `casePayment`, answered by #9663's routes since D6708-p2. |
| `IncorporatePayment.jsx` | INC3, the payment step (Stripe's terminal for the order, the declined line), shared by the legacy flow and the formation case since D6708-p2. |
| `IncorporateStart.jsx` | D6688: INC8 subject selection before the existing incorporation flow. |
| `CaseFlow.jsx` | D6708 (#6708, INC13–INC18): the founder's formation case, saved on the server; shown only while `formation_options` reads on, never on a branch or embedded. |
| `CaseSteps.jsx` | D6708: the four steps as pure views (confirm and answer, options and choice, people and details, review). |
| `caseFlowModel.js` | D6708, pure: the steps, the pre-fill's source labels, the five questions and their answer keys, option cards, fee groups and the charge, the pay rule, the draft's details. |
| `caseFlowApi.js` | D6708: the case against the Worker with the clients passed in (open, answers, options, choice, the one-time draft move; D6708-p2: details, quoted and the order with `case_uid`). |
| `CaseTracker.jsx` | D6709 (#6709, INC19–INC22, INC24D–E, INC25B): the case after payment: who has it, what it waits for, what you do next (one primary action), the eight steps, filings, documents and the timeline; each block fails on its own. `CaseTrackerView` draws given reads; `CaseTracker` reads them. |
| `CaseEadwyn.jsx` + `caseEadwynModel.js` | D10958 (#10958, INC19E): "Tell me where my case is" under the tracker's top line: the price after the press, the read-out from the founder's own reads, Keep, Edit and Discard. It writes a note, never the case. |
| `RequestSheet.jsx` | D6709 (INC20A): a request as a side sheet (bottom sheet on a phone), with the shared `Pill` and `TrackerSheet`; a text answer or a document already uploaded, no chat. |
| `ApprovePackSheet.jsx` | D6709 (INC20B, INC24E): approve the filing pack with its bound SHA-256; nothing goes to the registry before it. |
| `CaseRegistered.jsx` | D6709 (INC21): the registration record, what was written to the company, and the after-registration items only when the pack carries them. |
| `CaseClosed.jsx` | D6709 (INC22): cancelled, rejected (with the recorded reason), refund under review, answers changed, held, not taken. |
| `caseTrackerModel.js` | D6709, pure: the stage-to-step mapping, the top line, the needs list, the closed states, filings, documents, timeline, the registration facts and recorded durations. |

## The rules for adding here

- **Only your own projects.** The picker reads `GET /api/account/projects`
  and keeps the owner's seat. Never `GET /api/projects`, which answers every
  venture to an investor or an Operating Partner.
- **The price is the catalog quote's one amount** (owner Q5), with the
  registered-agent offer beside it and "The state fee is confirmed at
  filing." No itemised breakdown is invented.
- **The itemised quote is the Worker's** (D4357, #4357): the review step
  draws `GET /api/legal/incorporation/itemised-quote` line by line, each with
  its source and the day it was checked. An unknown fee reads "Not recorded",
  never 0, and the total of the known lines says so. No figure is typed here.
- **No gate and no bank link** (owner Q6, Q7).
- **No gate** (owner Q6). **The bank step** (#4356, D4356): the owner chose Mercury, which settles Q7. `BankStep.jsx` is "Open a bank account", a row after Filed on the timeline and a card in Done's next steps; done only when the founder's Mercury is connected and active. Open goes to `open_account_url` from `GET /api/mercury/personal/status`: the Worker builds it from the owner's referral link (`MERCURY_REFERRAL_URL`), else Mercury's public site. No file here names a Mercury host (D715).
- **A company appears when the order says so** (owner Q9): Open company and
  "now appears in Portfolio" are drawn only from `company_uid`, through
  `incorporateAdapter.orderCompany`.
- **Ask draws nothing until #3706's panel exists**, and no field trigger is
  drawn; never on the legal name, identity numbers or signatures.
- **The device draft is a convenience.** Every `localStorage` read and write
  is in try/catch, and a store that throws still lets the flow go on.
- **The formation case defines no option, fact, fee or country** (D6708).
  Options and reasons are the Worker's rule output, availability and fees the
  catalogue's, country names `Intl.DisplayNames` over its ISO codes, and the
  only legal line is the options read's notice. A test fails on a country name
  or a typed amount in the case files.
- **The tracker shows only what the founder's reads carry** (D6709). A held
  case says "We are checking your details" and never why; a duration, a
  closing reason, a filing or a registration fact the read does not carry is
  "Not recorded" or not drawn, never 0 and never guessed. An identity check
  shows its state and has no action. Without `caseUid` the legacy timeline is
  drawn exactly as before.
