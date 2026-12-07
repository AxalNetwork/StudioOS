### Health detail (#9191)

No page or canvas. The public probe and the flags it no longer shows. See D9191.

| Route | Purpose |
| --- | --- |
| `GET /api/health` | Public, rate-limit exempt: `status`, `app`, `runtime` only (`index.ts`) |
| `GET /api/health-detail` | Bindings, GitHub-sync and OAuth-connector flags; a Super Admin or the release bearer token (`routes/health_detail.ts`) |
