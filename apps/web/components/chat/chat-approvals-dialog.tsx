"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";

type Approval = {
  approvalId: string;
  runId: number;
  conversationId: number;
  toolName: string;
  actionId: string;
  actionVersion: number;
  actionTitle: string;
  inputSnapshot: Record<string, unknown>;
  requestedByUserId: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decisionComment: string;
  expiresAt: string;
  decidedAt: string | null;
  createdAt: string;
  expired: boolean;
  canDecide: boolean;
};

const STATUS_LABELS: Record<Approval["status"], string> = {
  pending: "Awaiting review",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
};

export function ChatApprovalsMenuItem() {
  const [open, setOpen] = useState(false);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decisionComments, setDecisionComments] = useState<Record<string, string>>({});

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/agent/approvals", { cache: "no-store" });
      const payload = await response.json() as { approvals?: Approval[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "Approval requests could not be loaded.");
      setApprovals(payload.approvals ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Approval requests could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadApprovals();
  }, [loadApprovals, open]);

  async function decide(approval: Approval, decision: "approved" | "rejected") {
    if (!approval.canDecide || busyApprovalId) return;
    setBusyApprovalId(approval.approvalId);
    setError(null);
    setNotice(null);
    try {
      const comment = decisionComments[approval.approvalId]?.trim();
      const response = await fetch("/api/agent/approvals/" + approval.approvalId + "/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, ...(comment ? { comment } : {}) }),
      });
      const payload = await response.json().catch(() => ({})) as {
        error?: string;
        approval?: { status?: string };
      };
      if (!response.ok) throw new Error(payload.error || "The approval decision could not be recorded.");
      setNotice(payload.approval?.status === "expired"
        ? "The request expired before the decision was recorded."
        : decision === "approved" ? "Approval recorded." : "Rejection recorded.");
      setDecisionComments((current) => {
        const next = { ...current };
        delete next[approval.approvalId];
        return next;
      });
      await loadApprovals();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The approval decision could not be recorded.");
    } finally {
      setBusyApprovalId(null);
    }
  }

  const pendingCount = approvals.filter((approval) => approval.status === "pending" && !approval.expired).length;
  return <>
    <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setOpen(true); }}>
      <ClipboardCheck size={15} /> Approval requests
      <span className="ox-chat-menu-hint">{pendingCount ? pendingCount + " pending" : "Review history"}</span>
    </DropdownMenuItem>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="ox-chat-approvals-dialog">
        <DialogHeader>
          <DialogTitle>Approval requests</DialogTitle>
          <DialogDescription>Review exact proposed workspace actions. Only a different workspace owner, admin or designated reviewer can approve or reject a request.</DialogDescription>
        </DialogHeader>
        <div className="ox-chat-approvals-list">
          <div className="ox-chat-approval-heading">
            <strong>Recent requests</strong>
            <Button type="button" size="sm" variant="ghost" onClick={() => void loadApprovals()} disabled={loading}>
              <RefreshCw size={14} /> Refresh
            </Button>
          </div>
          {loading && <p className="ox-chat-menu-hint">Loading approval requests…</p>}
          {!loading && approvals.length === 0 && <p className="ox-chat-menu-hint">No chat approval requests are available in this workspace.</p>}
          {approvals.map((approval) => <article className="ox-chat-approval-item" key={approval.approvalId}>
            <div className="ox-chat-approval-heading">
              <strong>{approval.actionTitle}</strong>
              <span>{approval.status === "pending" && approval.expired ? "Expired" : STATUS_LABELS[approval.status]}</span>
            </div>
            <p>{approval.actionId} · v{approval.actionVersion} · Run {approval.runId}</p>
            <small>Requested {new Date(approval.createdAt).toLocaleString()} · Expires {new Date(approval.expiresAt).toLocaleString()}</small>
            <details>
              <summary>Inspect exact proposed input</summary>
              <pre>{JSON.stringify(approval.inputSnapshot, null, 2)}</pre>
            </details>
            {approval.status === "pending" && approval.expired && <p className="ox-chat-approval-wait">Expired. The workflow will resume without executing this action.</p>}
            {approval.status === "pending" && approval.canDecide && <div className="ox-chat-approval-note">
              <label htmlFor={"approval-note-" + approval.approvalId}>Review note (optional)</label>
              <Textarea
                id={"approval-note-" + approval.approvalId}
                value={decisionComments[approval.approvalId] ?? ""}
                onChange={(event) => setDecisionComments((current) => ({ ...current, [approval.approvalId]: event.target.value }))}
                maxLength={2000}
                rows={3}
                placeholder="Record the reason for your decision."
                aria-describedby={"approval-note-count-" + approval.approvalId}
              />
              <small id={"approval-note-count-" + approval.approvalId}>{(decisionComments[approval.approvalId] ?? "").length}/2,000 characters. The note is retained with the decision.</small>
            </div>}
            {approval.status === "pending" && approval.canDecide && <div className="ox-chat-approval-actions">
              <Button type="button" size="sm" onClick={() => void decide(approval, "approved")} disabled={busyApprovalId !== null}>
                {busyApprovalId === approval.approvalId ? <Loader2 size={14} className="animate-spin" /> : null}
                Approve
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void decide(approval, "rejected")} disabled={busyApprovalId !== null}>Reject</Button>
            </div>}
            {approval.status === "pending" && !approval.expired && !approval.canDecide && <p className="ox-chat-approval-wait">Only an independent owner, admin or designated reviewer can decide this request. The requester cannot approve it.</p>}
            {approval.decisionComment && <p className="ox-chat-approval-wait">Review note: {approval.decisionComment}</p>}
            <a className="ox-chat-approval-open" href={"/workspace/c/" + approval.conversationId}>
              Open conversation <ExternalLink size={12} />
            </a>
          </article>)}
          {notice && <p className="ox-chat-notice" role="status">{notice}</p>}
          {error && <p className="ox-chat-error" role="alert">{error}</p>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
