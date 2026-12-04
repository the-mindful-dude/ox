# Advanced monitoring adapters

The DNS adapter supports A, AAAA, CNAME, MX and TXT record snapshots. It canonicalizes and sorts answers before hashing, bounds each record set, and treats missing records as an empty set. The TLS adapter performs a certificate-validated TLS handshake on port 443, pins the connection to a previously validated public DNS answer, preserves SNI and reports certificate validity dates and remaining days. It never disables certificate verification.

Both adapters reject IP literals, localhost and local names and validate every resolved A/AAAA answer against private, loopback, link-local, CGNAT, reserved and multicast ranges. The helpers are deliberately separate from HTTP endpoint fetching. Both adapters are connected to the authenticated automation definition API and the shared worker. DNS record changes emit a monitor signal after a baseline exists; TLS certificate warnings and expiry emit condition transitions. The worker is bounded to five monitors per invocation and uses the same durable, version-pinned dispatch queue as other triggers. The Automations UI still needs dedicated DNS/TLS form controls; definitions can currently be created through the authenticated API.

Migration 0035 adds workspace-scoped HTTP monitor check history metadata. Apply only through the normal reviewed migration process; it has not been applied to Neon.

HTTP endpoint monitors also support a constrained JSONPath selector (`$.status`, `$.checks[0].state`) and expected JSON literal. Only property and numeric-index traversal is accepted; no filters, wildcards, recursive descent or executable expressions. HTTP monitor history is workspace-scoped and readable through `/api/automations/{automationId}/monitor-history` with bounded limit and time-window parameters.
