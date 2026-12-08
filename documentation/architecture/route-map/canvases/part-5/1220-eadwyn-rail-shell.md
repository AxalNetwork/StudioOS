| Eadwyn Rail Shell | chrome | — (the shell's right rail, no route) | Every page that mounts `ui/WorkerRail.jsx`: the rail (`RailShell.jsx`, `railShell.js`), its settings sheet and its 44px spine (D9834) | {backend} | UPGRADE | D5130 canvas, D9834 part 1 build (#9834): the header, Proposals waiting · n with Review, the four states, the trust line, the settings sheet, the spine with its count, and `operations` on Security, Revenue, Licences and Community. Left: Recent on this page (#9667's read), the ✦ page controls with the price after pressing and the proposal block (part 2), the Studio home conversation addendum ERL-28 to ERL-34 (part 3), pins stored on the Worker (#5130) |

backend:
- `GET /api/ai-budget/me` (the sheet's usage)
- `GET /api/ai-budget/top-up` (Add tokens)
- `GET /api/ai/rail/proposals` (`ai_rail_proposals.ts`, `?page=&status=proposed`, caller only)
- `GET /api/ai/rail` (`ai.ts`, the settings sheet's models)
- `GET /api/ai/rates` (the sheet's guard sentence)
- `PUT /api/ai/rail/mode` (the "Eadwyn on this page" switch)
