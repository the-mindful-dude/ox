# GitHub webhook integration

OX supports GitHub's native repository webhook delivery format for `integration_event` automations.

## Configure an automation

1. Create an automation with trigger type **Integration event**.
2. Set **Connector ID** to `github`.
3. Set event types to one or more supported normalized event names:
   - `github.push`
   - `github.pull_request`
   - `github.issues`
   - `github.issue_comment`
   - `github.release`
   - `github.workflow_run`
   - `github.check_run`
   - `github.deployment`
   - `github.deployment_status`
   - `github.create`
   - `github.delete`
   - `github.star`
   - `github.fork`
   - `github.discussion`
4. Create the automation and provision its webhook endpoint from the Automations page. Copy the endpoint URL and signing secret; the secret is displayed only once.
5. In the GitHub repository, open **Settings → Webhooks → Add webhook**:
   - Payload URL: the OX endpoint URL
   - Content type: `application/json`
   - Secret: the one-time OX signing secret
   - SSL verification: enabled
   - Select the events configured in the automation.
6. Send a test delivery from GitHub and inspect the automation dispatch queue in OX.

## Verification and delivery semantics

- OX verifies `X-Hub-Signature-256` as HMAC-SHA256 over the exact raw request body bytes.
- `X-GitHub-Event` is normalized to the `github.<event>` event type. The full GitHub payload, including any `action`, is preserved in the signal payload.
- `X-GitHub-Delivery` is validated as a UUID and used as the idempotency key. GitHub retries with the same delivery ID do not create duplicate signals. The initial GitHub `ping` delivery is signature-verified and acknowledged without creating an automation signal.
- GitHub's native signature mode does not require OX's generic timestamp headers. Generic OX webhooks continue to require their timestamped signature.
- The endpoint accepts only the documented event allowlist. Unsupported events are rejected.
- GitHub deliveries are accepted only for an integration-event automation whose connector ID is `github` and whose event allowlist includes the normalized event.
- Secrets are encrypted at rest, shown only on creation/rotation, and revocable from the Automations page.
- Accepted signals enter the same durable dispatch queue and workspace isolation boundaries as other external events.

Provider-native GitHub App installation flows, automatic repository webhook creation, and subscription lifecycle management are not part of this adapter. Repository webhook creation and event selection are configured in GitHub.
