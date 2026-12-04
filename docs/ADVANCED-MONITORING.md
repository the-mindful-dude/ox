# Advanced monitoring adapters

The DNS adapter supports A, AAAA, CNAME, MX and TXT record snapshots. It canonicalizes and sorts answers before hashing, bounds each record set, and treats missing records as an empty set. The TLS adapter performs a certificate-validated TLS handshake on port 443, pins the connection to a previously validated public DNS answer, preserves SNI and reports certificate validity dates and remaining days. It never disables certificate verification.

Both adapters reject IP literals, localhost and local names and validate every resolved A/AAAA answer against private, loopback, link-local, CGNAT, reserved and multicast ranges. The helpers are deliberately separate from HTTP endpoint fetching. They are not yet connected to automation scheduling or UI; integration must use the shared version-pinned dispatch pipeline.

Migration 0035 adds workspace-scoped HTTP monitor check history metadata. Apply only through the normal reviewed migration process; it has not been applied to Neon.
