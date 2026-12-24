# frontend/src/pages/research/packet — decision packets (D10613)

<!-- index: none -->

A decision packet is a frozen summary of a Market study that one named teammate
accepts, returns or declines, built to
`design/incoming/research-report-decision-packet/` (boards RST-36 to RST-46).
Everything is read and written through
`frontend/src/lib/api/researchPackets.js`; the rules are the Worker's, in
`cloudflare-worker/src/routes/research_packets.ts`.

No route is minted here. A packet opens by `?packet=` on two pages that exist:

- `/research/reviews` (Asked to review): the packets that name the reader, and
  the page the reviewer and the recipient see. `&view=compare` and
  `&view=recipient` are the reviewer's other two views.
- the study's Report and monitoring section: the producer's list and desk.

Eadwyn's Tasks tab also lists the packets a member reviews and shows each
one's receipt (`frontend/src/components/advisor/PacketTasks.jsx`). It reads the
reviewer's own routes and never decides.

## The rules for changing it

- The producer's notes are drawn by the desk alone. Never pass them, or a
  return's reason, to anything the recipient's page draws.
- The preview and the frozen summary must hold the same fields: `previewOf`
  here and `renditionOf` in the Worker's service, compared by the test.
- A decision keeps its request id until it is answered. Never send the same
  words again under a new one.
- A record StudioOS has no store for reads Not recorded, never "Not yet".
