### Distribution Newsletter (D4495, #4495; part of #3722)

`/grow/distribution/newsletter` uses #4484's Distribution shell; `CycleRoute`
renders `NewsletterTab.jsx` for `tab="newsletter"`. It reads
`parts.from_beehiiv` of `GET /api/cycles/grow/modules/distribution`
(`cycle_grow.ts`, `services/beehiiv/grow.ts`). A founder's newsletter never
reads or writes `/api/newsletter` (D810, Axal's own newsletter).

- **Not connected (DS6, D10822):** one card with one action, Connect Beehiiv,
  which opens `/account/connectors/beehiiv`. `own_connection` tells a member
  who must connect from one who is connected and has a publication to choose.
- **Connected (GR-34, GR-35, D8820):** the publication, its results, the
  recent issues, the publication picker and the draft composer.
- D6106 (#6106): From Beehiiv (`#from-beehiiv`) is drawn below the tab's own
  cards. While nothing is connected, that address lands on the DS6 card.
