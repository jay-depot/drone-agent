---
'drone-gateway': patch
'drone-coordinator': patch
---

drone-gateway: the swarm-console list commands now page by default (50 rows) and refuse a reply larger than 20,000 characters. `swarm.session.list` hides archived sessions unless `--include-archived` is given.
drone-coordinator: `GET /api/sessions` hides archived sessions by default. Use `?includeArchived=1` to include them. A `limit` of 0 now returns no rows.
