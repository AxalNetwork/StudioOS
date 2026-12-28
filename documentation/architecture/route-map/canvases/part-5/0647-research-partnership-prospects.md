| Research partnership prospects (`design/incoming/Research Companies Partnership Prospects Page.dc.html`) | founder, advisor and admin, as Companies is; Track is offered where a company profile offers Add to research | RCN-01 to RCN-03: Track as partnership prospect on a company profile, `/research/prospects`, `/research/prospects/:uid`; RCN-04 to RCN-06: People and the hand-off | `/research/prospects`, `/research/prospects/:uid`; the action on `/research/companies/company/:uid`; a link on `/research` | {backend} | UPGRADE | Canvas landed for #7809 page 5 (D7809-p5), approved by the owner on 2026-12-03 with Q2 A and Q3 A. Built 2026-12-28 by #7857 (D7857): RCN-01 to RCN-03 with their states, tablet, phone and dark frames; the departures are listed in D7857. Left: People and the hand-off (RCN-04 to RCN-06, #7858). |

backend:
- `projects.ts` (the venture label)
- `research_company_directory.ts` (the company's record)
- `research_company_facts.ts` (`GET /api/research/company-directory/:uid/completeness`, each criterion's source and date, D7828)
- `research_partnership_prospects.ts` (`/api/research/partnership-prospects`, D7846)
