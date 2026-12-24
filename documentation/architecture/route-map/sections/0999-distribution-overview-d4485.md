### Distribution Overview data (#4485, part of #3722)

| Route | Purpose |
| --- | --- |
| `GET /api/cycles/grow/distribution/overview?project=&week=` | Existing Grow venture read gate; six honest KPIs, active campaigns, ISO-week content, writer-scoped replies and personal connection status |

Current-month CPL uses current-month spend and leads (owner choice A).
Campaign-window spend remains separate for budget usage. Null and unreadable
blocks retain their reasons. The client is in the existing cycleWrites factory.
DS1 Overview is the whole page through #4484's shell. D6106 (#6106) moved the old
module tools to their tabs; `ChannelSummary.jsx` draws the Distribution module
read's channel rows, and that read failing leaves the DS1 cards drawn.
