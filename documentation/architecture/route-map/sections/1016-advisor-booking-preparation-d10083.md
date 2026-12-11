### Advisor booking preparation (#10083)

No page yet. #8732's specialist screen reads it in a later part. A founder's questions and shared links for one booked session. See D10083.

| Route | Purpose |
| --- | --- |
| `GET /api/advisors/bookings/:id/preparation` (and `/api/mentors/…`) | The booking's founder or its advisor reads `recorded` or `not_recorded`. Anyone else gets 404, and a failed read gets 503 `preparation_unavailable` (`routes/advisors_preparation.ts`) |
| `PUT /api/advisors/bookings/:id/preparation` (and `/api/mentors/…`) | Only the booking's founder writes, naming the revision read, while the booking is `pending` or `confirmed` (`routes/advisors_preparation.ts`) |
