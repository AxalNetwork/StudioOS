| Paid Service Qualification (`design/incoming/offers-paid-service-qualification/`) | partner (own firm), admin | `/offers/testing` (the comparisons; `?comparison=` opens one), `/delivery/deliverables` (the commercial record) | QV-01 to QV-07 with their dark twins, phone QV-10 to QV-16 and the states of QV-20 (D10654 part 3) | {backend} | UPGRADE | D10654 canvas, D10654 parts 2 and 3 build (#10654). Left: sending an approved version to the buyer and recording its acceptance, which wait on #10613. |

backend:
- `GET /api/partner/service-comparisons/:uid/preview` (what a buyer would see)
- `GET /api/partner/service-comparisons/:uid` (one version; `?version=`, `?cases=`)
- `GET /api/partner/service-comparisons/approvers` (colleagues who can approve)
- `GET /api/partner/service-comparisons/commercial` (the commercial record)
- `GET /api/partner/service-comparisons` (`partner_service_comparisons.ts`, the firm's comparisons)
- `POST /api/partner/service-comparisons/:uid/decisions` (request, withdraw, approve, refuse, decline)
- `POST /api/partner/service-comparisons/:uid/progress` (cases delivered and measured)
- `POST /api/partner/service-comparisons/:uid/sales` (the pilot or a repeat purchase)
- `POST /api/partner/service-comparisons/:uid/versions` (the next version)
- `POST /api/partner/service-comparisons` (a new comparison)
