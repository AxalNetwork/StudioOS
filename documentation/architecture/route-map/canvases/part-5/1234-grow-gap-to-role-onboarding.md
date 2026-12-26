| Gap to role and onboarding (`grow-gap-to-role-onboarding/`) | founder | `/grow/talent`, `/build/team` | `/grow/talent`: the "Unmet delivery needs" card (`pages/founder/TalentGaps.jsx`) | {backend} | UPGRADE | D10637 canvas, part 1 build (#10637): HG01's list of uncovered functions from Team › Coverage and Defer with a date and a reason, HG08 step 1 on a phone and HG07's states for the card. Left: Reassign with acceptance (#10630), the role request, comparison, invitation, private applicants and onboarding (HG02 to HG06) |

backend:
- `GET /api/grow/talent-gaps` (`grow_talent_gaps.ts`, `?project=`, the venture's company members)
- `POST /api/grow/talent-gaps/defer` (the company's editors)
