"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, MailPlus, Shield, Trash2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isWorkspaceInvitationRole, type WorkspaceInvitationRole } from "@/lib/workspace-invitations";

type Member = { userId: string; name: string; email: string; role: "owner" | WorkspaceInvitationRole; joinedAt: string };
type Invitation = { id: string; email: string; role: WorkspaceInvitationRole; expiresAt: string; createdAt: string; invitedByName: string | null };

const roleLabels: Record<Member["role"], string> = {
  owner: "Owner", admin: "Admin", editor: "Editor", reviewer: "Reviewer", member: "Member",
};

function dateLabel(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function WorkspaceMembersPanel({ role, isPersonal }: { role: string; isPersonal: boolean }) {
  const canManage = role === "owner" || role === "admin";
  const canChangeRoles = role === "owner";
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<WorkspaceInvitationRole>("member");
  const [inviteLink, setInviteLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (isPersonal) { setLoading(false); return; }
    try {
      const memberResponse = await fetch("/api/workspace/members", { cache: "no-store" });
      const memberPayload = await memberResponse.json().catch(() => ({})) as { members?: Member[]; error?: string };
      if (!memberResponse.ok) throw new Error(memberPayload.error ?? "Unable to load workspace members.");
      setMembers(memberPayload.members ?? []);
      if (canManage) {
        const invitationResponse = await fetch("/api/workspace/invitations", { cache: "no-store" });
        const invitationPayload = await invitationResponse.json().catch(() => ({})) as { invitations?: Invitation[]; error?: string };
        if (!invitationResponse.ok) throw new Error(invitationPayload.error ?? "Unable to load invitations.");
        setInvitations(invitationPayload.invitations ?? []);
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load workspace access.");
    } finally { setLoading(false); }
  }, [canManage, isPersonal]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !email.trim()) return;
    setBusy(true); setError(""); setNotice(""); setInviteLink(""); setCopied(false);
    try {
      const response = await fetch("/api/workspace/invitations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role: inviteRole }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; invitePath?: string };
      if (!response.ok || !payload.invitePath) throw new Error(payload.error ?? "Unable to create invitation.");
      setInviteLink(window.location.origin + payload.invitePath);
      setEmail("");
      setNotice("Invitation created. Copy and share this link with the invited person.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create invitation."); }
    finally { setBusy(false); }
  }

  async function copyInviteLink() {
    if (!inviteLink) return;
    try { await navigator.clipboard.writeText(inviteLink); setCopied(true); }
    catch { setError("Clipboard access was blocked. Select and copy the invitation link manually."); }
  }

  async function changeRole(userId: string, nextRole: string) {
    if (!isWorkspaceInvitationRole(nextRole) || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/workspace/members/${encodeURIComponent(userId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "change_role", role: nextRole }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Unable to update member role.");
      setNotice("Member role updated.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to update member role."); }
    finally { setBusy(false); }
  }

  async function removeMember(member: Member) {
    if (busy || member.role === "owner") return;
    if (!window.confirm(`Remove ${member.name} from this workspace? Their workspace access will end immediately.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/workspace/members/${encodeURIComponent(member.userId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove" }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Unable to remove workspace member.");
      setNotice("Member access removed.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to remove workspace member."); }
    finally { setBusy(false); }
  }

  async function revokeInvitation(invitation: Invitation) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/workspace/invitations/${encodeURIComponent(invitation.id)}`, { method: "DELETE" });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Unable to revoke invitation.");
      setNotice("Invitation revoked. Its link can no longer be used.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to revoke invitation."); }
    finally { setBusy(false); }
  }

  return (
    <Card className="workspace-members-card">
      <CardHeader>
        <div className="workspace-members-heading">
          <div className="workspace-members-icon"><Users size={17} /></div>
          <div><CardTitle>Members & access</CardTitle><CardDescription>Manage who can access this workspace and what they can do.</CardDescription></div>
          <Badge variant="outline">{isPersonal ? "Personal" : `${members.length} members`}</Badge>
        </div>
      </CardHeader>
      <CardContent className="workspace-members-content">
        {isPersonal ? <div className="workspace-members-empty">Team invitations are available in team workspaces. Create a team workspace to collaborate with other accounts.</div> : <>
          {canManage && <form className="workspace-invite-form" onSubmit={(event) => void createInvitation(event)}>
            <div className="workspace-invite-fields">
              <div className="workspace-invite-email"><Label htmlFor="workspace-invite-email">Invite by email</Label><Input id="workspace-invite-email" type="email" autoComplete="off" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="colleague@example.com" /></div>
              <div className="workspace-invite-role"><Label htmlFor="workspace-invite-role">Workspace role</Label>
                <Select value={inviteRole} onValueChange={(value) => setInviteRole(value as WorkspaceInvitationRole)}>
                  <SelectTrigger id="workspace-invite-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {canChangeRoles && <SelectItem value="admin">Admin</SelectItem>}
                    <SelectItem value="editor">Editor</SelectItem><SelectItem value="reviewer">Reviewer</SelectItem><SelectItem value="member">Member</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={busy || !email.trim()}><MailPlus size={14} /> {busy ? "Working…" : "Create invite"}</Button>
            </div>
            <p className="workspace-invite-note">Links expire after 7 days and can be accepted only by a signed-in GitHub account with the invited email address. OX does not send invitation emails yet; share the generated link directly.</p>
          </form>}
          {inviteLink && <div className="workspace-invite-link"><div><strong>Invitation link</strong><span>{inviteLink}</span></div><Button type="button" size="sm" variant="outline" onClick={() => void copyInviteLink()}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy link"}</Button></div>}
          {error && <p className="workspace-members-message is-error" role="alert">{error}</p>}
          {notice && <p className="workspace-members-message" role="status">{notice}</p>}
          <div className="workspace-members-section">
            <div className="workspace-members-section-heading"><strong>Workspace members</strong><span>{members.length}</span></div>
            {loading ? <p className="workspace-members-empty">Loading members…</p> : members.length === 0 ? <p className="workspace-members-empty">No members found.</p> : members.map((member) => {
              const canRemove = canManage && member.role !== "owner" && (role === "owner" || member.role !== "admin");
              return <div className="workspace-member-row" key={member.userId}>
                <div className="workspace-member-avatar">{member.name.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "?"}</div>
                <div className="workspace-member-identity"><strong>{member.name}</strong><span>{member.email}</span><small>Joined {dateLabel(member.joinedAt)}</small></div>
                {member.role === "owner" ? <Badge variant="outline"><Shield size={11} /> Owner</Badge> : canChangeRoles ? <Select value={member.role} disabled={busy} onValueChange={(value) => void changeRole(member.userId, value)}><SelectTrigger className="workspace-member-role"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="editor">Editor</SelectItem><SelectItem value="reviewer">Reviewer</SelectItem><SelectItem value="member">Member</SelectItem></SelectContent></Select> : <Badge variant="outline">{roleLabels[member.role]}</Badge>}
                {canRemove && <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${member.name}`} disabled={busy} onClick={() => void removeMember(member)}><Trash2 size={14} /></Button>}
              </div>;
            })}
          </div>
          {canManage && <div className="workspace-members-section">
            <div className="workspace-members-section-heading"><strong>Pending invitations</strong><span>{invitations.length}</span></div>
            {invitations.length === 0 ? <p className="workspace-members-empty">No pending invitations.</p> : invitations.map((invitation) => <div className="workspace-invitation-row" key={invitation.id}>
              <div><strong>{invitation.email}</strong><span>{roleLabels[invitation.role]} · Expires {dateLabel(invitation.expiresAt)}</span></div>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void revokeInvitation(invitation)}>Revoke</Button>
            </div>)}
          </div>}
        </>}
      </CardContent>
    </Card>
  );
}
