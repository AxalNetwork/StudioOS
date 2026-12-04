| Public Site Firm Team and Contact | public | `/about`, `/team`, `/contact`, `/newsletter`, `/newsletter/confirm`, `/newsletter/preferences` (no new route) | same set | {backend} | UPGRADE | Canvas landed 2026-12-03 (D6982, #6982; owner option A), boards WEB-01 to WEB-09. **Contact and newsletter built (D7014-p2, #7014), WEB-03 to WEB-06:** `/contact` (`pages/ContactPage.jsx`) has the eight topic pills as a radio group, each selectable by `?topic=` with its own question, General for no or an unknown topic, organisation optional, no link field, "We read every message.", and the Sending, Sent ("Thanks. We have your message about [topic].") and Failed states; `/newsletter` has the cadence line; `/newsletter/confirm` and `/newsletter/preferences` without a valid link offer "Email me a fresh link →" over `POST /api/newsletter/fresh-link` (D7014). Still UPGRADE: Firm and Team (WEB-01, WEB-02, WEB-07, WEB-08, #7013), the buttons on other pages that should open Contact with their topic, and "Read a sample issue" (no public read of a past issue). |

backend:
- `contact.ts`
- `newsletter.ts`
- `newsletter_fresh_link.ts`
- `team_public.ts`
