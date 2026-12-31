# ADR 0006: Fail closed for chat actions requiring approval

- Status: Accepted
- Date: 2026-12-31

## Context

The versioned action catalogue marks internal workspace writes such as research brief and content draft creation as requiring an independent reviewer. Automation execution persists revision/input-bound approval decisions and checks them before claiming an action. The direct chat tool path previously authorized these writes using workspace role and autonomy alone, without consulting the action's approval policy.

This allowed a chat invocation to bypass an approval requirement declared by the same shared action contract.

## Decision

- Chat model tool exposure and server-side invocation must both reject an action when approvalRequired is true or approvalPolicy is not none.
- The denial is explicit (approval_required) and is surfaced in capability discovery.
- Workspace role and prepare autonomy do not substitute for an independent approval.
- Until chat has a durable approval request, decision, input/version binding, expiry, audit and resume lifecycle, approval-bound chat actions remain unavailable. Read actions with no approval requirement remain available under their existing role and autonomy policy.
- Automation continues to use its existing persisted step-approval lifecycle. Reserved external publishing remains unavailable.

## Consequences

This closes the direct-chat approval bypass without weakening the automation approval implementation. It temporarily prevents chat from creating approval-bound internal records; restoring those capabilities requires implementing the durable chat approval lifecycle rather than relaxing this gate.
