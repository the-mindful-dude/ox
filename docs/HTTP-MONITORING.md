# HTTPS endpoint monitoring

OX supports HTTP endpoint monitors through the existing `monitor_condition` trigger. The monitor evaluates a public HTTPS endpoint and emits a durable automation signal when a configured condition transitions or response content changes.

## Configuration

Create an automation with trigger type **Monitor condition**, then choose **HTTPS endpoint**.

- **Endpoint URL:** HTTPS URL on the standard port (443). Hostnames must be fully qualified; IP literals, localhost and `.local` names are rejected.
- **Check interval:** 5–1,440 minutes. The worker only checks a monitor after its interval is due.
- **Expected status:** exact HTTP status code; defaults to 200.
- **Maximum latency:** optional threshold in milliseconds.
- **Required response text:** optional literal substring that must appear in the response.
- **Content changes:** optionally emit a signal when the response body hash changes after the initial baseline.

The first successful response establishes the content baseline. Condition alerts are emitted on transitions into or out of a failing state rather than on every poll.

## Request security limits

- HTTPS only; standard port 443 only. No custom headers, credentials, cookies, request bodies or user-controlled methods.
- DNS is resolved before each probe. Every returned A/AAAA address is checked; private, loopback, link-local, carrier-grade NAT, multicast, reserved or otherwise blocked answers reject the probe.
- The HTTPS socket is pinned to a validated DNS result, preventing a second DNS lookup from enabling DNS-rebinding SSRF.
- Redirects are never followed. TLS certificate verification remains enabled and SNI uses the original hostname.
- Request timeout is 5 seconds; response bodies are capped at 64 KiB and headers at 8 KiB.
- Only the hostname and bounded status/latency/error metadata are included in signals. URL query strings and response bodies are not persisted.

## Scheduling

The existing Vercel Hobby-compatible cron runs daily. The configured interval is enforced whenever the worker runs, but a five-minute interval does not create five-minute execution by itself. For higher-frequency monitoring, configure an external scheduler to POST to `/api/cron/automation-dispatch` with the `AUTOMATION_WORKER_SECRET` bearer token. No external scheduler is provisioned by this change.

The worker processes a bounded batch per invocation, claims each due monitor slot before network I/O, and stores the latest check state in `workspace_http_monitor_states`.
