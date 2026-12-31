# Workspace membership and invitations

Team workspaces support a controlled membership lifecycle.

## Roles

- **Owner**: can invite any non-owner role, change member roles, revoke invitations and remove non-owner members.
- **Admin**: can invite editor, reviewer and member roles, revoke invitations, and remove non-admin members.
- **Reviewer**: can view the workspace member directory and approve or reject chat tool approval requests raised by other members. Reviewers cannot approve their own requests or manage workspace membership.
- **Editor, member**: can view the workspace member directory. They cannot invite or manage other members and cannot decide chat approvals.
- **Owner protection**: owner membership cannot be removed or changed through the member API. Ownership transfer is not implemented.

## Invitation flow

1. An owner or admin creates an invitation for a normalized email address.
2. OX generates a 256-bit random URL-safe token and stores only its SHA-256 digest.
3. The invitation is bound to one workspace, one email address and one non-owner role. It expires after seven days.
4. The creator copies and shares the link manually. OX does not send invitation emails yet.
5. The invitee signs in with GitHub, then accepts only if the GitHub account email is verified and exactly matches the invitation email. The acceptance page explains and disables the action for an unverified account.
6. Acceptance, membership creation and the workspace activity event are committed in one database transaction. The active workspace cookie is switched to the joined workspace.

Only one pending invitation per workspace/email is allowed. A workspace may have at most 25 unexpired pending invitations. Invitation creation is serialized per workspace so concurrent requests cannot exceed that cap. Revocation invalidates the token immediately.

## API

- `GET /api/workspace/members`: authenticated member directory.
- `GET /api/agent/approvals`: owner/admin/reviewer approval queue; other members see only their own requests.
- `POST /api/agent/approvals/:approvalId/decision`: owner/admin/reviewer decision endpoint with independent-reviewer enforcement.
- `GET /api/workspace/invitations`: owner/admin pending invitation list.
- `POST /api/workspace/invitations`: create an invitation.
- `DELETE /api/workspace/invitations/:id`: revoke a pending invitation.
- `PATCH /api/workspace/members/:userId`: change a role or remove a member.
- `POST /api/workspace/invitations/accept`: accept a token-bound invitation.

All mutations require same-origin requests, bounded JSON request bodies and a current authenticated session. Workspace identity is derived from the authenticated membership and active workspace cookie; client-supplied workspace IDs are not trusted.

## Operational limits

- Invitation links are bearer credentials until accepted, revoked or expired. Share them only with the intended recipient.
- Raw tokens are returned only once when an invitation is created; they are not retrievable from the database.
- Email delivery, invitation reminders, ownership transfer, and a full audit export are not included in this implementation.
- Migration `0064_workspace_invitations.sql` must be applied to each target database before deploying the feature.
