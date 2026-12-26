| Research Companies Investment Firms | founder, admin | `/research/funds/organizations/:uid` | `/research/funds/organizations/:uid` → `OrganizationProfile` inside `WorkspaceShell` (`frontend/src/routes/researchOrganizations.jsx`, admitted as `/research/funds` is); the "Managed by" link on `/research/funds/catalog/:id` | {backend} | UPGRADE | `design/incoming/Research Companies Investment Firms Page.dc.html` and `… · Boards.dc.html` (D7809 part 4, boards RCF-00 to RCF-09). **Built (D7855, #7855, part 1):** RCF-01 the organization page and RCF-03 the manager link, with their states, tablet, phone, dark and keyboard. **Left:** RCF-02 the adviser role block on a company profile (#7855, after #7849). RCF-04 and RCF-05 are #7856's. |

backend:
- `research.ts` (`GET /api/research/fund-directory/:uid`, one read per linked fund record)
- `research_organizations.ts` (`GET /api/research/organizations/:uid`, `GET /api/research/organizations/record/fund/:uid`; D7826)
