# Workspace model

OX treats a workspace as the tenant boundary for operational data, agents, automations and integrations.

## Identity and membership

- Every authenticated account receives one personal workspace on first access.
- A user may create additional workspaces for a team, client or project.
- The creator becomes the initial owner and receives a row in `workspace_members`.
- Workspace membership, not a client-supplied identifier or role, is the authority for access.
- The current account limit is 20 workspace memberships. This is a product guardrail, not a billing entitlement.

## Active workspace selection

The web client switches workspaces through the authenticated `POST /api/workspace` endpoint. The server verifies that the signed-in user is a member of the requested workspace before setting the `ox-workspace` HttpOnly, SameSite=Lax cookie.

The active-workspace resolver reads that cookie on the server and joins it to `workspace_members` for the current user. An invalid, stale or unauthorized slug is ignored; the resolver falls back to the user's personal workspace. The browser never receives authority to set a workspace role or membership.

Workspace-aware routes use this resolver for their tenant scope. Routes that accept an explicit workspace identifier must continue to validate it against the authenticated principal rather than trusting the identifier.

## Creation lifecycle

1. Validate and normalize the workspace name.
2. Generate a URL-safe slug with a random suffix to avoid collisions and leaking predictable identifiers.
3. Insert the workspace and owner membership in one database transaction.
4. Append a `workspace.created` activity event in the same transaction.
5. Set the active workspace cookie only after the transaction succeeds.

Workspace creation does not implicitly invite other users. Invitation lifecycle, role changes, member removal, ownership transfer and workspace deletion require separate audited workflows and are not represented as implemented.

## UI and theme behavior

The global application header contains the product mark, active workspace switcher, current section, search, notifications, theme control and account menu. Workspace creation and switching are exposed from the workspace switcher; account, workspace and notification settings are grouped under the account menu.

Theme selection is persisted locally and applied to the document root. This matters because Radix menus, selects, tooltips and dialogs render through portals outside the workspace shell; document-level theme tokens ensure those surfaces use the same palette as the page.
