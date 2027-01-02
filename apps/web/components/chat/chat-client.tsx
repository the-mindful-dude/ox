"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Sparkles } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChatComposer } from "./chat-composer";
import type { ComposerAttachment } from "@/lib/agent/composer-attachments";
import { ConversationHistoryDialog, type ChatConversationSummary } from "./conversation-history-dialog";
import { createRequestGeneration, isConversationRouteChange } from "@/lib/async-request-generation";
import "./chat.css";

type MessageAttachment = { id: string; name: string; contentType: string; size: number; downloadUrl: string };
type ChatMessage = { id: number; role: "user" | "assistant" | "system" | "tool"; content: string; metadata?: { attachments?: MessageAttachment[] }; createdAt: string };
type AgentToolApproval = { approvalId: string; toolName: string; actionTitle: string; actionId: string; actionVersion: number; inputSnapshot: Record<string, unknown>; expiresAt: string; expired: boolean; canDecide: boolean };
type AgentRun = { id: number; conversationId: number; status: string; resultSummary?: string | null; errorCode?: string | null; cancelRequestedAt?: string | null; pendingApproval?: AgentToolApproval | null };
type PendingMessage = { key: string; content: string; attachmentIds: string[] };
const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_approval"]);
const STARTER_PROMPTS = [
  { title: "Compare options", prompt: "Compare these options using my constraints. Explain the trade-offs and identify the strongest choice: " },
  { title: "Build a plan", prompt: "Turn this goal into a practical plan with milestones, dependencies and next actions: " },
  { title: "Review a process", prompt: "Review this process for bottlenecks, risks and opportunities to improve it: " },
  { title: "Prepare a briefing", prompt: "Prepare a concise briefing that separates verified facts, assumptions and open questions about: " },
];

export function ChatClient({ initialConversationId = null }: { initialConversationId?: number | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const conversationRouteBase = pathname?.replace(/\/\d+$/, "") || "/workspace/c";
  const [conversationId, setConversationId] = useState<number | null>(initialConversationId);
  const [conversationTitle, setConversationTitle] = useState("New conversation");
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false);
  const [referencedConversations, setReferencedConversations] = useState<Array<Pick<ChatConversationSummary, "id" | "title">>>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [approvalDecisionBusy, setApprovalDecisionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingMessage = useRef<PendingMessage | null>(null);
  const conversationCreationKey = useRef<string | null>(null);
  const messageViewport = useRef<HTMLDivElement | null>(null);
  const activeConversationId = useRef<number | null>(initialConversationId);
  activeConversationId.current = conversationId;
  const historyRequests = useRef(createRequestGeneration());
  const messageRequests = useRef(createRequestGeneration());
  const runRequests = useRef(createRequestGeneration());

  const loadConversations = useCallback(async () => {
    const request = historyRequests.current.begin();
    setLoadingMoreConversations(false);
    const response = await fetch("/api/agent/conversations?limit=30", { cache: "no-store" });
    if (!historyRequests.current.isCurrent(request)) return;
    if (!response.ok) throw new Error("Conversation history is temporarily unavailable.");
    const payload = await response.json() as { conversations: ChatConversationSummary[]; nextCursor: string | null; hasMore: boolean };
    if (historyRequests.current.isCurrent(request)) {
      setConversations(payload.conversations);
      setHistoryCursor(payload.nextCursor);
      setHasMoreConversations(payload.hasMore);
    }
  }, []);


  const loadMoreConversations = useCallback(async () => {
    if (!historyCursor || !hasMoreConversations || loadingMoreConversations) return;
    const request = historyRequests.current.begin();
    setLoadingMoreConversations(true);
    try {
      const response = await fetch("/api/agent/conversations?limit=30&cursor=" + encodeURIComponent(historyCursor), { cache: "no-store" });
      if (!historyRequests.current.isCurrent(request)) return;
      if (!response.ok) throw new Error("Older conversations could not be loaded.");
      const payload = await response.json() as { conversations: ChatConversationSummary[]; nextCursor: string | null; hasMore: boolean };
      if (!historyRequests.current.isCurrent(request)) return;
      setConversations((current) => {
        const existing = new Set(current.map((conversation) => conversation.id));
        return [...current, ...payload.conversations.filter((conversation) => !existing.has(conversation.id))];
      });
      setHistoryCursor(payload.nextCursor);
      setHasMoreConversations(payload.hasMore);
    } catch (cause) {
      if (historyRequests.current.isCurrent(request)) {
        setError(cause instanceof Error ? cause.message : "Older conversations could not be loaded.");
      }
    } finally {
      if (historyRequests.current.isCurrent(request)) setLoadingMoreConversations(false);
    }
  }, [hasMoreConversations, historyCursor, loadingMoreConversations]);

  const loadMessages = useCallback(async (id: number) => {
    if (activeConversationId.current !== id) return;
    const request = messageRequests.current.begin();
    const response = await fetch(`/api/agent/conversations/${id}/messages`, { cache: "no-store" });
    if (!messageRequests.current.isCurrent(request)) return;
    if (!response.ok) throw new Error(response.status === 404
      ? "This conversation is unavailable in the current workspace."
      : "Conversation messages could not be loaded.");
    const payload = await response.json() as { conversation: { id: number; title: string }; messages: ChatMessage[] };
    if (!messageRequests.current.isCurrent(request) || activeConversationId.current !== id) return;
    setConversationTitle(payload.conversation.title);
    setMessages(payload.messages);
  }, []);

  const loadActiveRun = useCallback(async (id: number) => {
    if (activeConversationId.current !== id) return;
    const request = runRequests.current.begin();
    const response = await fetch("/api/agent/runs", { cache: "no-store" });
    if (!runRequests.current.isCurrent(request) || !response.ok) return;
    const payload = await response.json() as { runs: AgentRun[] };
    if (!runRequests.current.isCurrent(request) || activeConversationId.current !== id) return;
    const run = payload.runs.find((candidate) => candidate.conversationId === id && ACTIVE_RUN_STATUSES.has(candidate.status));
    if (run?.status === "waiting_for_approval") {
      const detail = await fetch("/api/agent/runs/" + run.id, { cache: "no-store" });
      if (detail.ok && runRequests.current.isCurrent(request) && activeConversationId.current === id) {
        const detailPayload = await detail.json() as { run: AgentRun; pendingApproval?: AgentToolApproval | null };
        setActiveRun({ ...detailPayload.run, pendingApproval: detailPayload.pendingApproval ?? null });
        return;
      }
    }
    setActiveRun(run ?? null);
  }, []);

  useEffect(() => {
    if (!isConversationRouteChange(activeConversationId.current, initialConversationId)) return;
    historyRequests.current.invalidate();
    setLoadingMoreConversations(false);
    messageRequests.current.invalidate();
    runRequests.current.invalidate();
    setConversationId(initialConversationId);
    setConversationTitle("New conversation");
    setMessages([]);
    setActiveRun(null);
    setReferencedConversations([]);
    setError(null);
    setNotice(null);
    pendingMessage.current = null;
    conversationCreationKey.current = null;
  }, [initialConversationId]);

  useEffect(() => {
    let current = true;
    async function initialize() {
      setLoading(true);
      setError(null);
      try {
        const historyRequest = loadConversations();
        if (conversationId === null) await historyRequest;
        else await Promise.all([historyRequest, loadMessages(conversationId), loadActiveRun(conversationId)]);
      } catch (cause) {
        if (current) setError(cause instanceof Error ? cause.message : "Unable to open chat.");
      } finally {
        if (current) setLoading(false);
      }
    }
    void initialize();
    return () => { current = false; };
  }, [conversationId, loadActiveRun, loadConversations, loadMessages]);

  useEffect(() => {
    if (messages.length) messageViewport.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, activeRun]);

  useEffect(() => {
    if (!activeRun) return;
    const runId = activeRun.id;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function poll() {
      try {
        const response = await fetch(`/api/agent/runs/${runId}`, { cache: "no-store" });
        if (response.ok) {
          const payload = await response.json() as { run: AgentRun; pendingApproval?: AgentToolApproval | null };
          if (stopped || activeConversationId.current !== conversationId) return;
          if (!ACTIVE_RUN_STATUSES.has(payload.run.status)) {
            setActiveRun(null);
            setNotice(payload.run.status === "succeeded"
              ? payload.run.resultSummary || "OX completed the run."
              : payload.run.status === "cancelled"
                ? "The run was cancelled."
                : `The run ended with status: ${payload.run.status.replaceAll("_", " ")}.`);
            if (conversationId !== null) await loadMessages(conversationId);
            return;
          }
          setActiveRun({ ...payload.run, pendingApproval: payload.pendingApproval ?? null });
        }
      } catch {
        // Preserve the last confirmed state and retry; the run remains durable.
      }
      if (!stopped) timer = setTimeout(poll, 1800);
    }
    timer = setTimeout(poll, 1200);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [activeRun?.id, conversationId, loadMessages]);

  async function submitMessage(submittedContent?: string, attachments: ComposerAttachment[] = []): Promise<boolean> {
    const content = (submittedContent ?? prompt).trim();
    if (!content || sending) return false;
    const attachmentIds = attachments.map((file) => file.id);
    const pending = pendingMessage.current?.content === content
      && JSON.stringify(pendingMessage.current.attachmentIds) === JSON.stringify(attachmentIds)
      ? pendingMessage.current
      : { key: `agent-message:${crypto.randomUUID()}`, content, attachmentIds };
    pendingMessage.current = pending;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      let targetConversationId = conversationId;
      if (targetConversationId === null) {
        const creationKey = conversationCreationKey.current ?? `agent-conversation:${crypto.randomUUID()}`;
        conversationCreationKey.current = creationKey;
        const createResponse = await fetch("/api/agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": creationKey },
          body: JSON.stringify({ title: content.slice(0, 120) }),
        });
        const created = await createResponse.json().catch(() => ({})) as {
          conversation?: { id: number; title: string }; error?: string;
        };
        if (!createResponse.ok || !created.conversation) throw new Error(created.error || "A conversation could not be created.");
        targetConversationId = created.conversation.id;
        setConversationId(targetConversationId);
        setConversationTitle(created.conversation.title);
      }

      const response = await fetch(`/api/agent/conversations/${targetConversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": pending.key },
        body: JSON.stringify({
          content,
          referencedConversationIds: referencedConversations
            .filter((reference) => content.includes(`@${reference.title.replaceAll("@", "")} (#${reference.id})`))
            .map((reference) => reference.id),
          attachmentIds,
        }),
      });
      const result = await response.json().catch(() => ({})) as {
        run?: AgentRun; runId?: number; error?: string; code?: string;
      };
      const savedButNotEnqueued = response.status === 503
        && result.code === "workflow_enqueue_failed" && typeof result.runId === "number";
      if (!response.ok && !savedButNotEnqueued) throw new Error(result.error || "OX could not accept this message.");

      pendingMessage.current = null;
      conversationCreationKey.current = null;
      setPrompt("");
      setReferencedConversations([]);
      await Promise.all([loadMessages(targetConversationId), loadConversations(), loadActiveRun(targetConversationId)]);
      if (savedButNotEnqueued) {
        setNotice("Your message and run were saved, but the background workflow could not be started. The run remains available for recovery.");
      }
      if (conversationId === null) router.push(conversationRouteBase + "/" + targetConversationId);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to send the message. Retry to resume the same submission.");
      return false;
    } finally {
      setSending(false);
    }
  }

  async function decideApproval(decision: "approved" | "rejected") {
    const approval = activeRun?.pendingApproval;
    if (!activeRun || !approval?.canDecide || approvalDecisionBusy) return;
    setApprovalDecisionBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/agent/approvals/" + approval.approvalId + "/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string; approval?: { status?: string } };
      if (!response.ok) throw new Error(payload.error || "The approval decision could not be recorded.");
      const refreshed = await fetch("/api/agent/runs/" + activeRun.id, { cache: "no-store" });
      if (refreshed.ok) {
        const detail = await refreshed.json() as { run: AgentRun; pendingApproval?: AgentToolApproval | null };
        setActiveRun({ ...detail.run, pendingApproval: detail.pendingApproval ?? null });
      }
      setNotice(payload.approval?.status === "expired"
        ? "The approval request expired. OX is resuming without executing the action."
        : decision === "approved"
          ? "Approval recorded. OX is resuming the run."
          : "Rejection recorded. OX is resuming without that action.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The approval decision could not be recorded.");
    } finally {
      setApprovalDecisionBusy(false);
    }
  }

  async function cancelRun() {
    if (!activeRun || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      const response = await fetch(`/api/agent/runs/${activeRun.id}/cancel`, { method: "POST" });
      const payload = await response.json().catch(() => ({})) as { status?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "The run could not be cancelled.");
      if (payload.status === "cancelled") {
        setActiveRun(null);
        setNotice("The run was cancelled.");
        if (conversationId !== null) await loadMessages(conversationId);
      } else {
        setActiveRun((current) => current ? { ...current, cancelRequestedAt: new Date().toISOString() } : current);
        setNotice("Cancellation requested. OX will stop at the next safe execution boundary.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The run could not be cancelled.");
    } finally { setCancelling(false); }
  }

  function handleComposerCommand(command: string) {
    if (command === "new") { startNewConversation(); return; }
    if (command === "clear") { setPrompt(""); setError(null); return; }
    if (command === "help") {
      setNotice("Use @ to mention a conversation by title. Use /new, /clear or /help for composer shortcuts. Shift + Enter adds a line.");
    }
  }

  function openConversation(id: number) { router.push(conversationRouteBase + "/" + id); }
  function startNewConversation() {
    historyRequests.current.invalidate();
    setLoadingMoreConversations(false);
    messageRequests.current.invalidate();
    runRequests.current.invalidate();
    setConversationId(null); setConversationTitle("New conversation"); setMessages([]);
    setActiveRun(null); setPrompt(""); setError(null); setNotice(null); setReferencedConversations([]);
    pendingMessage.current = null; conversationCreationKey.current = null;
    router.push(conversationRouteBase);
  }

  return <div className="ox-chat-shell">
    <header className="ox-chat-header">
      <div className="ox-chat-brand"><span className="ox-chat-mark"><Sparkles size={17} /></span>
        <span><strong>OX</strong><small>{conversationId === null ? "Start a conversation" : conversationTitle}</small></span>
      </div>
      <div className="ox-chat-header-actions">
        <ConversationHistoryDialog conversations={conversations} selectedId={conversationId} onSelect={openConversation} onNew={startNewConversation}
          hasMore={hasMoreConversations} loadingMore={loadingMoreConversations} onLoadMore={() => void loadMoreConversations()} />
        <Button variant="ghost" size="icon" aria-label="Open workspace" onClick={() => router.push("/workspace/legacy")}><ArrowLeft size={17} /></Button>
      </div>
    </header>
    <main className="ox-chat-main">
      {conversationId === null ? <section className="ox-chat-welcome">
        <div className="ox-chat-welcome-mark"><Sparkles size={22} /></div>
        <h1>What should we work on?</h1>
        <p>Describe the outcome you want. OX will use the capabilities available to your workspace and keep long-running work connected to this conversation.</p>
        {!prompt.trim() && <div className="ox-chat-starters" aria-label="Starting points">
          <span>Start with a direction</span>
          <div>{STARTER_PROMPTS.map((starter) => (
            <button key={starter.title} type="button" onClick={() => { setPrompt(starter.prompt); setComposerFocusRequest((current) => current + 1); }}>
              {starter.title}
            </button>
          ))}</div>
        </div>}
        <div className="ox-chat-welcome-composer"><ChatComposer value={prompt} onChange={setPrompt} onSubmit={(content, attachments) => submitMessage(content, attachments)} busy={sending} focusRequest={composerFocusRequest} running={Boolean(activeRun)} stopping={cancelling} onStop={() => void cancelRun()}
          references={conversations.filter((conversation) => conversation.id !== conversationId && conversation.status === "active")}
          onCommand={handleComposerCommand}
          onReferenceSelect={(reference) => setReferencedConversations((current) => current.some((item) => item.id === reference.id) ? current : [...current, reference])} /></div>
      </section> : <section className="ox-chat-conversation">
        <ScrollArea className="ox-chat-message-scroll"><div className="ox-chat-message-list" aria-live="polite">
          {loading ? <p className="ox-chat-loading">Loading conversation…</p> : messages.length === 0
            ? <div className="ox-chat-empty"><h1>{conversationTitle}</h1><p>Send a message to begin this conversation.</p></div>
            : messages.map((message) => <article key={message.id} className={"ox-chat-message" + (message.role === "user" ? " is-user" : "")}>
              <Avatar className="ox-chat-message-avatar"><AvatarFallback>{message.role === "user" ? "Y" : <Sparkles size={14} />}</AvatarFallback></Avatar>
              <div className="ox-chat-message-body">
                <div className="ox-chat-message-author">{message.role === "user" ? "You" : "OX"}
                  <time>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div>
                <p>{message.content}</p>
                {message.metadata?.attachments?.length ? <div className="ox-chat-message-attachments" aria-label="Message attachments">
                  {message.metadata.attachments.map((file) => <a key={file.id} href={file.downloadUrl} className="ox-chat-message-attachment">
                    <span>{file.name}</span><small>{Math.ceil(file.size / 1024)} KB</small>
                  </a>)}
                </div> : null}
              </div>
            </article>)}
          {activeRun && <div className="ox-chat-run-state" role="status"><span className="ox-chat-run-dot" />
            <span><strong>{activeRun.status === "waiting_for_approval" ? "Waiting for approval" : activeRun.status === "running" ? "OX is working" : "OX is queued"}</strong>
              <small>{activeRun.cancelRequestedAt ? "Cancellation requested" : "This run continues if you leave the conversation."}</small></span>
          </div>}
          {activeRun?.status === "waiting_for_approval" && activeRun.pendingApproval && <section className="ox-chat-approval" aria-label="Agent action approval">
            <div className="ox-chat-approval-heading"><strong>Review required</strong><span>Action approval</span></div>
            <p>OX is requesting approval to {activeRun.pendingApproval.actionTitle.toLowerCase()}.</p>
            <div className="ox-chat-approval-meta">
              <span>{activeRun.pendingApproval.actionId} · v{activeRun.pendingApproval.actionVersion}</span>
              <span>Expires {new Date(activeRun.pendingApproval.expiresAt).toLocaleString()}</span>
            </div>
            <details>
              <summary>Review exact action input</summary>
              <pre>{JSON.stringify(activeRun.pendingApproval.inputSnapshot, null, 2)}</pre>
            </details>
            {activeRun.pendingApproval.canDecide ? <div className="ox-chat-approval-actions">
              <Button size="sm" onClick={() => void decideApproval("approved")} disabled={approvalDecisionBusy}>{approvalDecisionBusy ? "Saving…" : "Approve action"}</Button>
              <Button size="sm" variant="outline" onClick={() => void decideApproval("rejected")} disabled={approvalDecisionBusy}>Reject</Button>
            </div> : <p className="ox-chat-approval-wait">{activeRun.pendingApproval.expired
              ? "This request has expired and will be resumed without executing the action."
              : "An independent workspace owner, admin or designated reviewer must review this request. The requester cannot approve their own action."}</p>}
          </section>}
          {notice && <p className="ox-chat-notice" role="status">{notice}</p>}
          {error && <p className="ox-chat-error" role="alert">{error}</p>}
          <div ref={messageViewport} />
        </div></ScrollArea>
        <div className="ox-chat-conversation-composer"><ChatComposer value={prompt} onChange={setPrompt} onSubmit={(content, attachments) => submitMessage(content, attachments)} busy={sending} running={Boolean(activeRun)} stopping={cancelling} onStop={() => void cancelRun()}
          references={conversations.filter((conversation) => conversation.id !== conversationId)}
          onCommand={handleComposerCommand}
          onReferenceSelect={(reference) => setReferencedConversations((current) => current.some((item) => item.id === reference.id) ? current : [...current, reference])} /></div>
      </section>}
      {conversationId === null && (error || notice) && <div className={error ? "ox-chat-error" : "ox-chat-notice"} role={error ? "alert" : "status"}>{error || notice}</div>}
      {loading && conversationId === null && <span className="ox-chat-history-loading">Loading conversation history…</span>}
    </main>
  </div>;
}
