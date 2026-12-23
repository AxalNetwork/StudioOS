# `frontend/src/components/site/`

The public site's shared pieces: the frame, the stylesheet and the blocks its
pages draw. The pages are in `frontend/src/pages/site/` and
`frontend/src/pages/`; the header and footer are `PublicNav.jsx` and
`PublicFooter.jsx`, one folder up.

| File | What it is |
| --- | --- |
| `SitePage.jsx` | The frame of a public page: header, `<main>`, newsletter block, footer |
| `site.css` | The tokens and shared classes, scoped to `.ax-site` and `.ax-site-chrome` (D674) |
| `SiteBlocks.jsx` | Heading, card, pill and closing-band blocks |
| `NetworkSubNav.jsx` | The Network section's own bar |
| `ListStates.jsx` | A public list's empty, no-match, Unavailable and loading states, with its pills and search (D7011) |
| `LabProgramCard.jsx` | The Spin-Out Lab's open cohort on `/events`, from the cohort record (D6992) |
| `NewsletterSignup.jsx`, `newsletter.css` | The newsletter block and form (D813) |

To add one: draw it on more than one public page first, scope its CSS under
`.ax-site`, and take every colour and face from `site.css`. The public site is
light only. A failed read is never drawn as an empty list.
