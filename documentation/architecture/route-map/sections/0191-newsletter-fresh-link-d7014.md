### Newsletter fresh link (D7014, #7014)

Worker route in `routes/newsletter_fresh_link.ts`, beside D810's `routes/newsletter.ts`; the client is `newsletterApi.freshLink` in `lib/api/newsletter.js`. No screen calls it yet: the no-token confirm and preferences pages take it when the WEB canvas lands (#6982). It shares the `newsletter_public` rate-limit bucket (10 a minute per IP, fails closed).

| Route | Who | What it answers |
| --- | --- | --- |
| `POST /api/newsletter/fresh-link` | anyone (Turnstile) | Takes `{ email, turnstileToken, hp }`. A pending address gets a new single-use confirm link (the old one stops working); a confirmed address gets its preferences link. An unknown, unsubscribed, bounced, complained, paced or honeypot request sends nothing and creates nothing. Every case answers the same 200 `{ ok, message }`. Bad address 400 `invalid_email`; failed challenge 403 `turnstile_failed`. |
