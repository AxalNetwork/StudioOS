| Public Site Network and Lists | public | `/resources`, `/directory`, `/circles`, `/jobs`, `/articles` (no new route) | same set | {backend} | UPGRADE | Canvas landed 2026-12-03 (D6981, #6981), boards WS-01 to WS-09. **Built (D7011, #7011): WS-01, WS-02, WS-03, WS-06, WS-07 and WS-09.** The hub, the Directory, Circles and Jobs draw each list as loaded, empty with one next step, Unavailable with Try again, or loading (`components/site/ListStates.jsx`, `pages/site/networkLists.css`); pills, search and filters appear only over rows; a listing opened signed out is Members only. Not in that build: the Articles boards. |

backend:
- `articles.ts`
- `events_public.ts`
- `network_public.ts`
- `public.ts`
- `spinout_lab.ts`
