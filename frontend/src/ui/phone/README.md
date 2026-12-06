# Founder phone primitives (D699)

These components follow `design/canvases/integrated/Cycle Overview.dc.html` below
1024px. The sheet is at most 78% tall, its rows are 52px, and page rows are
56px. Every surface carries its own dark colours, checked by
`frontend/test/phone_shell_d699.test.mjs`.

| File | Purpose |
| --- | --- |
| `PhoneBar.jsx` | Back row, title, subheading, and D698's `EadwynButton` from `eadwynLabel` (or `action` in its place). D703's `back.onClick` makes Back a button that calls it, for a page whose Back closes a form or an action. |
| `PhoneRows.jsx` | Group headings and 56px linked or button rows. D700's optional parts: a group's right `action`, `cta` and `note`; a row's `pill` (a `ui/Pill` tone), 7px `bar`, `icon`, `href` and the Not recorded chip's `notRecordedReason`. A row with no link or handler is a plain row with no ›. |
| `PhoneSheet.jsx` | Modal bottom sheet, focus and scroll management, and 52px rows. `initialFocus` (a ref) sets where focus starts (D8682). An optional `scrimClass` replaces the 42% scrim (the Templates filter sheet passes the canvas's 35%, D717 #1854). |
| `CompanySheet.jsx` | Member company choice, creation and visit display. `CompanyVisits` records the last opened cycle per company (`visitToRecord`). |
| `AccountSheet.jsx` | Identity, member account doors and sign out. |
| `PhoneHeader.jsx` | The founder's 52px band: logo, company pill, Studio glyph, bell and initials. The pill opens `CompanySheet`, the initials `AccountSheet`. |
| `PhoneHeader.jsx` — `HeaderForWidth` | Below 1024px mounts the band for a founder and `NarrowHeader` for everyone else (D8682); at 1024px and up the shell's own header. Never two. |
| `PhoneCardList.jsx` | D5075 part 3 (#5075): a table's rows as cards on a phone (`PhoneCardList`: the first column as the title, every other column a `dt`/`dd` pair in the table's order) and `PhoneTableSwitch`, which draws the cards and a View table button (`aria-expanded`, `aria-controls`) on a phone and the table alone elsewhere. |
| `NarrowHeader.jsx` | D8682 (#8682): the signed-in header below 1024px for every role but the founder: ☰, the brand and stage word, ⋯ Shortcuts, the bell and the initials, each a 44px target, and the account sheet (name, role, preview or acting-as line, main's rows, Log Out, release tag). |
| `narrowHeaderModel.js` | D8682: pure. The account rows by held licence, the account and bell labels, the Shortcuts by role, the release word and footer, and the preview or acting-as line. |
| `useDrawerDialog.js` | D8682: the shell's drawer below 1024px as the "Workspace menu" dialog: focus to Close, Tab kept inside, Escape and focus back to its opener, inert while closed. Re-exported by `PhoneHeader.jsx`. |
| `usePhoneWidth.js` | One hook for the shared 1024px width rule. It takes an optional query; `BELOW_MD_QUERY`, `(max-width: 767px)`, is the Templates tab's `md` rule (D717, #1854). |
| `tabletTier.js` | D4846 part 2 (#6032, BD14 B): pure. The tablet tier, 768px to 1023px (`TABLET_QUERY`, `layoutTier`, `tabletFrom`), and the overview's tablet classes. `usePhoneWidth.js`'s `useTabletWidth(enabled)` reads it; a cycle whose def names `tabletPages` (Build) draws its desktop pages there. |

The band is the same in light and dark mode: white type on the Lab band
illustration under the canvas's gradient (D699 decision 8).
