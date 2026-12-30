# Formation

HQ's formation console, Programs › Formation at `/admin/formation` (D6701,
#6701; D6702, #6702), built to `design/incoming/HQ Formation Console Page.dc.html`.
The routes are in `../../../routes/formation.jsx`. Any HQ admin opens them; a
branch reads a refusal.

Mounted (D6701):

- `FormationShell.jsx`: the header, the tab list and the Refused state. A new
  tab is one `HeaderTab` here and one route beside the others.
- `FormationQueue.jsx`: Cases, the queue with its saved views and filters.
- `FormationCase.jsx`: one case, with its three columns, eleven stages and records.
- `formationSheets.jsx`: the case's action sheets, one frame for them all.
- `FormationFilings.jsx`: every filing by its state.
- `formationConsoleModel.js`: the words and rules of the four above, pure.
- `formationConsoleParts.jsx`: the party glyph, the age band and a block that
  fails alone.

Mounted (D6702; `D6702-p2.md` for the addresses):

- `FormationEditorPages.jsx`: the one page file of the five editors below. It
  reads the address and the account; an editor reads neither.
- `FormationPartners.jsx`, `FormationPartner.jsx`: the partner directory and page.
- `FormationCatalogue.jsx`, `FormationFormEditor.jsx`: the catalogue and one form.
- `FormationRules.jsx`: scenarios, rules, review and publish.
- `formationEditorsModel.js`, `formationEditorParts.jsx`: their rules and parts,
  which the console shares.

A file here holds one screen, or the rules several screens share. A rule goes in
a model file, where a test reads it without mounting. The Worker decides every
write; a screen only says beforehand what it would refuse.
