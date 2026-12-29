| Eadwyn Rail Shell | chrome | — (the shell's right rail, no route) | Every page that mounts `ui/WorkerRail.jsx`: the rail (`RailShell.jsx`, `railShell.js`), its settings sheet and its 44px spine (D9834) | {backend} | UPGRADE | D5130 canvas, D9834 part 1 build (#9834): the header, Proposals waiting · n with Review, the four states, the trust line, the settings sheet, the spine with its count, and `operations` on Security, Revenue, Licences and Community. D9834 part 3: the Studio home conversation addendum (ERL-28 to ERL-34) in `PersonalAdvisor.jsx`: whether Eadwyn answers, Explain and Send waiting for it, the kept draft, Copy conversation and named Learn links. D4865: Grow's two ✦ page controls (ERL-19 to ERL-21), the first registered. Left: Recent on this page (#9667's read), the ✦ page controls with the price after pressing and the proposal block (part 2), the availability read and pins stored on the Worker (#5130) |

backend:
- `GET /api/advisor/progress` (the Studio conversation's Retry, part 3)
- `GET /api/ai-budget/me` (the sheet's usage)
- `GET /api/ai-budget/top-up` (Add tokens)
- `GET /api/ai/rail/proposals` (`ai_rail_proposals.ts`, `?page=&status=proposed`, caller only)
- `GET /api/ai/rail` (`ai.ts`, the settings sheet's models)
- `GET /api/ai/rates` (the sheet's guard sentence)
- `PUT /api/ai/rail/mode` (the "Eadwyn on this page" switch)
