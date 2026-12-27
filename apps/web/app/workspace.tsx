"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { getPlatformPolicy, validateDraftContent } from "@/lib/content/platform-constraints";
import { AgentModelSettings } from "@/components/agent/model-settings";
import { AutomationsPage } from "@/components/automations/automations-page";
import { MonitorIncidentPanel } from "@/components/automations/monitor-incident-panel";
import { MonitorIncidentAnalyticsPanel } from "@/components/automations/monitor-incident-analytics-panel";
import { ServiceCatalogPanel } from "@/components/automations/service-catalog-panel";
import { WorkspaceMembersPanel } from "@/components/workspace/workspace-members-panel";
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationCategory, type NotificationPreferences } from "@/lib/notifications/notification-preferences";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Bell, Bookmark, CheckCheck,
  CalendarClock, CalendarDays, Check, CheckCircle2, ChevronDown,
  Clock3, Command, Compass, FileText, Filter, Globe2, Hash, Inbox, Layers3,
  LayoutDashboard, ListFilter, MessageSquareText, Moon, MoreHorizontal, Plus,
  Radio, Search, Send, Settings2, ShieldCheck, Sparkles, Sun, Target, TrendingUp,
  Users, WandSparkles, Zap, Rss, X, LogOut, History, Workflow,
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import "./workspace.css";

type Section = "overview" | "activity" | "agent" | "automations" | "incidents" | "research" | "sources" | "content" | "approvals" | "schedule" | "connections" | "delivery" | "analytics" | "settings";
type Draft = { id: number; revision: number; platform: "LinkedIn" | "X" | "Facebook" | "daily.dev"; title: string; body: string; status: "Needs review" | "Approved" | "Rejected" | "Scheduled"; updated: string; kind: string };
type AgentConversation = { id: number; title: string; status: "active" | "archived"; lastMessageAt: string | null };
type RecoverableAgentRun = { id: number; conversationId: number };
type AgentRecoveryHistoryItem = {
  runId: number;
  requestedAt: string;
  requestedBy: string;
  previousDispatchAttempts: number;
  currentOutcome: string;
  outcomeAt: string | null;
  errorCode: string | null;
  workflowRunId: string | null;
  providerObservation: string | null;
};
type WorkspaceOverviewMetrics = {
  connectedAccounts: number; researchSignals: number; draftsToReview: number;
  publishedThisMonth: number; activeAgentRuns: number;
};
type WorkspaceOverview = {
  metrics: WorkspaceOverviewMetrics;
  activityByDay: Array<{ label: string; date: string; count: number }>;
  timezone: string;
  generatedAt: string;
};

const navigation: { group: string; items: { id: Section; label: string; icon: React.ElementType }[] }[] = [
  { group: "WORKSPACE", items: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "activity", label: "Activity", icon: Activity },
    { id: "agent", label: "OX agent", icon: Sparkles },
  ] },
  { group: "INTELLIGENCE", items: [
    { id: "research", label: "Research", icon: Compass },
    { id: "sources", label: "Sources", icon: Radio },
  ] },
  { group: "WORKFLOWS", items: [
    { id: "automations", label: "Automations", icon: Workflow },
    { id: "incidents", label: "Incidents", icon: Activity },
    { id: "content", label: "Content", icon: Layers3 },
    { id: "approvals", label: "Approvals", icon: Inbox },
    { id: "schedule", label: "Calendar", icon: CalendarDays },
    { id: "connections", label: "Connections", icon: Users },
    { id: "delivery", label: "Delivery", icon: Send },
  ] },
  { group: "INSIGHTS", items: [
    { id: "analytics", label: "Analytics", icon: BarChart3 },
    { id: "settings", label: "Settings", icon: Settings2 },
  ] },
] as const;

const initialDrafts: Draft[] = [];

const sources = [
  { name: "Reddit", detail: "Community conversations and emerging pain points", type: "Community", icon: MessageSquareText },
  { name: "RSS publications", detail: "Industry publications and independent writing", type: "Feeds", icon: Rss },
  { name: "Web discovery", detail: "Current public sources and reference material", type: "Web", icon: Globe2 },
  { name: "daily.dev", detail: "Developer ecosystem and technical discussions", type: "Developer", icon: Hash },
];

function getPlatformLabel(platform: Draft["platform"]) {
  if (platform === "LinkedIn") return "in";
  return "𝕏";
}

export function Workspace({ user, workspace }: { user: { name: string; email: string }; workspace: { id: number; slug: string; name: string; role: string; isPersonal: boolean } }) {
  const router = useRouter();
  const [section, setSection] = useState<Section>("overview");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [drafts, setDrafts] = useState<Draft[]>(initialDrafts);
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState<Array<{ role: string; text: string }>>([
    { role: "OX", text: "I can help investigate a question, work with workspace evidence, create research briefs and prepare content for review. Available actions depend on workspace permissions and configured integrations. Choose the model gateway for this workspace in Settings." },
  ]);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [conversations, setConversations] = useState<AgentConversation[]>([]);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [activeAgentRunId, setActiveAgentRunId] = useState<number | null>(null);
  const [agentRunStatus, setAgentRunStatus] = useState<string | null>(null);
  const [recoverableAgentRuns, setRecoverableAgentRuns] = useState<RecoverableAgentRun[]>([]);\n  const [agentRecoveryHistory, setAgentRecoveryHistory] = useState<AgentRecoveryHistoryItem[]>([]);
  const [recoveringAgentRunId, setRecoveringAgentRunId] = useState<number | null>(null);
  const [recoveryRequest, setRecoveryRequest] = useState<{ runId: number; key: string } | null>(null);
  const [recoveryFeedback, setRecoveryFeedback] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState("");
  const [sourceTypeToAdd, setSourceTypeToAdd] = useState<"rss" | "website">("website");
  const [sourceList, setSourceList] = useState<string[]>([]);
  const [sourceIdsByLabel, setSourceIdsByLabel] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [workspaceList, setWorkspaceList] = useState<Array<{ id: number; name: string; slug: string; role: string; isPersonal: boolean }>>([{ id: workspace.id, name: workspace.name, slug: workspace.slug, role: workspace.role, isPersonal: workspace.isPersonal }]);
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [workspaceActionBusy, setWorkspaceActionBusy] = useState(false);
  const [workspaceActionError, setWorkspaceActionError] = useState<string | null>(null);

  const pending = drafts.filter((draft) => draft.status === "Needs review").length;
  const active = navigation.flatMap((group) => group.items).find((item) => item.id === section);
  useEffect(() => { document.querySelector(".workspace-tab[data-active=true]")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); }, [section]);
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("ox-theme");
      const nextTheme = stored === "light" ? "light" : "dark";
      setTheme(nextTheme);
      document.documentElement.dataset.theme = nextTheme;
      document.body.dataset.theme = nextTheme;
    } catch {
      document.documentElement.dataset.theme = "dark";
      document.body.dataset.theme = "dark";
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
    try { window.localStorage.setItem("ox-theme", theme); } catch { /* Theme still applies for this session. */ }
  }, [theme]);

  useEffect(() => {
    let active = true;
    void fetch("/api/workspace", { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as { workspaces: typeof workspaceList } : null)
      .then((payload) => { if (active && payload) setWorkspaceList(payload.workspaces); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const visibleDrafts = useMemo(() => drafts.filter((draft) => {
    const matchesQuery = (draft.title + draft.body + draft.platform).toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === "all" || (filter === "review" ? draft.status === "Needs review" : draft.status === "Approved");
    return matchesQuery && matchesFilter;
  }), [drafts, query, filter]);

  async function switchWorkspace(slug: string) {
    if (slug === workspace.slug || workspaceActionBusy) return;
    setWorkspaceActionBusy(true);
    setWorkspaceActionError(null);
    try {
      const response = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "switch", slug }),
      });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to switch workspace.");
      router.refresh();
    } catch (error) {
      setWorkspaceActionError(error instanceof Error ? error.message : "Unable to switch workspace.");
    } finally {
      setWorkspaceActionBusy(false);
    }
  }

  async function createWorkspace() {
    if (workspaceActionBusy) return;
    setWorkspaceActionBusy(true);
    setWorkspaceActionError(null);
    try {
      const response = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", name: newWorkspaceName }),
      });
      const payload = await response.json().catch(() => ({})) as { workspace?: { slug: string; name: string; id: number; role: string; isPersonal: boolean }; error?: string };
      if (!response.ok || !payload.workspace) throw new Error(payload.error || "Unable to create workspace.");
      setWorkspaceList((current) => [...current, payload.workspace!]);
      setNewWorkspaceName("");
      setCreateWorkspaceOpen(false);
      router.refresh();
    } catch (error) {
      setWorkspaceActionError(error instanceof Error ? error.message : "Unable to create workspace.");
    } finally {
      setWorkspaceActionBusy(false);
    }
  }

  async function sendMessage() {
    const value = prompt.trim();
    if (!value || sendingMessage) return;

    setPrompt("");
    setSendingMessage(true);
    setMessages((current) => [...current, { role: "You", text: value }]);

    try {
      let activeConversationId = conversationId;
      if (!activeConversationId) {
        const createdResponse = await fetch("/api/agent/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: value.slice(0, 72) || "New conversation" }),
        });
        if (!createdResponse.ok) throw new Error("Unable to create a conversation.");
        const createdPayload = await createdResponse.json() as { conversation: AgentConversation };
        activeConversationId = createdPayload.conversation.id;
        setConversationId(activeConversationId);
        setConversations((current) => [createdPayload.conversation, ...current.filter((item) => item.id !== activeConversationId)]);
      }

      const response = await fetch("/api/agent/conversations/" + activeConversationId + "/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ content: value }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(payload.error || "The agent could not process this message.");
      }

      const submission = await response.json() as {
        run?: { id: number; status: string };
        dispatch?: string;
      };
      let latestRunStatus = submission.run?.status ?? "queued";
      const runId = submission.run?.id ?? null;
      if (runId !== null) {
        setActiveAgentRunId(runId);
        setAgentRunStatus(latestRunStatus);
        for (let attempt = 0; attempt < 60 && !["succeeded", "failed", "cancelled"].includes(latestRunStatus); attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 1_000));
          const statusResponse = await fetch("/api/agent/runs/" + runId, { cache: "no-store" });
          if (!statusResponse.ok) continue;
          const statusPayload = await statusResponse.json() as {
            run: { status: string; resultSummary: string | null; errorCode: string | null };
          };
          latestRunStatus = statusPayload.run.status;
          setAgentRunStatus(latestRunStatus);
        }
        if (["succeeded", "failed", "cancelled"].includes(latestRunStatus)) {
          setActiveAgentRunId(null);
        }
      }

      const historyResponse = await fetch("/api/agent/conversations/" + activeConversationId + "/messages", { cache: "no-store" });
      if (!historyResponse.ok) throw new Error("The message was saved, but history could not be refreshed.");
      const history = await historyResponse.json() as {
        messages: Array<{ role: string; content: string }>;
      };
      const nextMessages = history.messages.map((message) => ({
        role: message.role === "user" ? "You" : "OX",
        text: message.content,
      }));
      if (latestRunStatus === "failed") {
        nextMessages.push({ role: "OX", text: "The agent run failed. Review the run status for its error details, then retry with a new message." });
      } else if (latestRunStatus === "cancelled") {
        nextMessages.push({ role: "OX", text: "The agent run was cancelled." });
      } else if (!["succeeded", "failed", "cancelled"].includes(latestRunStatus)) {
        nextMessages.push({ role: "OX", text: "The run is still processing. It remains saved in this conversation; you can cancel it or return later." });
      }
      setMessages(nextMessages);
      setConversations((current) => current.map((item) => item.id === activeConversationId
        ? { ...item, lastMessageAt: new Date().toISOString() }
        : item));
    } catch (error) {
      setMessages((current) => [...current, {
        role: "OX",
        text: error instanceof Error ? error.message : "Unable to send the message. Try again.",
      }]);
    } finally {
      setSendingMessage(false);
    }
  }

  async function cancelAgentRun() {
    if (activeAgentRunId === null) return;
    try {
      const response = await fetch("/api/agent/runs/" + activeAgentRunId + "/cancel", { method: "POST" });
      const payload = await response.json() as { status?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to cancel this run.");
      setAgentRunStatus(payload.status ?? "cancellation_requested");
      if (payload.status === "cancelled") setActiveAgentRunId(null);
    } catch (error) {
      setMessages((current) => [...current, {
        role: "OX",
        text: error instanceof Error ? error.message : "Unable to cancel this run.",
      }]);
    }
  }

  async function recoverAgentRun(run: RecoverableAgentRun) {
    if (recoveringAgentRunId !== null || activeAgentRunId !== null) return;
    const idempotencyKey = recoveryRequest?.runId === run.id
      ? recoveryRequest.key
      : `agent-dispatch-recovery:${run.id}:${crypto.randomUUID()}`;
    setRecoveryRequest({ runId: run.id, key: idempotencyKey });
    setRecoveringAgentRunId(run.id);
    setRecoveryError(null);
    setRecoveryFeedback(null);
    try {
      const response = await fetch(`/api/agent/runs/${run.id}/recover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotencyKey }),
      });
      const payload = await response.json() as { error?: string; status?: string; replayed?: boolean };
      if (!response.ok) throw new Error(payload.error || "Unable to recover this agent run.");

      const historyResponse = await fetch(`/api/agent/conversations/${run.conversationId}/messages`, { cache: "no-store" });
      if (historyResponse.ok) {
        const history = await historyResponse.json() as { messages: Array<{ role: string; content: string }> };
        setMessages(history.messages.map((message) => ({
          role: message.role === "user" ? "You" : "OX",
          text: message.content,
        })));
      }
      setConversationId(run.conversationId);
      setSection("agent");
      setActiveAgentRunId(run.id);
      setAgentRunStatus(payload.status ?? "queued");
      setRecoverableAgentRuns((current) => current.filter((candidate) => candidate.id !== run.id));
      setRecoveryRequest(null);
      setRecoveryFeedback(payload.replayed
        ? "The previously authorized recovery is already queued or running."
        : "Recovery authorized. The existing run has returned to the dispatch queue.");
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Unable to recover this agent run.");
    } finally {
      setRecoveringAgentRunId(null);
    }
  }

  function startNewConversation() {
    if (sendingMessage) return;
    setConversationId(null);
    setMessages([{ role: "OX", text: "New conversation. Describe the question, decision or content you want to work on." }]);
    setSection("agent");
  }

  async function openConversation(id: number) {
    if (sendingMessage || id === conversationId) return;
    try {
      const response = await fetch("/api/agent/conversations/" + id + "/messages", { cache: "no-store" });
      if (!response.ok) throw new Error("Unable to load this conversation.");
      const history = await response.json() as { messages: Array<{ role: string; content: string }> };
      setConversationId(id);
      setMessages(history.messages.length
        ? history.messages.map((message) => ({ role: message.role === "user" ? "You" : "OX", text: message.content }))
        : [{ role: "OX", text: "This conversation is empty. Send a message to begin." }]);
      setSection("agent");
    } catch {
      setMessages((current) => [...current, { role: "OX", text: "Unable to load this conversation. Try again." }]);
    }
  }

  useEffect(() => {
    let active = true;
    void fetch("/api/agent/runs", { cache: "no-store" })
      .then(async (response) => response.ok
        ? await response.json() as { runs: Array<{
          id: number;
          conversationId: number;
          status: string;
          investigation?: {
            recovery?: { operatorDispatchRetryEligible?: boolean };
            recoveryHistory?: Array<{
              requestedAt: string;
              requestedBy: string;
              previousDispatchAttempts: number;
              currentOutcome: string;
              outcomeAt: string | null;
              errorCode: string | null;
              workflowRunId: string | null;
              providerObservation: string | null;
            }>;
          };
        }> }
        : null)
      .then((payload) => {
        if (!active || !payload) return;
        setRecoverableAgentRuns(payload.runs
          .filter((run) => run.investigation?.recovery?.operatorDispatchRetryEligible)
          .map((run) => ({ id: run.id, conversationId: run.conversationId })));
        setAgentRecoveryHistory(payload.runs.flatMap((run) =>
          (run.investigation?.recoveryHistory ?? []).map((entry) => ({
            runId: run.id,
            requestedAt: entry.requestedAt,
            requestedBy: entry.requestedBy,
            previousDispatchAttempts: entry.previousDispatchAttempts,
            currentOutcome: entry.currentOutcome,
            outcomeAt: entry.outcomeAt,
            errorCode: entry.errorCode,
            workflowRunId: entry.workflowRunId,
            providerObservation: entry.providerObservation,
          })),
        ).sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)));
        const activeRun = payload.runs.find((run) => ["queued", "running", "waiting_for_approval"].includes(run.status));
        if (activeRun) {
          setActiveAgentRunId(activeRun.id);
          setAgentRunStatus(activeRun.status);
        }
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (activeAgentRunId === null || sendingMessage) return;
    let active = true;
    async function pollActiveRun() {
      while (active) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_200));
        if (!active) return;
        try {
          const response = await fetch("/api/agent/runs/" + activeAgentRunId, { cache: "no-store" });
          if (!response.ok) continue;
          const payload = await response.json() as {
            run: { status: string; conversationId: number; resultSummary: string | null };
          };
          setAgentRunStatus(payload.run.status);
          if (!["succeeded", "failed", "cancelled"].includes(payload.run.status)) continue;

          const historyResponse = await fetch("/api/agent/conversations/" + payload.run.conversationId + "/messages", { cache: "no-store" });
          if (historyResponse.ok) {
            const history = await historyResponse.json() as { messages: Array<{ role: string; content: string }> };
            const restored = history.messages.map((message) => ({
              role: message.role === "user" ? "You" : "OX",
              text: message.content,
            }));
            if (payload.run.status === "failed") {
              restored.push({ role: "OX", text: payload.run.resultSummary || "The agent run failed." });
            } else if (payload.run.status === "cancelled") {
              restored.push({ role: "OX", text: "The agent run was cancelled." });
            }
            setConversationId(payload.run.conversationId);
            setMessages(restored);
          }
          const recoveryResponse = await fetch("/api/agent/runs", { cache: "no-store" });
          if (active && recoveryResponse.ok) {
            const recoveryPayload = await recoveryResponse.json() as { runs: Array<{
              id: number;
              conversationId: number;
              investigation?: {
                recovery?: { operatorDispatchRetryEligible?: boolean };
                recoveryHistory?: Array<{
                  requestedAt: string; requestedBy: string; previousDispatchAttempts: number;
                  currentOutcome: string; outcomeAt: string | null; errorCode: string | null;
                  workflowRunId: string | null; providerObservation: string | null;
                }>;
              };
            }> };
            setRecoverableAgentRuns(recoveryPayload.runs
              .filter((candidate) => candidate.investigation?.recovery?.operatorDispatchRetryEligible)
              .map((candidate) => ({ id: candidate.id, conversationId: candidate.conversationId })));
            setAgentRecoveryHistory(recoveryPayload.runs.flatMap((run) =>
              (run.investigation?.recoveryHistory ?? []).map((entry) => ({
                runId: run.id, requestedAt: entry.requestedAt, requestedBy: entry.requestedBy,
                previousDispatchAttempts: entry.previousDispatchAttempts, currentOutcome: entry.currentOutcome,
                outcomeAt: entry.outcomeAt, errorCode: entry.errorCode, workflowRunId: entry.workflowRunId,
                providerObservation: entry.providerObservation,
              })),
            ).sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt)));
          }
          setActiveAgentRunId(null);
          return;
        } catch {
          // Keep polling while the durable run remains active.
        }
      }
    }
    void pollActiveRun();
    return () => { active = false; };
  }, [activeAgentRunId, sendingMessage]);

  useEffect(() => {
    let active = true;
    async function loadWorkspaceData() {
      try {
        const [draftResponse, sourceResponse, overviewResponse] = await Promise.all([fetch("/api/drafts"), fetch("/api/sources"), fetch("/api/workspace/overview", { cache: "no-store" })]);
        if (!draftResponse.ok || !sourceResponse.ok) return;
        const draftPayload = await draftResponse.json() as { drafts: Array<{ id: number; revision: number; platform: string; body: string; status: string; updatedAt: string }> };
        const sourcePayload = await sourceResponse.json() as { sources: Array<{ id: number; label: string }> };
        const overviewPayload = overviewResponse.ok ? await overviewResponse.json() as WorkspaceOverview : null;
        if (!active) return;
        if (overviewPayload) setOverview(overviewPayload);
        setDrafts(draftPayload.drafts.map((draft) => ({
          id: draft.id,
          revision: draft.revision,
          platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
          title: draft.body.slice(0, 72) || "Untitled draft",
          body: draft.body,
          status: draft.status === "approved" ? "Approved" : draft.status === "rejected" ? "Rejected" : draft.status === "scheduled" ? "Scheduled" : "Needs review",
          updated: new Date(draft.updatedAt).toLocaleDateString(),
          kind: "Workspace draft",
        })));
        setSourceList(sourcePayload.sources.map((source) => source.label));
        setSourceIdsByLabel(Object.fromEntries(sourcePayload.sources.map((source) => [source.label, source.id])));

        const conversationsResponse = await fetch("/api/agent/conversations");
        if (conversationsResponse.ok) {
          const conversationPayload = await conversationsResponse.json() as {
            conversations: AgentConversation[];
          };
          if (active) setConversations(conversationPayload.conversations);
          const latestConversation = conversationPayload.conversations.find((item) => item.status === "active");
          if (latestConversation && active) {
            setConversationId(latestConversation.id);
            const historyResponse = await fetch("/api/agent/conversations/" + latestConversation.id + "/messages");
            if (historyResponse.ok) {
              const history = await historyResponse.json() as {
                messages: Array<{ role: string; content: string }>;
              };
              if (active && history.messages.length > 0) {
                setMessages(history.messages.map((message) => ({
                  role: message.role === "user" ? "You" : "OX",
                  text: message.content,
                })));
              }
            }
          }
        }
      } catch {
        // API failures are represented by the empty state; no demo data is substituted.
      }
    }
    void loadWorkspaceData();
    return () => { active = false; };
  }, []);

  async function persistSource(label: string, sourceType: string, sourceUrl: string | null = null) {
    try {
      const response = await fetch("/api/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, sourceType, sourceUrl }),
      });
      if (!response.ok) return;
      const payload = await response.json() as { source: { id: number; label: string } };
      setSourceList((current) => current.includes(payload.source.label) ? current : [...current, payload.source.label]);
      setSourceIdsByLabel((current) => ({ ...current, [payload.source.label]: payload.source.id }));
    } catch {
      // Keep the source list unchanged when the API is unavailable.
    }
  }

  function addSource() {
    const value = sourceName.trim();
    if (!/^https:\/\//i.test(value)) return;
    void persistSource(value, sourceTypeToAdd, value);
    setSourceName("");
  }

  function addCatalogSource(label: string, sourceType: string) {
    if (!sourceList.includes(label)) void persistSource(label, sourceType);
  }

  async function removeSource(label: string) {
    const id = sourceIdsByLabel[label];
    if (!id) return;
    try {
      const response = await fetch("/api/sources?id=" + id, { method: "DELETE" });
      if (!response.ok) return;
      setSourceList((current) => current.filter((item) => item !== label));
      setSourceIdsByLabel((current) => {
        const next = { ...current };
        delete next[label];
        return next;
      });
    } catch {
      // Keep the source visible when deletion cannot be confirmed.
    }
  }

  async function createDraft(input: { platform: string; body: string }) {
    try {
      const response = await fetch("/api/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) return false;
      const payload = await response.json() as { draft: { id: number; revision: number; platform: string; body: string; status: string; updatedAt: string } };
      const draft = payload.draft;
      setDrafts((current) => [{
        id: draft.id,
        revision: draft.revision,
        platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
        title: draft.body.slice(0, 72) || "Untitled draft",
        body: draft.body,
        status: "Needs review",
        updated: new Date(draft.updatedAt).toLocaleDateString(),
        kind: "Workspace draft",
      }, ...current]);
      return true;
    } catch {
      return false;
    }
  }

  async function updateDraft(draft: Draft, body: string, changeSummary = "Edited in content studio") {
    try {
      const response = await fetch("/api/drafts/" + draft.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, expectedRevision: draft.revision, changeSummary }),
      });
      if (!response.ok) return false;
      const payload = await response.json() as { draft: { revision: number; body: string; status: string; updatedAt: string } };
      setDrafts((current) => current.map((item) => item.id === draft.id ? {
        ...item,
        body: payload.draft.body,
        title: payload.draft.body.slice(0, 72) || "Untitled draft",
        revision: payload.draft.revision,
        status: "Needs review",
        updated: new Date(payload.draft.updatedAt).toLocaleDateString(),
      } : item));
      return true;
    } catch {
      return false;
    }
  }

  async function rejectDraft(id: number) {
    try {
      const response = await fetch("/api/drafts/" + id + "/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment: "Rejected during workspace review." }),
      });
      if (!response.ok) return;
      setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, status: "Rejected" } : draft));
    } catch {
      // Keep the draft in the review queue unless the server confirms rejection.
    }
  }

  async function approve(id: number) {
    try {
      const response = await fetch("/api/drafts/" + id + "/approve", { method: "POST" });
      if (!response.ok) return;
      setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, status: "Approved" } : draft));
    } catch {
      // Do not change the local approval state unless the server confirms it.
    }
  }

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-shell" data-theme={theme}>
        <div className="main-column">
          <header className="workspace-header">
            <div className="workspace-header-brand">
              <div className="brand-lockup">
                <div className="brand-symbol"><span>o</span></div>
                <div className="brand-wordmark">OX<span>.</span></div>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="workspace-switch" aria-label="Switch workspace">
                    <Avatar className="workspace-avatar"><AvatarFallback>{workspace.name.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
                    <span className="workspace-switch-copy"><strong>{workspace.name}</strong><small>{workspace.role}</small></span>
                    <ChevronDown size={14} className="workspace-chevron" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="workspace-menu">
                  <DropdownMenuLabel>Your workspaces</DropdownMenuLabel>
                  {workspaceList.map((item) => (
                    <DropdownMenuItem key={item.id} onSelect={() => void switchWorkspace(item.slug)} disabled={workspaceActionBusy || item.slug === workspace.slug}>
                      {item.slug === workspace.slug ? <Check size={14} /> : <span className="workspace-menu-check" />}
                      <span className="workspace-menu-name">{item.name}</span>
                      <small className="workspace-menu-role">{item.isPersonal ? "Personal" : item.role}</small>
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => { setWorkspaceActionError(null); setCreateWorkspaceOpen(true); }}>
                    <Plus size={14} /> Create workspace
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="workspace-header-context">
              <div className="breadcrumbs"><span>OX workspace</span><span className="breadcrumb-divider">/</span><strong>{active?.label ?? "Overview"}</strong></div>
            </div>
            <div className="workspace-header-actions">
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Search workspace" onClick={() => setSection("content")}><Search size={17} /></Button></TooltipTrigger><TooltipContent>Search workspace content</TooltipContent></Tooltip>
              <NotificationMenu onNavigate={setSection} />
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}</Button></TooltipTrigger><TooltipContent>Switch to {theme === "dark" ? "light" : "dark"} mode</TooltipContent></Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="account-trigger" aria-label="Account and settings">
                    <Avatar><AvatarFallback>{user.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
                    <span className="account-trigger-copy"><strong>{user.name}</strong><small>{user.email}</small></span>
                    <ChevronDown size={13} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={10} collisionPadding={12} className="profile-menu">
                  <DropdownMenuLabel className="profile-menu-identity"><strong>{user.name}</strong><small>{user.email}</small></DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => setSection("settings")}><Settings2 size={14} /> Workspace settings</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSection("settings")}><Bell size={14} /> Notification preferences</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSection("settings")}><ShieldCheck size={14} /> Security & access</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={async () => { await authClient.signOut(); router.replace("/sign-in"); router.refresh(); }}><LogOut size={14} /> Sign out</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          <nav className="workspace-tabs" aria-label="Workspace navigation">
            {navigation.map((group) => (
              <div className="workspace-tab-group" key={group.group}>
                <span className="workspace-tab-label">{group.group}</span>
                <div className="workspace-tab-items">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const selected = section === item.id;
                    return <Button key={item.id} variant="ghost" className={selected ? "workspace-tab workspace-tab-active" : "workspace-tab"} aria-current={selected ? "page" : undefined} data-active={selected ? "true" : undefined} onClick={() => setSection(item.id as Section)}>
                      <Icon size={14} strokeWidth={1.8} /><span>{item.label}</span>
                      {item.id === "approvals" && pending > 0 && <Badge className="nav-count">{pending}</Badge>}
                    </Button>;
                  })}
                </div>
              </div>
            ))}
          </nav>

          <ScrollArea className="page-scroll">
            <main className="page-content">
              {section === "activity" && <ActivityPage />}
              {section === "overview" && <OverviewPage drafts={drafts} pending={pending} sources={sourceList} overview={overview} onApprove={approve} onNavigate={setSection} />}
              {section === "automations" && <AutomationsPage role={workspace.role} />}
               {section === "incidents" && <div className="page-stack"><MonitorIncidentPanel role={workspace.role} /><ServiceCatalogPanel canManage={workspace.role === "owner" || workspace.role === "admin"} /><MonitorIncidentAnalyticsPanel canManage={workspace.role === "owner" || workspace.role === "admin"} /></div>}
              {section === "agent" && <AgentPage messages={messages} prompt={prompt} setPrompt={setPrompt} onSend={sendMessage} sending={sendingMessage} activeRunId={activeAgentRunId} runStatus={agentRunStatus} onCancelRun={cancelAgentRun} sourceCount={sourceList.length} conversations={conversations.filter((item) => item.status === "active")} conversationId={conversationId} onNewConversation={startNewConversation} onSelectConversation={openConversation} onCreateDraft={createDraft} recoverableRuns={recoverableAgentRuns} recoveryHistory={agentRecoveryHistory} canRecoverRuns={workspace.role === "owner" || workspace.role === "admin"} recoveringRunId={recoveringAgentRunId} recoveryFeedback={recoveryFeedback} recoveryError={recoveryError} onRecoverRun={recoverAgentRun} />}
              {section === "research" && <ResearchPage onNavigate={setSection} />}
              {section === "sources" && <SourcesPage sourceName={sourceName} setSourceName={setSourceName} sourceType={sourceTypeToAdd} setSourceType={setSourceTypeToAdd} sourceList={sourceList} onAdd={addSource} onAddCatalog={addCatalogSource} onRemove={removeSource} />}
              {section === "content" && <ContentPage drafts={visibleDrafts} allDrafts={drafts} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} onApprove={approve} onReject={rejectDraft} onCreateDraft={createDraft} onEditDraft={updateDraft} />}
              {section === "approvals" && <ApprovalsPage drafts={drafts.filter((draft) => draft.status === "Needs review")} onApprove={approve} onReject={rejectDraft} onNavigate={setSection} />}
              {section === "schedule" && <SchedulePage onNavigate={setSection} />}
              {section === "connections" && <ConnectionsPage role={workspace.role} />}
              {section === "delivery" && <DeliveryPage role={workspace.role} />}
              {section === "analytics" && <AnalyticsPage />}
              {section === "settings" && <SettingsPage workspaceName={workspace.name} role={workspace.role} isPersonal={workspace.isPersonal} />}
            </main>
            <div className="page-footer"><span>OX <span className="footer-dot">·</span> Agentic operations, connected and in motion</span><span>Workspace preview <span className="footer-dot">·</span> 0.2.0</span></div>
          </ScrollArea>
        </div>
        <Dialog open={createWorkspaceOpen} onOpenChange={setCreateWorkspaceOpen}>
          <DialogContent className="workspace-create-dialog">
            <DialogHeader>
              <DialogTitle>Create a workspace</DialogTitle>
              <DialogDescription>Create a separate environment for a team, client, project or operating area. You will be its owner.</DialogDescription>
            </DialogHeader>
            <form className="workspace-create-form" onSubmit={(event) => { event.preventDefault(); void createWorkspace(); }}>
              <Label htmlFor="new-workspace-name">Workspace name</Label>
              <Input id="new-workspace-name" autoFocus maxLength={64} value={newWorkspaceName} onChange={(event) => setNewWorkspaceName(event.target.value)} placeholder="e.g. Product operations" />
              {workspaceActionError && <p className="workspace-form-error" role="alert">{workspaceActionError}</p>}
              <div className="workspace-create-actions">
                <Button type="button" variant="ghost" onClick={() => setCreateWorkspaceOpen(false)}>Cancel</Button>
                <Button type="submit" disabled={workspaceActionBusy || newWorkspaceName.trim().length < 2}>{workspaceActionBusy ? "Creating…" : "Create workspace"}</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}

type NotificationRecord = {
  id: number; activityEventId: number; eventType: string; summary: string;
  entityType: string; entityId: string; createdAt: string; readAt: string | null;
};

function formatActivityType(value: string) {
  return value.split(".").map((part) => part.replaceAll("_", " ")).join(" · ");
}

function formatRelativeTime(value: string) {
  const date = new Date(value);
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString();
}

function NotificationMenu({ onNavigate }: { onNavigate: (section: Section) => void }) {
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  async function refresh() {
    try {
      const response = await fetch("/api/notifications", { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json() as { notifications: NotificationRecord[]; unreadCount: number };
      setItems(payload.notifications);
      setUnreadCount(payload.unreadCount);
    } catch {
      // Keep the last confirmed inbox state visible if the network is unavailable.
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function markRead(id: number) {
    setLoading(true);
    try {
      const response = await fetch("/api/notifications", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notificationId: id }),
      });
      if (response.ok) await refresh();
    } finally { setLoading(false); }
  }

  async function markAllRead() {
    setLoading(true);
    try {
      const response = await fetch("/api/notifications", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markAllRead: true }),
      });
      if (response.ok) await refresh();
    } finally { setLoading(false); }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"} className="notification-trigger">
          <Bell size={17} />
          {unreadCount > 0 && <span className="notification-count">{unreadCount > 99 ? "99+" : unreadCount}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="notification-menu">
        <div className="notification-menu-heading">
          <DropdownMenuLabel>Notifications <Badge variant="outline">{unreadCount} unread</Badge></DropdownMenuLabel>
          <Button size="sm" variant="ghost" disabled={loading || unreadCount === 0} onClick={() => void markAllRead()}><CheckCheck size={13} /> Mark all read</Button>
        </div>
        <DropdownMenuSeparator />
        {items.length === 0 ? <div className="notification-empty">You’re all caught up. Important workspace updates will appear here.</div> : (
          <div className="notification-items">
            {items.slice(0, 8).map((item) => (
              <DropdownMenuItem key={item.id} className={item.readAt ? "notification-item" : "notification-item notification-item-unread"} onSelect={() => {
                if (!item.readAt) void markRead(item.id);
                setOpen(false);
                onNavigate(item.eventType.startsWith("monitor.incident.") ? "incidents" : "activity");
              }}>
                <span className="notification-item-indicator">{item.readAt ? <Check size={13} /> : <span />}</span>
                <span className="notification-item-copy"><strong>{item.summary}</strong><small>{formatActivityType(item.eventType)} · {formatRelativeTime(item.createdAt)}</small></span>
              </DropdownMenuItem>
            ))}
          </div>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { setOpen(false); onNavigate("activity"); }}>View all activity <ArrowRight size={13} /></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type ActivityRecord = {
  id: number; eventType: string; entityType: string; entityId: string; summary: string;
  metadata: Record<string, unknown>; createdAt: string; actorName: string | null;
};

function ActivityPage() {
  const [items, setItems] = useState<ActivityRecord[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");

  async function load(nextCursor: number | null, append: boolean) {
    if (append) setLoadingMore(true); else setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "30" });
      if (nextCursor) params.set("cursor", String(nextCursor));
      if (filter !== "all") params.set("category", filter);
      const response = await fetch("/api/activity?" + params.toString(), { cache: "no-store" });
      const payload = await response.json() as { events?: ActivityRecord[]; nextCursor?: number | null; hasMore?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load workspace activity.");
      setItems((current) => append ? [...current, ...(payload.events ?? [])] : payload.events ?? []);
      setCursor(payload.nextCursor ?? null);
      setHasMore(payload.hasMore === true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load workspace activity.");
    } finally { setLoading(false); setLoadingMore(false); }
  }

  useEffect(() => { setCursor(null); void load(null, false); }, [filter]);

  return (
    <div className="page-stack">
      <PageIntro eyebrow="WORKSPACE / ACTIVITY" title={<>A clear record of <span className="title-accent">what changed.</span></>} description="A workspace-scoped timeline of approvals, content changes, agent runs and publishing outcomes." action={<Button variant="outline" onClick={() => void load(null, false)}><Activity size={15} /> Refresh</Button>} />
      <Card>
        <CardHeader className="section-card-header">
          <div><CardTitle>Workspace timeline</CardTitle><CardDescription>Events are retained as an audit trail. Newest activity appears first.</CardDescription></div>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="activity-filter"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All activity</SelectItem><SelectItem value="content">Content</SelectItem>
              <SelectItem value="publishing">Publishing</SelectItem><SelectItem value="agent">Agent runs</SelectItem>
              <SelectItem value="research">Research</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent>
          {error && <p className="connection-error">{error}</p>}
          {loading ? <p className="connection-muted">Loading activity…</p> : items.length === 0 ? <div className="calendar-placeholder-copy"><div className="research-start-title">No activity in this view yet.</div><p>Workspace changes and operational outcomes will be recorded here.</p></div> : (
            <div className="activity-timeline">
              {items.map((item) => (
                <div className="activity-timeline-row" key={item.id}>
                  <span className="activity-timeline-marker"><Activity size={14} /></span>
                  <div className="activity-timeline-copy"><div className="activity-timeline-heading"><strong>{item.summary}</strong><Badge variant="outline">{formatActivityType(item.eventType)}</Badge></div><p>{item.actorName ? `By ${item.actorName}` : "OX system event"} · {item.entityType.replaceAll("_", " ")} #{item.entityId}</p></div>
                  <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
                </div>
              ))}
            </div>
          )}
          {hasMore && <div className="activity-load-more"><Button variant="outline" disabled={loadingMore} onClick={() => void load(cursor, true)}>{loadingMore ? "Loading…" : "Load older activity"}</Button></div>}
        </CardContent>
      </Card>
    </div>
  );
}

function PageIntro({ eyebrow, title, description, action }: { eyebrow: string; title: React.ReactNode; description: string; action?: React.ReactNode }) {
  return <div className="page-intro"><div><div className="eyebrow">{eyebrow}</div><div className="page-title">{title}</div><div className="page-description">{description}</div></div>{action}</div>;
}

function MetricCard({ label, value, change, note, icon: Icon, tone = "default" }: { label: string; value: string; change?: string; note: string; icon: React.ElementType; tone?: "default" | "positive" | "accent" }) {
  return (
    <Card className="metric-card">
      <CardContent className="metric-card-content">
        <div className="metric-topline"><span>{label}</span><span className={"metric-icon metric-icon-" + tone}><Icon size={16} /></span></div>
        <div className="metric-value-row"><div className="metric-value">{value}</div>{change && <Badge variant="success"><TrendingUp size={11} /> {change}</Badge>}</div>
        <div className="metric-note">{note}</div>
      </CardContent>
    </Card>
  );
}

function OverviewPage({ drafts, pending, sources, overview, onApprove, onNavigate }: {
  drafts: Draft[]; pending: number; sources: string[]; overview: WorkspaceOverview | null;
  onApprove: (id: number) => void; onNavigate: (section: Section) => void;
}) {
  const metrics = overview?.metrics;
  const activity = overview?.activityByDay ?? [];
  const peak = Math.max(1, ...activity.map((item) => item.count));
  return (
    <div className="page-stack">
      <PageIntro eyebrow="WORKSPACE / OVERVIEW" title={<>Make room for <span className="title-accent">better work.</span></>} description="Your connected systems, monitored signals, active agent work and important decisions—in one operational view." action={<Button onClick={() => onNavigate("agent")}><Sparkles size={16} /> Start with OX <ArrowRight size={15} /></Button>} />
      <div className="metric-grid">
        <MetricCard label="Connected accounts" value={metrics ? String(metrics.connectedAccounts) : "—"} note="Accounts ready for use" icon={Users} />
        <MetricCard label="Research signals" value={metrics ? metrics.researchSignals.toLocaleString() : "—"} note="Items captured in the last 7 days" icon={Radio} tone="accent" />
        <MetricCard label="Drafts to review" value={String(metrics?.draftsToReview ?? pending).padStart(2, "0")} note="Current review queue" icon={FileText} tone="positive" />
        <MetricCard label="Published this month" value={metrics ? String(metrics.publishedThisMonth) : "—"} note="Confirmed provider posts" icon={CalendarClock} />
      </div>

      <div className="overview-main-grid">
        <Card className="signal-card">
          <CardHeader className="section-card-header">
            <div><div className="section-kicker"><span className="live-indicator" /> WORKSPACE PULSE</div><CardTitle>Build momentum, not noise.</CardTitle><CardDescription>Recorded workspace activity across the last seven days.</CardDescription></div>
            <Badge variant="outline">{overview?.timezone ?? "Workspace timezone"}</Badge>
          </CardHeader>
          <CardContent>
            <div className="pulse-visual">
              <div className="pulse-chart-labels"><span>Activity events</span><span>Last 7 days</span></div>
              {activity.length > 0 ? <>
                <div className="pulse-bars" aria-label="Workspace activity over the last seven days">{activity.map((item) => <span key={item.date} title={item.label + ": " + item.count + " events"} style={{ height: Math.max(4, (item.count / peak) * 100) + "%" }} />)}</div>
                <div className="pulse-chart-axis">{activity.map((item) => <span key={item.date}>{item.label.toUpperCase()}</span>)}</div>
              </> : <div className="activity-empty"><strong>No activity has been recorded yet.</strong><p>Content changes, approvals, agent runs and delivery outcomes will appear here.</p></div>}
              <div className="pulse-footnote"><span><span className="legend-dot" /> Persisted audit events</span><span>{overview ? "Updated " + new Date(overview.generatedAt).toLocaleTimeString() : "Loading live metrics"}</span></div>
            </div>
          </CardContent>
        </Card>
        <Card className="next-step-card">
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">YOUR NEXT MOVE</div><CardTitle>Give OX a direction.</CardTitle><CardDescription>A strong first run starts with a clear brief.</CardDescription></div>
            <span className="next-step-icon"><WandSparkles size={20} /></span>
          </CardHeader>
          <CardContent>
            <div className="next-step-list">
              <div className="next-step-item"><span className="step-number">01</span><span><strong>Set your brand context</strong><small>Audience, voice and content pillars</small></span><Badge variant="outline">To do</Badge></div>
              <div className="next-step-item"><span className="step-number">02</span><span><strong>Choose research sources</strong><small>{sources.length} sources saved to your workspace</small></span><Badge variant="success">Started</Badge></div>
              <div className="next-step-item"><span className="step-number">03</span><span><strong>Prepare your first brief</strong><small>Turn a topic into useful content</small></span><Badge variant="outline">To do</Badge></div>
            </div>
            <Button variant="secondary" className="next-step-button" onClick={() => onNavigate("settings")}>Configure workspace <ArrowRight size={14} /></Button>
          </CardContent>
        </Card>
      </div>

      <div className="lower-grid">
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">WORK IN PROGRESS</div><CardTitle>Recently prepared</CardTitle><CardDescription>Drafts and work items waiting for your judgement.</CardDescription></div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate("content")}>View studio <ArrowUpRight size={14} /></Button>
          </CardHeader>
          <CardContent><DraftList drafts={drafts.slice(0, 3)} onApprove={onApprove} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">AGENT ACTIVITY</div><CardTitle>{metrics?.activeAgentRuns ? metrics.activeAgentRuns + " active runs" : "No active runs"}</CardTitle><CardDescription>{metrics?.activeAgentRuns ? "Agent workflows currently queued or running." : "Completed runs are recorded in the activity timeline."}</CardDescription></div>
            <span className="activity-icon"><Activity size={17} /></span>
          </CardHeader>
          <CardContent>
            <div className="activity-empty"><div className="activity-empty-art"><span /><span /><span /><Sparkles size={20} /></div><strong>{metrics?.activeAgentRuns ? "OX is working through your queue." : "Your next useful signal starts here."}</strong><p>{metrics?.activeAgentRuns ? "Open the agent to follow the active conversation and run status." : "Ask OX to explore a topic, compare perspectives or prepare a research brief."}</p><Button variant="outline" onClick={() => onNavigate("agent")}>Open OX agent <ArrowRight size={14} /></Button></div>
          </CardContent>
        </Card>
      </div>
      <Card className="sources-overview">
        <CardContent className="sources-overview-content">
          <div className="sources-overview-copy"><span className="section-kicker">RESEARCH INPUTS</span><strong>Your source mix</strong><small>Shape the signal OX pays attention to.</small></div>
          <div className="source-pill-list">{sources.slice(0, 4).map((source) => <Badge key={source} variant="secondary"><span className="source-pill-dot" />{source}</Badge>)}</div>
          <Button variant="ghost" size="sm" onClick={() => onNavigate("sources")}>Manage sources <ArrowUpRight size={14} /></Button>
        </CardContent>
      </Card>
    </div>
  );
}

function DraftList({ drafts, onApprove, onReject, onEdit, empty = "No drafts to show." }: { drafts: Draft[]; onApprove: (id: number) => void; onReject?: (id: number) => void; onEdit?: (draft: Draft, body: string) => Promise<boolean>; empty?: string }) {
  if (!drafts.length) return <div className="empty-inline"><div className="empty-inline-icon"><CheckCircle2 size={19} /></div><strong>All clear</strong><span>{empty}</span></div>;
  return <div className="draft-list">{drafts.map((draft) => (
    <div className="draft-row" key={draft.id}>
      <div className={"platform-mark platform-" + draft.platform.toLowerCase()}>{getPlatformLabel(draft.platform)}</div>
      <div className="draft-copy"><div className="draft-title-line"><strong>{draft.title}</strong><Badge variant={draft.status === "Approved" ? "success" : draft.status === "Scheduled" ? "outline" : draft.status === "Rejected" ? "outline" : "warning"}>{draft.status}</Badge></div><p>{draft.body}</p><div className="draft-meta"><span>{draft.platform}</span><span className="meta-dot" /><span>{draft.kind}</span><span className="meta-dot" /><span>Revision {draft.revision}</span><span className="meta-dot" /><span>{draft.updated}</span></div></div>
      {onEdit && <EditDraftDialog draft={draft} onSave={onEdit} />}
      {draft.status === "Needs review" && <div className="draft-review-actions">{onReject && <Button size="sm" variant="ghost" onClick={() => onReject(draft.id)}>Reject</Button>}<Button size="sm" variant="outline" className="draft-approve" onClick={() => onApprove(draft.id)}><Check size={13} /> Approve</Button></div>}
    </div>
  ))}</div>;
}

function AgentPage({ messages, prompt, setPrompt, onSend, sending, activeRunId, runStatus, onCancelRun, sourceCount, conversations, conversationId, onNewConversation, onSelectConversation, onCreateDraft, recoverableRuns, recoveryHistory, canRecoverRuns, recoveringRunId, recoveryFeedback, recoveryError, onRecoverRun }: { messages: { role: string; text: string }[]; prompt: string; setPrompt: (value: string) => void; onSend: () => void; sending: boolean; activeRunId: number | null; runStatus: string | null; onCancelRun: () => void; sourceCount: number; conversations: AgentConversation[]; conversationId: number | null; onNewConversation: () => void; onSelectConversation: (id: number) => void; onCreateDraft: (input: { platform: string; body: string }) => Promise<boolean>; recoverableRuns: RecoverableAgentRun[]; recoveryHistory: AgentRecoveryHistoryItem[]; canRecoverRuns: boolean; recoveringRunId: number | null; recoveryFeedback: string | null; recoveryError: string | null; onRecoverRun: (run: RecoverableAgentRun) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="OX AGENT" title={<>Think clearly. <span className="title-accent">Move deliberately.</span></>} description="Investigate questions, work with workspace context and prepare permitted actions for review." action={<Badge variant="success">Workspace model</Badge>} />
    <div className="agent-workspace-grid">
      <Card className="agent-chat-card">
        <div className="agent-chat-header"><div className="agent-identity"><div className="agent-avatar"><Sparkles size={18} /></div><span><strong>OX assistant</strong><small>Reasoning and task workspace</small></span></div><Badge variant={activeRunId !== null ? "outline" : "success"}>{activeRunId !== null ? (runStatus === "cancellation_requested" ? "Stopping run" : runStatus === "running" ? "Running" : "Queued") : "Workspace model"}</Badge></div>
        <ScrollArea className="agent-messages"><div className="agent-message-list">{messages.map((message, index) => (
          <div className={"agent-message " + (message.role === "You" ? "agent-message-user" : "")} key={index}>
            <Avatar className="message-avatar"><AvatarFallback>{message.role === "You" ? "Y" : <Sparkles size={14} />}</AvatarFallback></Avatar>
            <div className="message-content">
              <div className="message-author">{message.role}<span>{index === 0 ? "Welcome" : "Just now"}</span></div>
              <div className="message-bubble">{message.text}</div>
              {message.role !== "You" && index > 0 && <SaveAgentDraftDialog content={message.text} onCreate={onCreateDraft} />}
            </div>
          </div>
        ))}</div></ScrollArea>
        <div className="agent-composer"><Textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe what you want to research, understand or create…" rows={3} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSend(); } }} /><div className="composer-footer"><span><Command size={12} /> Enter to send <span className="composer-hint">· Shift + Enter for a new line</span></span><div className="composer-actions">{activeRunId !== null && <Button variant="outline" size="sm" onClick={onCancelRun} disabled={runStatus === "cancellation_requested"}>Stop run <X size={13} /></Button>}<Button onClick={onSend} disabled={!prompt.trim() || sending}>{sending ? "Working…" : "Send message"} <Send size={14} /></Button></div></div></div>
      </Card>
      <div className="agent-side-stack">
        <Card className="agent-history-card">
          <CardHeader className="agent-history-header">
            <div><div className="section-kicker">HISTORY</div><CardTitle>Conversations</CardTitle></div>
            <Button size="icon" variant="outline" aria-label="New conversation" onClick={onNewConversation}><Plus size={15} /></Button>
          </CardHeader>
          <CardContent className="agent-history-list">
            {conversations.length === 0 ? (
              <p className="agent-history-empty">Your saved conversations will appear here.</p>
            ) : conversations.map((conversation) => (
              <Button
                key={conversation.id}
                variant="ghost"
                className={"agent-history-item" + (conversation.id === conversationId ? " agent-history-item-active" : "")}
                onClick={() => onSelectConversation(conversation.id)}
                disabled={sending}
              >
                <MessageSquareText size={15} />
                <span><strong>{conversation.title}</strong><small>{conversation.lastMessageAt ? new Date(conversation.lastMessageAt).toLocaleDateString() : "No messages yet"}</small></span>
              </Button>
            ))}
          </CardContent>
        </Card>
        {canRecoverRuns && (recoverableRuns.length > 0 || recoveryHistory.length > 0 || recoveryFeedback || recoveryError) && <Card>
          <CardHeader>
            <div className="section-kicker">OPERATOR RECOVERY</div>
            <CardTitle>{recoverableRuns.length > 0 ? "Exhausted Workflow dispatch" : "Dispatch recovery history"}</CardTitle>
            <CardDescription>{recoverableRuns.length > 0 ? "Eligible runs can be returned to the dispatch queue using their existing deterministic Workflow identity." : "Review operator authorizations and the latest persisted outcomes of recovered runs."}</CardDescription>
          </CardHeader>
          <CardContent className="agent-history-list">
            {recoverableRuns.map((run) => <div className="agent-history-item" key={run.id}>
              <span><strong>Run #{run.id}</strong><small>Dispatch attempts exhausted · no Workflow ID linked</small></span>
              <Button size="sm" variant="outline" onClick={() => onRecoverRun(run)} disabled={recoveringRunId !== null || activeRunId !== null}>
                {recoveringRunId === run.id ? "Authorizing…" : "Retry existing run"}
              </Button>
            </div>)}
            {recoveryFeedback && <p className="connection-muted">{recoveryFeedback}</p>}
            {recoveryError && <p className="form-error">{recoveryError}</p>}
            {recoveryHistory.length > 0 && <div className="agent-recovery-history">
              <div className="section-kicker">RECENT RECOVERY OUTCOMES</div>
              {recoveryHistory.slice(0, 5).map((entry) => <div className="agent-history-item" key={entry.runId}>
                <span>
                  <strong>Run #{entry.runId} · {entry.currentOutcome.replaceAll("_", " ")}</strong>
                  <small>{entry.requestedBy} · {entry.previousDispatchAttempts} dispatch attempts · {new Date(entry.requestedAt).toLocaleString()}</small>
                  <small>{entry.workflowRunId ? `Workflow linked: ${entry.workflowRunId}` : entry.providerObservation ? `Provider: ${entry.providerObservation}` : entry.errorCode ? `Failure: ${entry.errorCode}` : "No provider handoff confirmed yet"}</small>
                </span>
              </div>)}
            </div>}
          </CardContent>
        </Card>}
        <Card><CardHeader><div className="section-kicker">RUN CONTEXT</div><CardTitle>Workspace context</CardTitle><CardDescription>What OX will use to guide its work.</CardDescription></CardHeader><CardContent className="context-list"><ContextRow label="Brand profile" value="Not configured" /><ContextRow label="Research sources" value={sourceCount + " selected"} /><ContextRow label="Approval policy" value="Always required" /><ContextRow label="Execution mode" value="Workspace model preference" /></CardContent></Card>
        <Card className="agent-capability-card"><CardHeader><div className="section-kicker">DESIGNED FOR</div><CardTitle>More than a chat box.</CardTitle></CardHeader><CardContent><div className="capability-item"><Compass size={16} /><span><strong>Research with evidence</strong><small>Source selection and provenance</small></span></div><div className="capability-item"><Layers3 size={16} /><span><strong>Platform-aware content</strong><small>Distinct drafts for each channel</small></span></div><div className="capability-item"><ShieldCheck size={16} /><span><strong>Human approval</strong><small>You retain publishing control</small></span></div></CardContent></Card>
      </div>
    </div>
  </div>;
}

function SaveAgentDraftDialog({ content, onCreate }: { content: string; onCreate: (input: { platform: string; body: string }) => Promise<boolean> }) {
  const platformId = useId();
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState("linkedin");
  const [body, setBody] = useState(content);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || pending) return;
    setPending(true);
    setError("");
    try {
      const saved = await onCreate({ platform, body: body.trim() });
      if (!saved) {
        setError("The draft could not be saved. Check the workspace and try again.");
        return;
      }
      setOpen(false);
    } catch {
      setError("Unable to save this response as a draft.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) { setBody(content); setError(""); } }}>
      <Button size="sm" variant="outline" className="agent-save-draft" onClick={() => setOpen(true)}><FileText size={13} /> Save to content</Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save assistant response</DialogTitle>
          <DialogDescription>Choose a destination platform and edit the response before adding it to your content review queue.</DialogDescription>
        </DialogHeader>
        <form className="auth-form" onSubmit={submit}>
          <div className="auth-field">
            <Label htmlFor={platformId}>Publishing platform</Label>
            <Select value={platform} onValueChange={setPlatform}>
              <SelectTrigger id={platformId}><SelectValue placeholder="Choose a platform" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="linkedin">LinkedIn</SelectItem>
                <SelectItem value="x">X</SelectItem>
                <SelectItem value="facebook_page">Facebook Page</SelectItem>
                <SelectItem value="daily_dev">daily.dev</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="auth-field">
            <Label htmlFor={contentId}>Draft content</Label>
            <Textarea id={contentId} value={body} onChange={(event) => setBody(event.target.value)} maxLength={20000} rows={8} required />
          </div>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <Button type="submit" disabled={pending || !body.trim()}>{pending ? "Saving draft…" : "Save draft for review"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContextRow({ label, value }: { label: string; value: string }) {
  return <div className="context-row"><span>{label}</span><strong>{value}</strong></div>;
}

type ResearchFeedSource = { id: number; label: string; sourceType: string; sourceUrl: string | null; isEnabled: boolean };
type ActiveResearchRun = { runId: number; workflowRunId: string | null; sourceId: number; sourceLabel: string; sourceType: string; status: "queued" | "running" | "succeeded" | "failed" | "cancelled"; itemsFound: number; errorCode: string | null };
type ResearchItem = { id: number; sourceId: number; sourceLabel: string; title: string; url: string; canonicalUrl: string | null; summary: string; description: string; contentHash: string | null; extractionStatus: "feed_excerpt" | "extracted" | "failed"; extractionError: string | null; author: string | null; publishedAt: string | null; fetchedAt: string };
type ResearchBrief = {
  id: number; title: string; researchQuestion: string; summary: string;
  status: "draft" | "ready" | "archived"; updatedAt: string;
  evidence: Array<{ id: number; title: string; url: string; summary: string; sourceLabel: string; note: string }>;
};

type ModelSynthesis = {
  id: number;
  synthesis: string;
  findings: Array<{
    claim: string;
    assessment: "supporting" | "contradicting" | "mixed" | "insufficient";
    citations: Array<{ evidenceId: number; quote: string; stance: "supporting" | "contradicting" | "contextual"; verified: true }>;
  }>;
  limitations: string[];
  modelGateway: string;
  modelProvider: string;
  modelId: string;
  createdAt: string;
};
type BriefAnalysis = {
  analysis: {
    method: string;
    methodDescription: string;
    scoreMeaning: string;
    sourceTextLimit: string;
    assessmentMeaning: string;
  };
  evidence: Array<{
    id: number; title: string; url: string; sourceLabel: string;
    relevanceScore: number; matchedTerms: string[]; matchedPassages: string[];
    assessment: "unassessed"; assessmentNote: string;
    excerptBasis: "feed_excerpt" | "article_text" | "title_only";
    metadataCompleteness: number;
    completenessSignals: string[];
  }>;
  provenance?: { evidenceCount: number; publisherHostCount: number; duplicateGroups: Array<{ evidenceIds: number[]; basis: "canonical_url" | "content_hash" | "same_text" }>; notes: string[] };
  semanticRanking?: { id: number; rankings: Array<{ evidenceId: number; relevanceScore: number; rationale: string }>; modelGateway: string; modelProvider: string; modelId: string; createdAt: string } | null;
  modelSynthesis?: ModelSynthesis | null;
};

function ResearchPage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  const [feedSources, setFeedSources] = useState<ResearchFeedSource[]>([]);
  const [items, setItems] = useState<ResearchItem[]>([]);
  const [briefs, setBriefs] = useState<ResearchBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningSourceId, setRunningSourceId] = useState<number | null>(null);
  const [activeRun, setActiveRun] = useState<ActiveResearchRun | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [briefTitle, setBriefTitle] = useState("");
  const [researchQuestion, setResearchQuestion] = useState("");
  const [briefSummary, setBriefSummary] = useState("");
  const [selectedEvidence, setSelectedEvidence] = useState<number[]>([]);
  const [savingBrief, setSavingBrief] = useState(false);
  const [editingBrief, setEditingBrief] = useState<ResearchBrief | null>(null);
  const [analysisByBrief, setAnalysisByBrief] = useState<Record<number, BriefAnalysis>>({});
  const [analyzingBriefId, setAnalyzingBriefId] = useState<number | null>(null);
  const [synthesizingBriefId, setSynthesizingBriefId] = useState<number | null>(null);
  const [rankingBriefId, setRankingBriefId] = useState<number | null>(null);

  async function refresh() {
    const [sourceResponse, researchResponse, briefResponse] = await Promise.all([
      fetch("/api/sources", { cache: "no-store" }),
      fetch("/api/research/items", { cache: "no-store" }),
      fetch("/api/research/briefs", { cache: "no-store" }),
    ]);
    if (!sourceResponse.ok || !researchResponse.ok || !briefResponse.ok) throw new Error("Research data could not be loaded. The database migrations may still be pending.");
    const sourcePayload = await sourceResponse.json() as { sources: ResearchFeedSource[] };
    const researchPayload = await researchResponse.json() as { items: ResearchItem[] };
    const briefPayload = await briefResponse.json() as { briefs: ResearchBrief[] };
    setFeedSources(sourcePayload.sources);
    setItems(researchPayload.items);
    setBriefs(briefPayload.briefs);
  }

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/sources", { cache: "no-store" }).then((response) => {
        if (!response.ok) throw new Error("sources_unavailable");
        return response.json() as Promise<{ sources: ResearchFeedSource[] }>;
      }),
      fetch("/api/research/items", { cache: "no-store" }).then((response) => {
        if (!response.ok) throw new Error("research_unavailable");
        return response.json() as Promise<{ items: ResearchItem[] }>;
      }),
      fetch("/api/research/briefs", { cache: "no-store" }).then((response) => {
        if (!response.ok) throw new Error("briefs_unavailable");
        return response.json() as Promise<{ briefs: ResearchBrief[] }>;
      }),
      fetch("/api/research/runs", { cache: "no-store" }).then((response) => {
        if (!response.ok) throw new Error("research_runs_unavailable");
        return response.json() as Promise<{ runs: Array<{
          runId: number; workflowRunId: string | null; sourceId: number;
          sourceLabel: string; sourceType: string;
          status: ActiveResearchRun["status"]; itemsFound: number; errorCode: string | null;
        }> }>;
      }),
    ]).then(([sourcePayload, researchPayload, briefPayload, runPayload]) => {
      if (!active) return;
      setFeedSources(sourcePayload.sources);
      setItems(researchPayload.items);
      setBriefs(briefPayload.briefs);
      const latestRun = runPayload.runs[0];
      if (latestRun) {
        setActiveRun({ ...latestRun, workflowRunId: latestRun.workflowRunId });
        if (latestRun.status === "queued" || latestRun.status === "running") {
          setRunningSourceId(latestRun.sourceId);
        }
      }
    }).catch(() => {
      if (active) setError("Research data is unavailable. Confirm migrations 0006 through 0011 have been applied, then retry.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function ingest(sourceId: number) {
    setRunningSourceId(sourceId);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/research/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId }),
      });
      const payload = await response.json() as {
        runId?: number; workflowRunId?: string; status?: "queued";
        error?: string; code?: string;
      };
      if (!response.ok || !payload.runId || !payload.workflowRunId) {
        throw new Error(payload.code || payload.error || "Research ingestion could not be queued.");
      }
      const source = feedSources.find((item) => item.id === sourceId);
      setActiveRun({
        runId: payload.runId,
        workflowRunId: payload.workflowRunId,
        sourceId,
        sourceLabel: source?.label ?? "Research source",
        sourceType: source?.sourceType ?? "rss",
        status: "queued",
        itemsFound: 0,
        errorCode: null,
      });
      setNotice("Research ingestion queued. You can leave this page while the workflow runs.");
    } catch (caught) {
      setRunningSourceId(null);
      setError(caught instanceof Error ? caught.message.replaceAll("_", " ") : "Research ingestion failed.");
    }
  }

  async function cancelResearchRun() {
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) return;
    setError("");
    try {
      const response = await fetch("/api/research/runs/" + activeRun.runId + "/cancel", { method: "POST" });
      const payload = await response.json() as { status?: "cancelled"; error?: string };
      if (!response.ok) throw new Error(payload.error || "The research run could not be cancelled.");
      setActiveRun((current) => current?.runId === activeRun.runId
        ? { ...current, status: "cancelled" }
        : current);
      setRunningSourceId(null);
      setNotice("Research ingestion cancelled.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The research run could not be cancelled.");
    }
  }

  useEffect(() => {
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch("/api/research/runs/" + activeRun.runId, { cache: "no-store" });
        if (!response.ok) throw new Error("Research run status is temporarily unavailable.");
        const payload = await response.json() as {
          status: ActiveResearchRun["status"];
          itemsFound: number;
          errorCode: string | null;
        };
        if (cancelled) return;
        if (payload.status === "succeeded" || payload.status === "failed" || payload.status === "cancelled") {
          setActiveRun((current) => current?.runId === activeRun.runId
            ? { ...current, status: payload.status, itemsFound: payload.itemsFound, errorCode: payload.errorCode }
            : current);
          setRunningSourceId(null);
          if (payload.status === "succeeded") {
            setNotice(activeRun.sourceType === "website"
              ? "Article extracted and saved."
              : "Feed checked. " + payload.itemsFound + " entries saved or refreshed.");
            void refresh().catch(() => setError("Ingestion completed, but the evidence list could not be refreshed."));
          } else if (payload.status === "failed") {
            setError((payload.errorCode || "research_workflow_failed").replaceAll("_", " "));
          }
          return;
        }
        setActiveRun((current) => current?.runId === activeRun.runId
          ? { ...current, status: payload.status, itemsFound: payload.itemsFound, errorCode: payload.errorCode }
          : current);
      } catch {
        // Retry status reads without interrupting a durable workflow.
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeRun?.runId, activeRun?.status]);

  function toggleEvidence(id: number) {
    setSelectedEvidence((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : current.length < 30 ? [...current, id] : current);
  }

  async function createBrief(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingBrief(true);
    setError("");
    try {
      const response = await fetch("/api/research/briefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: briefTitle, researchQuestion, summary: briefSummary,
          evidenceItemIds: selectedEvidence,
        }),
      });
      const payload = await response.json() as { brief?: { id: number }; error?: string };
      if (!response.ok || !payload.brief) throw new Error(payload.error || "The research brief could not be saved.");
      setNotice("Research brief saved with " + selectedEvidence.length + " linked evidence item(s).");
      setBriefTitle("");
      setResearchQuestion("");
      setBriefSummary("");
      setSelectedEvidence([]);
      setCreateOpen(false);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the research brief.");
    } finally {
      setSavingBrief(false);
    }
  }

  async function updateBrief(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingBrief) return;
    setSavingBrief(true);
    setError("");
    try {
      const response = await fetch("/api/research/briefs/" + editingBrief.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: editingBrief.summary,
          status: editingBrief.status,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "The brief could not be updated.");
      setEditingBrief(null);
      setNotice("Research brief updated.");
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the brief.");
    } finally {
      setSavingBrief(false);
    }
  }

  async function analyzeBrief(briefId: number) {
    setAnalyzingBriefId(briefId);
    setError("");
    try {
      const response = await fetch("/api/research/briefs/" + briefId + "/analysis", { cache: "no-store" });
      const payload = await response.json() as BriefAnalysis & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Evidence analysis failed.");
      setAnalysisByBrief((current) => ({ ...current, [briefId]: payload }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Evidence analysis failed.");
    } finally {
      setAnalyzingBriefId(null);
    }
  }

  async function rankBriefSemantically(briefId: number) {
    setRankingBriefId(briefId);
    setError("");
    try {
      const response = await fetch("/api/research/briefs/" + briefId + "/ranking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Semantic evidence ranking failed.");
      const refreshResponse = await fetch("/api/research/briefs/" + briefId + "/analysis", { cache: "no-store" });
      const refreshed = await refreshResponse.json() as BriefAnalysis & { error?: string };
      if (!refreshResponse.ok) throw new Error(refreshed.error || "Ranking was saved, but the evidence view could not be refreshed.");
      setAnalysisByBrief((current) => ({ ...current, [briefId]: refreshed }));
      setNotice("Model-assisted semantic ranking saved. Scores describe relevance, not source credibility.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Semantic evidence ranking failed.");
    } finally {
      setRankingBriefId(null);
    }
  }

  async function synthesizeBrief(briefId: number) {
    setSynthesizingBriefId(briefId);
    setError("");
    try {
      const response = await fetch("/api/research/briefs/" + briefId + "/analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Research synthesis failed.");
      const refreshResponse = await fetch("/api/research/briefs/" + briefId + "/analysis", { cache: "no-store" });
      const refreshed = await refreshResponse.json() as BriefAnalysis & { error?: string };
      if (!refreshResponse.ok) throw new Error(refreshed.error || "Synthesis was saved, but the analysis view could not be refreshed.");
      setAnalysisByBrief((current) => ({ ...current, [briefId]: refreshed }));
      setNotice("Model-assisted synthesis saved with source-verified quotations.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Research synthesis failed.");
    } finally {
      setSynthesizingBriefId(null);
    }
  }

  const rssSources = feedSources.filter((source) => source.sourceType === "rss" && source.sourceUrl && source.isEnabled);
  const websiteSources = feedSources.filter((source) => source.sourceType === "website" && source.sourceUrl && source.isEnabled);
  return <div className="page-stack">
    <PageIntro eyebrow="INTELLIGENCE / RESEARCH" title={<>Find the signal <span className="title-accent">beneath the noise.</span></>} description="Collect RSS entries and extract readable text from individual public web articles, preserve provenance, and organize evidence into research briefs." action={<Button onClick={() => onNavigate("sources")}><Plus size={15} /> Configure sources</Button>} />
    <div className="research-stat-grid">
      <MetricCard label="RSS feeds" value={String(rssSources.length)} note="Enabled feed URLs" icon={Radio} />
      <MetricCard label="Web pages" value={String(websiteSources.length)} note="On-demand article sources" icon={Globe2} />
      <MetricCard label="Collected entries" value={String(items.length)} note="Latest 100 workspace items" icon={Activity} tone="accent" />
      <MetricCard label="Saved briefs" value={String(briefs.length)} note="Workspace research records" icon={FileText} />
    </div>
    {notice && <div className="auth-success" role="status">{notice}</div>}
    {error && <div className="auth-error" role="alert">{error}</div>}
    {activeRun && <Card>
      <CardContent className="research-run-status">
        <div>
          <div className="section-kicker">RESEARCH RUN #{activeRun.runId}</div>
          <strong>{activeRun.sourceLabel}</strong>
          <p>{activeRun.status === "queued" ? "Waiting for a workflow worker…" :
            activeRun.status === "running" ? "Fetching and saving source evidence…" :
            activeRun.status === "succeeded" ? activeRun.itemsFound + " evidence record(s) saved." :
            activeRun.status === "cancelled" ? "The run was cancelled." :
            "The run failed: " + (activeRun.errorCode ?? "unknown error").replaceAll("_", " ")}</p>
        </div>
        {(activeRun.status === "queued" || activeRun.status === "running") &&
          <Button size="sm" variant="outline" onClick={() => void cancelResearchRun()}>Cancel run</Button>}
      </CardContent>
    </Card>}
    <Card>
      <CardHeader><div className="section-kicker">SOURCE INGESTION</div><CardTitle>Workspace sources</CardTitle><CardDescription>Fetch RSS feeds or extract an individual public article on demand. Website entries are deduplicated by canonical URL within each source.</CardDescription></CardHeader>
      <CardContent className="page-stack">
        {rssSources.length === 0 ? <div className="empty-inline"><div className="empty-inline-icon"><Rss size={19} /></div><strong>No RSS feed URLs configured</strong><span>Add an HTTPS RSS or Atom feed URL in Sources to begin collecting entries.</span><Button variant="outline" onClick={() => onNavigate("sources")}>Add a feed</Button></div> :
          <div className="selected-source-list">{rssSources.map((source) => <div className="selected-source-row" key={source.id}>
            <span><span className="source-status-dot" /><span><strong>{source.label}</strong><small>{source.sourceUrl}</small></span></span>
            <Button size="sm" variant="outline" onClick={() => void ingest(source.id)} disabled={runningSourceId !== null}>{runningSourceId === source.id ? "Fetching…" : "Fetch feed"}</Button>
          </div>)}</div>}
        {websiteSources.length > 0 && <div className="page-stack"><div className="section-kicker">WEBSITE ARTICLES</div><div className="selected-source-list">{websiteSources.map((source) => <div className="selected-source-row" key={source.id}>
          <span><span className="source-status-dot" /><span><strong>{source.label}</strong><small>{source.sourceUrl}</small></span></span>
          <Button size="sm" variant="outline" onClick={() => void ingest(source.id)} disabled={runningSourceId !== null}>{runningSourceId === source.id ? "Extracting…" : "Extract article"}</Button>
        </div>)}</div></div>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader className="section-card-header"><div><div className="section-kicker">RESEARCH WORKSPACE</div><CardTitle>Saved briefs</CardTitle><CardDescription>Turn collected source material into an editable research record. Generate a separately saved, source-cited synthesis through the workspace model gateway.</CardDescription></div><Button onClick={() => { setError(""); setCreateOpen(true); }} disabled={items.length === 0}><Plus size={15} /> New brief</Button></CardHeader>
      <CardContent>
        {loading ? <div className="empty-inline">Loading research briefs…</div> : briefs.length === 0 ? <div className="empty-inline"><FileText size={20} /><strong>No saved briefs yet</strong><span>Collect entries, select relevant evidence below, then create a brief.</span></div> :
          <div className="draft-list">{briefs.map((brief) => {
            const analysis = analysisByBrief[brief.id];
            return <article className="draft-row" key={brief.id}>
            <div className="source-icon"><FileText size={16} /></div>
            <div className="draft-copy"><div className="draft-title-line"><strong>{brief.title}</strong><Badge variant={brief.status === "ready" ? "success" : brief.status === "archived" ? "outline" : "warning"}>{brief.status}</Badge></div>
              <p>{brief.researchQuestion}</p>
              {brief.summary && <p>{brief.summary}</p>}
              <div className="draft-meta"><span>{brief.evidence.length} evidence item(s)</span><span className="meta-dot" /><span>Updated {new Date(brief.updatedAt).toLocaleString()}</span></div>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setEditingBrief(brief)}>Edit summary and status</Button>
              <Button size="sm" variant="secondary" className="mt-2 ml-2" onClick={() => void analyzeBrief(brief.id)} disabled={analyzingBriefId !== null || rankingBriefId !== null || synthesizingBriefId !== null}>
                <Sparkles size={13} /> {analyzingBriefId === brief.id ? "Ranking evidence…" : "Analyze evidence"}
              </Button>
              <Button size="sm" variant="secondary" className="mt-2 ml-2" onClick={() => void rankBriefSemantically(brief.id)} disabled={rankingBriefId !== null || synthesizingBriefId !== null || analyzingBriefId !== null}>
                <Sparkles size={13} /> {rankingBriefId === brief.id ? "Semantic ranking…" : "Semantic rerank"}
              </Button>
              <Button size="sm" variant="secondary" className="mt-2 ml-2" onClick={() => void synthesizeBrief(brief.id)} disabled={synthesizingBriefId !== null || analyzingBriefId !== null || rankingBriefId !== null}>
                <WandSparkles size={13} /> {synthesizingBriefId === brief.id ? "Generating synthesis…" : "Generate AI synthesis"}
              </Button>
              {analysis && <div className="evidence-analysis-panel">
                <div className="section-kicker">EVIDENCE INTELLIGENCE / {analysis.analysis.method}</div>
                <p>{analysis.analysis.methodDescription}</p>
                {analysis.provenance && <div className="evidence-provenance-panel">
                  <div className="draft-title-line"><strong>Evidence provenance</strong><Badge variant="outline">{analysis.provenance.publisherHostCount} publisher host(s)</Badge><Badge variant={analysis.provenance.duplicateGroups.length ? "warning" : "success"}>{analysis.provenance.duplicateGroups.length} exact duplicate group(s)</Badge></div>
                  <p>{analysis.provenance.evidenceCount} attached item(s) across {analysis.provenance.publisherHostCount} distinct host(s). Host diversity is descriptive and does not establish independent ownership or editorial review.</p>
                  {analysis.provenance.duplicateGroups.map((group, index) => <p key={index}>Repeated evidence IDs {group.evidenceIds.join(", ")} · match basis: {group.basis.replace("_", " ")}</p>)}
                  <small>{analysis.provenance.notes.join(" ")}</small>
                </div>}
                <div className="draft-list">{analysis.evidence.map((item) => <div className="draft-row" key={item.id}>
                  <div className="draft-copy">
                    <div className="draft-title-line"><strong>{item.title}</strong><Badge variant={item.relevanceScore >= 50 ? "success" : "outline"}>{item.relevanceScore}% lexical</Badge><Badge variant={item.metadataCompleteness >= 70 ? "success" : item.metadataCompleteness >= 40 ? "warning" : "outline"}>{item.metadataCompleteness}% metadata</Badge>{analysis.semanticRanking?.rankings.find((rank) => rank.evidenceId === item.id) && <Badge variant="outline">{analysis.semanticRanking.rankings.find((rank) => rank.evidenceId === item.id)?.relevanceScore}% semantic</Badge>}</div>
                    <div className="draft-meta"><span>{item.sourceLabel}</span><span className="meta-dot" /><span>{item.excerptBasis === "article_text" ? "Extracted article text" : item.excerptBasis === "feed_excerpt" ? "Feed excerpt" : "Title only"}</span></div>
                    {item.matchedTerms.length > 0 && <p>Matched terms: {item.matchedTerms.join(", ")}</p>}{item.completenessSignals.length > 0 && <p>Record completeness: {item.completenessSignals.join(" · ")}</p>}{analysis.semanticRanking?.rankings.find((rank) => rank.evidenceId === item.id) && <p>{analysis.semanticRanking.rankings.find((rank) => rank.evidenceId === item.id)?.rationale}</p>}
                    {item.matchedPassages.map((passage, index) => <blockquote className="evidence-passage" key={index}>{passage}</blockquote>)}
                    <div className="draft-meta"><Badge variant="warning">Unassessed</Badge><span>{item.assessmentNote}</span></div>
                    <a href={item.url} target="_blank" rel="noreferrer" className="research-source-link">Open original source <ArrowUpRight size={12} /></a>
                  </div>
                </div>)}</div>
                <p className="evidence-analysis-disclaimer">{analysis.analysis.scoreMeaning} Metadata completeness measures how much provenance/content metadata is present; it is not a credibility or accuracy rating. {analysis.semanticRanking ? `Semantic relevance is model-assisted (${analysis.semanticRanking.modelProvider} / ${analysis.semanticRanking.modelId}) and is a heuristic, not a verified fact.` : "Semantic ranking has not been generated."} {analysis.analysis.sourceTextLimit} {analysis.analysis.assessmentMeaning}</p>
                {analysis.modelSynthesis && <div className="model-synthesis-panel">
                  <div className="draft-title-line"><strong>Model-assisted synthesis</strong><Badge variant="outline">{analysis.modelSynthesis.modelProvider} / {analysis.modelSynthesis.modelId}</Badge></div>
                  <p className="model-synthesis-copy">{analysis.modelSynthesis.synthesis}</p>
                  <div className="section-kicker">FINDINGS AND SOURCE ASSESSMENTS</div>
                  {analysis.modelSynthesis.findings.map((finding, index) => <div className="model-finding" key={index}>
                    <div className="draft-title-line"><strong>{finding.claim}</strong><Badge variant={finding.assessment === "supporting" ? "success" : finding.assessment === "contradicting" ? "warning" : "outline"}>{finding.assessment}</Badge></div>
                    {finding.citations.map((citation, citationIndex) => {
                      const source = analysis.evidence.find((item) => item.id === citation.evidenceId);
                      return <blockquote className="evidence-passage" key={citationIndex}>
                        <span>{citation.quote}</span>
                        <small>{source?.sourceLabel ?? "Source"} · {citation.stance} · quotation verified against stored excerpt</small>
                        {source && <a href={source.url} target="_blank" rel="noreferrer" className="research-source-link">Open cited source <ArrowUpRight size={12} /></a>}
                      </blockquote>;
                    })}
                    {finding.citations.length === 0 && <p className="evidence-analysis-disclaimer">No verifiable source quotation was returned; this finding is treated as insufficient.</p>}
                  </div>)}
                  {analysis.modelSynthesis.limitations.length > 0 && <div className="model-synthesis-limitations"><strong>Evidence limitations</strong>{analysis.modelSynthesis.limitations.map((limitation, index) => <p key={index}>{limitation}</p>)}</div>}
                  <p className="evidence-analysis-disclaimer">Saved {new Date(analysis.modelSynthesis.createdAt).toLocaleString()}. Model classifications are interpretations, not independent verification. Exact quotations are checked against retained source text; website article text is extracted during ingestion and is not refetched during analysis.</p>
                </div>}
              </div>}
              {brief.evidence.length > 0 && <div className="selected-source-list">{brief.evidence.map((evidence) => <div className="selected-source-row" key={evidence.id}><span><strong>{evidence.title}</strong><small>{evidence.sourceLabel}</small></span><a href={evidence.url} target="_blank" rel="noreferrer" className="research-source-link">Source <ArrowUpRight size={12} /></a></div>)}</div>}
            </div>
          </article>;
          })}</div>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><div className="section-kicker">SOURCE LIBRARY</div><CardTitle>Collected entries</CardTitle><CardDescription>Select up to 30 entries to attach to a new brief. Original URLs, canonical URLs and extraction provenance are retained.</CardDescription></CardHeader>
      <CardContent>
        {loading ? <div className="empty-inline"><span>Loading research entries…</span></div> : items.length === 0 ? <div className="empty-inline"><strong>No entries collected yet</strong><span>Fetch one of your configured RSS feeds to populate this library.</span></div> :
          <div className="draft-list">{items.map((item) => <article className="draft-row" key={item.id}>
            <div className="source-icon"><Rss size={16} /></div>
            <div className="draft-copy"><div className="draft-title-line"><strong>{item.title}</strong><Badge variant="outline">{item.sourceLabel}</Badge></div>
              {item.summary && <p>{item.summary.slice(0, 1200)}{item.summary.length > 1200 ? "…" : ""}</p>}
              <div className="draft-meta"><span>{item.author || "Unknown author"}</span><span className="meta-dot" /><span>{item.canonicalUrl ? "Canonical URL retained" : "Original URL retained"}</span><span className="meta-dot" /><span>{item.publishedAt ? new Date(item.publishedAt).toLocaleString() : "Publication date unavailable"}</span></div>
              <div className="draft-actions"><a href={item.url} target="_blank" rel="noreferrer" className="research-source-link">Open original source <ArrowUpRight size={13} /></a><Button size="sm" variant={selectedEvidence.includes(item.id) ? "secondary" : "outline"} onClick={() => toggleEvidence(item.id)}>{selectedEvidence.includes(item.id) ? <><Check size={13} /> Selected</> : <><Plus size={13} /> Add to brief</>}</Button></div>
            </div>
          </article>)}</div>}
        {selectedEvidence.length > 0 && <div className="inline-next-step"><span>{selectedEvidence.length} evidence item(s) selected</span><Button onClick={() => { setError(""); setCreateOpen(true); }}>Create brief <ArrowRight size={14} /></Button></div>}
      </CardContent>
    </Card>
    <Dialog open={createOpen} onOpenChange={setCreateOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>New research brief</DialogTitle><DialogDescription>Record the question, your current synthesis, and the source entries that support it.</DialogDescription></DialogHeader>
        <form className="auth-form" onSubmit={createBrief}>
          <div className="auth-field"><Label htmlFor="brief-title">Brief title</Label><Input id="brief-title" value={briefTitle} onChange={(event) => setBriefTitle(event.target.value)} maxLength={160} minLength={2} required /></div>
          <div className="auth-field"><Label htmlFor="brief-question">Research question</Label><Textarea id="brief-question" value={researchQuestion} onChange={(event) => setResearchQuestion(event.target.value)} maxLength={2000} minLength={5} required /></div>
          <div className="auth-field"><Label htmlFor="brief-summary">Working summary (optional)</Label><Textarea id="brief-summary" value={briefSummary} onChange={(event) => setBriefSummary(event.target.value)} maxLength={12000} placeholder="Write your current interpretation. Keep claims tied to the linked sources." /></div>
          <div className="auth-field"><Label>Linked evidence</Label><p>{selectedEvidence.length} of 30 selected. Add entries from the source library before opening this form.</p></div>
          <Button type="submit" disabled={savingBrief}>{savingBrief ? "Saving…" : "Save research brief"}</Button>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={editingBrief !== null} onOpenChange={(open) => { if (!open) setEditingBrief(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit research brief</DialogTitle><DialogDescription>Move a brief to ready only after adding a non-empty summary. Evidence links remain unchanged.</DialogDescription></DialogHeader>
        {editingBrief && <form className="auth-form" onSubmit={updateBrief}>
          <div className="auth-field"><Label htmlFor="edit-brief-summary">Summary</Label><Textarea id="edit-brief-summary" value={editingBrief.summary} onChange={(event) => setEditingBrief({ ...editingBrief, summary: event.target.value })} maxLength={12000} required={editingBrief.status === "ready"} /></div>
          <div className="auth-field"><Label htmlFor="edit-brief-status">Status</Label><Select value={editingBrief.status} onValueChange={(value) => setEditingBrief({ ...editingBrief, status: value as ResearchBrief["status"] })}><SelectTrigger id="edit-brief-status"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draft">Draft</SelectItem><SelectItem value="ready">Ready</SelectItem><SelectItem value="archived">Archived</SelectItem></SelectContent></Select></div>
          <Button type="submit" disabled={savingBrief}>{savingBrief ? "Saving…" : "Save changes"}</Button>
        </form>}
      </DialogContent>
    </Dialog>
    <Card className="source-note"><CardContent><ShieldCheck size={17} /><span><strong>Evidence is not interpretation.</strong><small>OX stores feed excerpts and original URLs as source material. Briefs preserve the distinction between observed evidence and your written synthesis.</small></span></CardContent></Card>
  </div>;
}
function SourcesPage({ sourceName, setSourceName, sourceType, setSourceType, sourceList, onAdd, onAddCatalog, onRemove }: { sourceName: string; setSourceName: (value: string) => void; sourceType: "rss" | "website"; setSourceType: (value: "rss" | "website") => void; sourceList: string[]; onAdd: () => void; onAddCatalog: (label: string, sourceType: string) => void; onRemove: (label: string) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="INTELLIGENCE / SOURCES" title={<>Choose what <span className="title-accent">OX listens to.</span></>} description="A deliberate source mix produces stronger research and more relevant content." action={<Badge variant="outline">{sourceList.length} selected</Badge>} />
    <div className="sources-layout"><Card><CardHeader><div className="section-kicker">SOURCE CATALOGUE</div><CardTitle>Available source types</CardTitle><CardDescription>Source selections are saved to your workspace. Add an HTTPS RSS/Atom feed URL or an individual article URL for on-demand extraction.</CardDescription></CardHeader><CardContent className="source-catalogue">{sources.map((source) => { const Icon = source.icon; return <div className="source-catalogue-row" key={source.name}><div className="source-icon"><Icon size={17} /></div><span><strong>{source.name}</strong><small>{source.detail}</small></span><Badge variant="secondary">{source.type}</Badge><Button variant="ghost" size="icon" aria-label={"Add " + source.name} onClick={() => onAddCatalog(source.name, source.name === "Reddit" ? "reddit" : source.name === "RSS publications" ? "rss" : source.name === "Web discovery" ? "website" : "daily_dev")}><Plus size={16} /></Button></div>; })}</CardContent></Card>
      <Card><CardHeader><div className="section-kicker">YOUR SOURCE MIX</div><CardTitle>Selected sources</CardTitle><CardDescription>Saved to this workspace.</CardDescription></CardHeader><CardContent><form className="add-source-form" onSubmit={(event) => { event.preventDefault(); onAdd(); }}><Select value={sourceType} onValueChange={(value) => setSourceType(value as "rss" | "website")}><SelectTrigger aria-label="Source type"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="website">Website article</SelectItem><SelectItem value="rss">RSS / Atom feed</SelectItem></SelectContent></Select><Input value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder={sourceType === "rss" ? "https://example.com/feed.xml" : "https://example.com/article"} /><Button type="submit" size="icon" aria-label="Add source" disabled={!/^https:\/\//i.test(sourceName.trim())}><Plus size={16} /></Button></form><div className="selected-source-list">{sourceList.map((source) => <div className="selected-source-row" key={source}><span><span className="source-status-dot" />{source}</span><Button variant="ghost" size="icon" aria-label={"Remove " + source} onClick={() => onRemove(source)}><X size={15} /></Button></div>)}</div>{sourceList.length === 0 && <div className="empty-source">No sources selected yet.</div>}</CardContent></Card></div>
    <Card className="source-note"><CardContent><ShieldCheck size={17} /><span><strong>Source provenance is a first-class requirement.</strong><small>OX is designed to retain source references and distinguish observed evidence from generated interpretation.</small></span></CardContent></Card>
  </div>;
}

function NewDraftDialog({ onCreate }: { onCreate: (input: { platform: string; body: string }) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState("linkedin");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const policy = getPlatformPolicy(platform);
  const preflight = validateDraftContent(platform, body);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preflight.ok) { setError(preflight.error ?? "Review the platform content limits."); return; }
    setPending(true);
    setError("");
    try {
      const created = await onCreate({ platform, body });
      if (!created) { setError("The draft could not be saved. Check your connection and workspace setup."); return; }
      setBody("");
      setOpen(false);
    } catch {
      setError("Unable to save the draft. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}><Plus size={15} /> New draft</Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a draft</DialogTitle>
          <DialogDescription>Save a platform-specific draft to your workspace. Approval remains a separate action.</DialogDescription>
        </DialogHeader>
        <form className="auth-form" onSubmit={submit}>
          <div className="auth-field">
            <Label htmlFor="draft-platform">Publishing platform</Label>
            <Select value={platform} onValueChange={(value) => { setPlatform(value); setError(""); }}>
              <SelectTrigger id="draft-platform"><SelectValue placeholder="Choose a platform" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="linkedin">LinkedIn</SelectItem>
                <SelectItem value="x">X</SelectItem>
                <SelectItem value="facebook_page">Facebook Page · Draft only</SelectItem>
                <SelectItem value="daily_dev">daily.dev · Draft only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="auth-field">
            <div className="draft-title-line"><Label htmlFor="new-draft-body">Draft content</Label><Badge variant={policy?.publishSupported ? "success" : "outline"}>{policy?.publishSupported ? "Publisher available" : "Draft only"}</Badge></div>
            <Textarea id="new-draft-body" value={body} onChange={(event) => { setBody(event.target.value); setError(""); }} placeholder="Write your draft…" maxLength={20000} required />
            <div className="draft-meta"><span>{preflight.count.toLocaleString()} / {policy?.maxCharacters.toLocaleString() ?? "—"} characters</span><span className="meta-dot" /><span>{preflight.remaining.toLocaleString()} remaining</span></div>
            <small>{policy?.authoringNote ?? "Choose a supported platform."}</small>
          </div>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <Button type="submit" disabled={pending || !preflight.ok}>{pending ? "Saving…" : "Save draft"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDraftDialog({ draft, onSave }: { draft: Draft; onSave: (draft: Draft, body: string, changeSummary?: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(draft.body);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<Array<{ id: number; revision: number; body: string; changeSummary: string; createdAt: string }>>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [regenerationInstructions, setRegenerationInstructions] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  const [generationSummary, setGenerationSummary] = useState("");
  const platformId = draft.platform === "LinkedIn" ? "linkedin" : draft.platform === "Facebook" ? "facebook_page" : draft.platform === "daily.dev" ? "daily_dev" : "x";
  const policy = getPlatformPolicy(platformId);
  const preflight = validateDraftContent(platformId, body);

  function openEditor() {
    setBody(draft.body);
    setError("");
    setHistory([]);
    setHistoryError("");
    setRegenerationInstructions("");
    setGenerationSummary("");
    setOpen(true);
  }

  async function loadHistory() {
    setLoadingHistory(true);
    setHistoryError("");
    try {
      const response = await fetch("/api/drafts/" + draft.id + "/revisions", { cache: "no-store" });
      const payload = await response.json() as { revisions?: typeof history; error?: string };
      if (!response.ok || !payload.revisions) throw new Error(payload.error || "Revision history could not be loaded.");
      setHistory(payload.revisions);
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : "Revision history could not be loaded.");
    } finally {
      setLoadingHistory(false);
    }
  }

  async function regenerate() {
    const instructions = regenerationInstructions.trim();
    if (!instructions || regenerating) return;
    setRegenerating(true);
    setError("");
    try {
      const response = await fetch("/api/drafts/" + draft.id + "/regenerate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instructions }),
      });
      const payload = await response.json() as { candidate?: string; changeSummary?: string; provenance?: { gateway: string; provider: string; model: string }; error?: string };
      if (!response.ok || !payload.candidate || !payload.provenance || !payload.changeSummary) throw new Error(payload.error || "The draft could not be regenerated.");
      setBody(payload.candidate);
      setGenerationSummary(payload.changeSummary);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to regenerate this draft.");
    } finally { setRegenerating(false); }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preflight.ok) { setError(preflight.error ?? "Review the platform content limits."); return; }
    setPending(true);
    setError("");
    try {
      const saved = await onSave(draft, body, generationSummary || "Edited in content studio");
      if (!saved) { setError("This draft could not be saved. It may have changed in another session; reload and try again."); return; }
      setOpen(false);
    } catch {
      setError("Unable to save the draft. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" variant="ghost" onClick={openEditor}>Edit</Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {draft.platform} draft</DialogTitle>
          <DialogDescription>Saving creates a new immutable revision and returns the draft to the approval queue. Current revision: {draft.revision}.</DialogDescription>
        </DialogHeader>
        <form className="auth-form" onSubmit={submit}>
          <div className="auth-field">
            <Label htmlFor={"regenerate-instructions-" + draft.id}>AI regeneration instructions</Label>
            <Textarea id={"regenerate-instructions-" + draft.id} value={regenerationInstructions} onChange={(event) => setRegenerationInstructions(event.target.value)} placeholder="E.g. make the opening more specific and reduce promotional language." maxLength={2000} />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => void regenerate()} disabled={regenerating || !regenerationInstructions.trim()}>
                <WandSparkles size={14} /> {regenerating ? "Regenerating…" : "Generate candidate"}
              </Button>
              <small>Uses the workspace model. A candidate is not saved until you choose Save new revision.</small>
            </div>
            {generationSummary && <small role="status">Revision provenance: {generationSummary.replace("AI-assisted regeneration · ", "")}</small>}
          </div>
          <div className="auth-field">
            <div className="draft-title-line"><Label htmlFor={"edit-draft-" + draft.id}>Content</Label><Badge variant={policy?.publishSupported ? "success" : "outline"}>{policy?.publishSupported ? "Publisher available" : "Draft only"}</Badge></div>
            <Textarea id={"edit-draft-" + draft.id} value={body} onChange={(event) => { setBody(event.target.value); setError(""); }} maxLength={20000} required />
            <div className="draft-meta"><span>{preflight.count.toLocaleString()} / {policy?.maxCharacters.toLocaleString() ?? "—"} characters</span><span className="meta-dot" /><span>{preflight.remaining.toLocaleString()} remaining</span></div>
            <small>{policy?.authoringNote}</small>
          </div>
          <div className="auth-field">
            <Button type="button" size="sm" variant="outline" onClick={() => void loadHistory()} disabled={loadingHistory}><History size={14} /> {loadingHistory ? "Loading history…" : "View revision history"}</Button>
            {historyError && <div className="auth-error" role="alert">{historyError}</div>}
            {history.length > 0 && <div className="selected-source-list">{history.map((revision) => (
              <div className="selected-source-row" key={revision.id}>
                <span><strong>Revision {revision.revision}</strong><small>{revision.changeSummary || "No change summary"} · {new Date(revision.createdAt).toLocaleString()}</small></span>
                <Button type="button" size="sm" variant="ghost" onClick={() => { setBody(revision.body); setError(""); }}>Use</Button>
              </div>
            ))}</div>}
            {history.length > 0 && <small>Using an older revision here only copies its content into the editor. Saving creates a new revision; the historical record remains unchanged.</small>}
          </div>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <Button type="submit" disabled={pending || !preflight.ok || body === draft.body}>{pending ? "Saving…" : "Save new revision"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContentPage({ drafts, allDrafts, query, setQuery, filter, setFilter, onApprove, onReject, onCreateDraft, onEditDraft }: { drafts: Draft[]; allDrafts: Draft[]; query: string; setQuery: (value: string) => void; filter: string; setFilter: (value: string) => void; onApprove: (id: number) => void; onReject: (id: number) => void; onCreateDraft: (input: { platform: string; body: string }) => Promise<boolean>; onEditDraft: (draft: Draft, body: string, changeSummary?: string) => Promise<boolean> }) {
  const reviewCount = allDrafts.filter((draft) => draft.status === "Needs review").length;
  const approvedCount = allDrafts.filter((draft) => draft.status === "Approved").length;
  const scheduledCount = allDrafts.filter((draft) => draft.status === "Scheduled").length;
  return <div className="page-stack content-workspace">
    <PageIntro eyebrow="WORKFLOWS / CONTENT OPERATIONS" title={<>A considered pipeline<br /><span className="title-accent">for work worth sharing.</span></>} description="A structured workspace for drafts, revisions and review—not a feed or a social composer." action={<NewDraftDialog onCreate={onCreateDraft} />} />
    <div className="content-overview-metrics">
      <div><span>ALL WORK</span><strong>{allDrafts.length.toString().padStart(2, "0")}</strong><small>Saved drafts</small></div>
      <div><span>NEEDS REVIEW</span><strong>{reviewCount.toString().padStart(2, "0")}</strong><small>Awaiting a decision</small></div>
      <div><span>APPROVED</span><strong>{approvedCount.toString().padStart(2, "0")}</strong><small>Current revision approved</small></div>
      <div><span>SCHEDULED</span><strong>{scheduledCount.toString().padStart(2, "0")}</strong><small>In the delivery calendar</small></div>
    </div>
    <Card className="content-management-card">
      <CardHeader className="content-management-heading">
        <div><div className="section-kicker">WORK QUEUE</div><CardTitle>Content and revisions</CardTitle><CardDescription>Every item remains a draft until its current revision is approved.</CardDescription></div>
        <Badge variant="outline">{drafts.length} items</Badge>
      </CardHeader>
      <CardContent className="content-management-body">
        <div className="content-toolbar content-toolbar-refined">
          <div className="content-search"><Search size={15} /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a draft or phrase…" /></div>
          <Select value={filter} onValueChange={setFilter}><SelectTrigger className="content-filter"><ListFilter size={14} /><SelectValue placeholder="All work" /></SelectTrigger><SelectContent><SelectItem value="all">All work</SelectItem><SelectItem value="review">Needs review</SelectItem><SelectItem value="approved">Approved</SelectItem></SelectContent></Select>
        </div>
        {drafts.length === 0 ? <div className="content-empty-state"><div className="content-empty-mark"><Layers3 size={22} /></div><strong>No matching work yet</strong><p>Start with a brief, save a working draft and keep its revisions and approvals together.</p><NewDraftDialog onCreate={onCreateDraft} /></div> : <div className="content-record-list">
          <div className="content-record-head"><span>WORK ITEM</span><span>CHANNEL</span><span>STATUS</span><span>UPDATED</span><span /></div>
          {drafts.map((draft) => <article className="content-record" key={draft.id}>
            <div className="content-record-main"><div className={"platform-mark platform-" + draft.platform.toLowerCase()}>{getPlatformLabel(draft.platform)}</div><div className="content-record-copy"><strong>{draft.title}</strong><p>{draft.body}</p><small>Revision {draft.revision} <span>·</span> {draft.kind}</small></div></div>
            <div className="content-record-channel">{draft.platform}</div>
            <div className="content-record-status"><Badge variant={draft.status === "Approved" ? "success" : draft.status === "Scheduled" ? "outline" : draft.status === "Rejected" ? "destructive" : "warning"}>{draft.status}</Badge></div>
            <time className="content-record-date">{draft.updated}</time>
            <div className="content-record-actions"><EditDraftDialog draft={draft} onSave={onEditDraft} />{draft.status === "Needs review" && <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={"More actions for " + draft.title}><MoreHorizontal size={16} /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => onApprove(draft.id)}><Check size={14} /> Approve revision</DropdownMenuItem><DropdownMenuItem onSelect={() => onReject(draft.id)}><X size={14} /> Request changes</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</div>
          </article>)}
        </div>}
        <div className="content-management-foot"><ShieldCheck size={14} /><span>Approval is revision-specific. Editing an approved item creates a new revision and returns it to review.</span></div>
      </CardContent>
    </Card>
  </div>;
}

function ApprovalsPage({ drafts, onApprove, onReject, onNavigate }: { drafts: Draft[]; onApprove: (id: number) => void; onReject: (id: number) => void; onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / APPROVALS" title={<>Your voice. <span className="title-accent">Your final say.</span></>} description="Review every draft before it can move toward publishing." action={<Badge variant={drafts.length ? "warning" : "success"}>{drafts.length} awaiting review</Badge>} />
    <Card><CardHeader className="section-card-header"><div><CardTitle>Needs your attention</CardTitle><CardDescription>Approval is tied to a specific draft revision.</CardDescription></div><Badge variant="outline"><ShieldCheck size={12} /> Approval gate enabled</Badge></CardHeader><CardContent><DraftList drafts={drafts} onApprove={onApprove} onReject={onReject} empty="You are all caught up. There are no drafts waiting for review." /></CardContent></Card>
    <Card className="approval-policy"><CardContent><ShieldCheck size={18} /><span><strong>Human approval is mandatory.</strong><small>Approval does not publish content in this preview. Live publishing will require a separate, explicit action and provider authorization.</small></span></CardContent></Card>
    <div className="inline-next-step"><span>Want to prepare more content?</span><Button variant="outline" onClick={() => onNavigate("agent")}>Start with OX <ArrowRight size={14} /></Button></div>
  </div>;
}

function SchedulePage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  const [entries, setEntries] = useState<Array<{
    id: number; platform: string; body: string; revision: number;
    approvedRevision: number | null; scheduledAt: string | null;
    targetAccountId: number | null; accountHandle: string | null; accountDisplayName: string | null;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [timezone, setTimezone] = useState("UTC");

  useEffect(() => {
    let active = true;
    void fetch("/api/calendar", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { entries?: typeof entries; timezone?: string; error?: string };
        if (!response.ok) throw new Error(payload.error || "Unable to load the publishing calendar.");
        if (active) {
          setEntries(payload.entries ?? []);
          setTimezone(payload.timezone ?? "UTC");
        }
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load calendar."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function unschedule(id: number) {
    const response = await fetch("/api/drafts/" + id + "/schedule", { method: "DELETE" });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: string };
      setError(payload.error || "Unable to remove this scheduled item.");
      return;
    }
    setEntries((current) => current.filter((entry) => entry.id !== id));
  }

  return <div className="page-stack">
    <PageIntro eyebrow="WORKFLOWS / CALENDAR" title={<>A calmer way to <span className="title-accent">stay consistent.</span></>} description="Approved content is scheduled in the workspace timezone. The current Vercel Hobby fallback invokes the delivery worker daily, not at minute-level precision. Use a higher-frequency scheduler before relying on exact-time publishing." action={<Button variant="outline" onClick={() => onNavigate("content")}><Plus size={15} /> Review content</Button>} />
    <Card className="calendar-placeholder"><CardHeader className="section-card-header"><div><CardTitle>Scheduled content</CardTitle><CardDescription>Workspace timezone: {timezone}</CardDescription></div><Badge variant="outline">{entries.length} scheduled</Badge></CardHeader><CardContent>
      {loading ? <div className="empty-state-copy">Loading scheduled content…</div> : error ? <div className="empty-state-copy">{error}</div> : entries.length === 0 ? <div className="calendar-placeholder-copy"><Badge variant="outline">NO SCHEDULED POSTS</Badge><div className="research-start-title">Your calendar is clear.</div><p>Only content with an approved, current revision and a connected account with publishing permission can enter this calendar.</p><Button variant="secondary" onClick={() => onNavigate("content")}>Explore content drafts <ArrowRight size={14} /></Button></div> : <div className="scheduled-list">{entries.map((entry) => <div className="scheduled-entry" key={entry.id}><div className="scheduled-entry-date"><strong>{entry.scheduledAt ? new Date(entry.scheduledAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—"}</strong><span>{entry.scheduledAt ? new Date(entry.scheduledAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: timezone }) : ""}</span></div><div className="scheduled-entry-copy"><strong>{entry.platform.toUpperCase()} · Revision {entry.revision}</strong><p>{entry.body}</p><small>{entry.accountDisplayName || entry.accountHandle || "Connected account"} · {entry.approvedRevision === entry.revision ? "Approval current" : "Approval stale"}</small></div><Button size="sm" variant="outline" onClick={() => void unschedule(entry.id)}>Unschedule</Button></div>)}</div>}
    </CardContent></Card>
  </div>;
}

function AnalyticsPage() {
  return <div className="page-stack"><PageIntro eyebrow="INSIGHTS / ANALYTICS" title={<>Measure what <span className="title-accent">actually matters.</span></>} description="Understand which ideas earn attention, trust and meaningful action." action={<Badge variant="outline">No accounts connected</Badge>} />
    <div className="metric-grid"><MetricCard label="Total reach" value="—" note="Waiting for provider data" icon={Users} /><MetricCard label="Engagement rate" value="—" note="Waiting for provider data" icon={Activity} /><MetricCard label="Best performing post" value="—" note="No published content" icon={TrendingUp} /><MetricCard label="Audience growth" value="—" note="No account data" icon={ArrowUpRight} /></div>
    <Card className="analytics-empty"><CardContent><div className="analytics-empty-visual"><div className="analytics-ring ring-a" /><div className="analytics-ring ring-b" /><div className="analytics-ring ring-c" /><BarChart3 size={25} /></div><div className="research-start-title">No vanity metrics. No invented numbers.</div><p>Connect social accounts with analytics permissions to see real performance data. OX will keep provider metrics separate from its own estimates and recommendations.</p></CardContent></Card>
  </div>;
}

type BrandProfile = {
  id: number;
  name: string;
  description: string;
  niche: string;
  audience: string;
  voice: string[];
  contentPillars: string[];
  prohibitedTopics: string[];
  styleGuide: string;
  version: number;
  updatedAt: string;
};

function BrandProfileEditor() {
  const [profile, setProfile] = useState<BrandProfile | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [niche, setNiche] = useState("");
  const [audience, setAudience] = useState("");
  const [voice, setVoice] = useState("");
  const [pillars, setPillars] = useState("");
  const [exclusions, setExclusions] = useState("");
  const [styleGuide, setStyleGuide] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/brand-profile")
      .then(async (response) => {
        if (!response.ok) return null;
        return await response.json() as { profile: BrandProfile | null };
      })
      .then((payload) => {
        if (!active || !payload?.profile) return;
        const current = payload.profile;
        setProfile(current);
        setName(current.name);
        setDescription(current.description);
        setNiche(current.niche);
        setAudience(current.audience);
        setVoice(current.voice.join(", "));
        setPillars(current.contentPillars.join(", "));
        setExclusions(current.prohibitedTopics.join(", "));
        setStyleGuide(current.styleGuide);
      })
      .catch(() => {
        if (active) setError("Unable to load the saved brand profile.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  function openEditor() {
    setError("");
    setOpen(true);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/brand-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name, description, niche, audience, styleGuide,
          voice: voice.split(",").map((item) => item.trim()).filter(Boolean),
          contentPillars: pillars.split(",").map((item) => item.trim()).filter(Boolean),
          prohibitedTopics: exclusions.split(",").map((item) => item.trim()).filter(Boolean),
          expectedVersion: profile?.version ?? 0,
        }),
      });
      const payload = await response.json() as { profile?: BrandProfile; error?: string };
      if (!response.ok || !payload.profile) {
        setError(payload.error ?? "The brand profile could not be saved.");
        return;
      }
      setProfile(payload.profile);
      setOpen(false);
    } catch {
      setError("Unable to save the brand profile. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="settings-card brand-profile-card">
      <CardContent>
        <div className="settings-card-icon"><Target size={18} /></div>
        <div className="settings-card-heading">
          <strong>Brand profile</strong>
          <Badge variant="outline">{loading ? "Loading" : profile ? "Configured" : "Not configured"}</Badge>
        </div>
        <p>{profile ? profile.niche || "Your editorial context is saved." : "Define your niche, audience, voice, content pillars and topics to avoid. This becomes the context for future OX research and generation."}</p>
        <Button variant="outline" size="sm" onClick={openEditor} disabled={loading}>
          {profile ? "Edit profile" : "Configure brand"} <ArrowUpRight size={14} />
        </Button>
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="brand-profile-dialog">
          <DialogHeader>
            <DialogTitle>Brand profile</DialogTitle>
            <DialogDescription>Define the editorial context OX should use when researching and preparing content.</DialogDescription>
          </DialogHeader>
          <ScrollArea className="brand-profile-scroll">
          <form className="auth-form" onSubmit={save}>
            <div className="auth-field">
              <Label htmlFor="brand-name">Brand name</Label>
              <Input id="brand-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required minLength={2} />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-niche">Niche</Label>
              <Input id="brand-niche" value={niche} onChange={(event) => setNiche(event.target.value)} placeholder="e.g. developer tools, AI engineering" maxLength={120} />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-description">Positioning</Label>
              <Textarea id="brand-description" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What should this brand be known for?" maxLength={2000} />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-audience">Target audience</Label>
              <Textarea id="brand-audience" value={audience} onChange={(event) => setAudience(event.target.value)} placeholder="Who are you speaking to, and what do they care about?" maxLength={1200} />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-voice">Voice attributes</Label>
              <Input id="brand-voice" value={voice} onChange={(event) => setVoice(event.target.value)} placeholder="precise, thoughtful, practical" />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-pillars">Content pillars</Label>
              <Input id="brand-pillars" value={pillars} onChange={(event) => setPillars(event.target.value)} placeholder="engineering, product thinking, research" />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-exclusions">Topics to avoid</Label>
              <Input id="brand-exclusions" value={exclusions} onChange={(event) => setExclusions(event.target.value)} placeholder="misinformation, engagement bait" />
            </div>
            <div className="auth-field">
              <Label htmlFor="brand-style-guide">Editorial rules</Label>
              <Textarea id="brand-style-guide" value={styleGuide} onChange={(event) => setStyleGuide(event.target.value)} placeholder="Claims must be sourced. Avoid exaggerated language…" maxLength={5000} />
            </div>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save brand profile"}</Button>
          </form>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function DeliveryPage({ role }: { role: string }) {
  const canReconcile = role === "owner" || role === "admin";
  type DeliveryJob = {
    id: number; traceId: string; status: string; scheduledAt: string | null; availableAt: string | null;
    attemptCount: number; maxAttempts: number; errorCode: string | null;
    providerResult: Record<string, unknown> | null; createdAt: string;
    draftId: number; revision: number; draftStatus: string; body: string;
    platform: string; accountHandle: string; accountStatus: string;
  };
  const [jobs, setJobs] = useState<DeliveryJob[]>([]);
  const [publishingEnabled, setPublishingEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<DeliveryJob | null>(null);
  const [decision, setDecision] = useState<"published" | "not_published">("published");
  const [comment, setComment] = useState("");
  const [providerPostId, setProviderPostId] = useState("");
  const [canonicalUrl, setCanonicalUrl] = useState("");
  const [publishingTrace, setPublishingTrace] = useState<{ jobId: number; traceId: string; spans: Array<{ spanId: string; name: string; kind: string; status: string; durationMs: number | null; attributes: Record<string, unknown> }> } | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const response = await fetch("/api/publishing/jobs", { cache: "no-store" });
      const payload = await response.json() as { jobs?: DeliveryJob[]; publishingEnabled?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load publishing jobs.");
      setJobs(payload.jobs ?? []);
      setPublishingEnabled(payload.publishingEnabled === true);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load publishing jobs.");
    } finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function inspectPublishingTrace(jobId: number) {
    setTraceLoading(true); setError("");
    try {
      const response = await fetch(`/api/publishing/jobs/${jobId}/trace`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load publishing trace.");
      setPublishingTrace({ jobId, traceId: payload.job.traceId, spans: payload.spans ?? [] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load publishing trace.");
    } finally { setTraceLoading(false); }
  }

  function openReconciliation(job: DeliveryJob, nextDecision: "published" | "not_published") {
    setSelected(job);
    setDecision(nextDecision);
    setComment("");
    setProviderPostId("");
    setCanonicalUrl("");
  }
  async function submitReconciliation() {
    if (!selected || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/publishing/jobs/${selected.id}/reconcile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, comment, providerPostId, canonicalUrl }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to reconcile publishing job.");
      setSelected(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reconcile publishing job.");
    } finally { setSaving(false); }
  }

  const uncertain = jobs.filter((job) => job.status === "uncertain").length;
  return <div className="page-stack">
    <PageIntro eyebrow="PUBLISHING / DELIVERY" title={<>Know what <span className="title-accent">actually shipped.</span></>} description="Inspect queued jobs, confirmed posts, failures and provider outcomes that need a human decision." action={<Button variant="outline" onClick={() => void refresh()}><Activity size={15} /> Refresh</Button>} />
    {!publishingEnabled && <Card><CardContent><div className="connection-security"><ShieldCheck size={18} /><div><strong>Live publishing is disabled</strong><p>OX can prepare and queue approved posts, but the worker will not send them until the deployment safety gate is explicitly enabled after live provider verification. The Vercel Hobby worker runs once per day, with up to ±59 minutes of invocation variance; it is not suitable for time-sensitive publishing.</p></div></div></CardContent></Card>}
    <div className="delivery-summary">
      <Card><CardContent><span>Queued</span><strong>{jobs.filter((job) => job.status === "queued").length}</strong></CardContent></Card>
      <Card><CardContent><span>Published</span><strong>{jobs.filter((job) => job.status === "succeeded").length}</strong></CardContent></Card>
      <Card><CardContent><span>Needs reconciliation</span><strong>{uncertain}</strong></CardContent></Card>
      <Card><CardContent><span>Failed</span><strong>{jobs.filter((job) => job.status === "failed").length}</strong></CardContent></Card>
    </div>
    {error && <Card><CardContent><p className="connection-error">{error}</p></CardContent></Card>}
    <Card><CardHeader className="section-card-header"><div><CardTitle>Publishing job history</CardTitle><CardDescription>Most recent 100 jobs in this workspace.</CardDescription></div><Badge variant="outline">{jobs.length} jobs</Badge></CardHeader><CardContent>
      {loading ? <p className="connection-muted">Loading delivery history…</p> : jobs.length === 0 ? <div className="calendar-placeholder-copy"><div className="research-start-title">No publishing jobs yet.</div><p>Approve a content revision, connect an account with publishing permission and schedule it to create a delivery job.</p></div> : <div className="delivery-list">{jobs.map((job) => {
        const resultUrl = typeof job.providerResult?.canonicalUrl === "string" ? job.providerResult.canonicalUrl : null;
        return <div className="delivery-row" key={job.id}>
          <div className="delivery-row-main">
            <div className="delivery-row-top"><strong>{job.platform.toUpperCase()} · @{job.accountHandle.replace(/^@/, "")}</strong><Badge variant={job.status === "succeeded" ? "success" : job.status === "uncertain" ? "warning" : "outline"}>{job.status.replaceAll("_", " ")}</Badge></div>
            <p>{job.body}</p>
            <small>Draft #{job.draftId} · Revision {job.revision} · Attempt {job.attemptCount}/{job.maxAttempts}{job.errorCode ? ` · ${job.errorCode}` : ""}</small>
            {resultUrl && <a href={resultUrl} target="_blank" rel="noreferrer">Open published post <ArrowUpRight size={12} /></a>}
            <Button variant="ghost" size="sm" disabled={traceLoading} onClick={() => void inspectPublishingTrace(job.id)}>Inspect trace</Button>
            {job.status === "uncertain" && canReconcile && <div className="delivery-reconcile-actions"><Button size="sm" onClick={() => openReconciliation(job, "published")}>Confirm published</Button><Button size="sm" variant="outline" onClick={() => openReconciliation(job, "not_published")}>Confirm not published & retry</Button></div>}
          </div>
          <div className="delivery-row-date">{job.scheduledAt ? new Date(job.scheduledAt).toLocaleString() : new Date(job.createdAt).toLocaleString()}</div>
        </div>;
      })}</div>}
    </CardContent></Card>
    {publishingTrace && <Card className="agent-trace-detail">
      <CardHeader><CardTitle>Publishing trace · Job #{publishingTrace.jobId}</CardTitle><CardDescription>{publishingTrace.traceId}</CardDescription></CardHeader>
      <CardContent>{publishingTrace.spans.length ? publishingTrace.spans.map((span) => <div className="agent-trace-span" key={span.spanId}>
        <div><strong>{span.name}</strong><span>{span.kind} · {span.status}</span></div>
        <span>{span.durationMs === null ? "In progress" : span.durationMs.toLocaleString() + " ms"}</span>
        {Object.keys(span.attributes).length > 0 && <small>{Object.entries(span.attributes).map(([key, value]) => `${key}: ${String(value)}`).join(" · ")}</small>}
      </div>) : <p className="connection-muted">No trace spans recorded for this job yet.</p>}</CardContent>
    </Card>}
    <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !saving) setSelected(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{decision === "published" ? "Confirm the provider post" : "Confirm no post was created"}</DialogTitle>
          <DialogDescription>Job #{selected?.id}. This is an audited operator decision; check the provider account before continuing.</DialogDescription>
        </DialogHeader>
        {decision === "published" && <div className="delivery-dialog-fields">
          <div><Label htmlFor="delivery-provider-post-id">Provider post ID</Label><Input id="delivery-provider-post-id" value={providerPostId} onChange={(event) => setProviderPostId(event.target.value)} placeholder="Provider post identifier" /></div>
          <div><Label htmlFor="delivery-canonical-url">Canonical post URL</Label><Input id="delivery-canonical-url" value={canonicalUrl} onChange={(event) => setCanonicalUrl(event.target.value)} placeholder="https://…" /></div>
        </div>}
        <div className="delivery-dialog-fields"><div><Label htmlFor="delivery-reconciliation-note">Reconciliation note</Label><Textarea id="delivery-reconciliation-note" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="What did you verify in the provider account?" rows={3} /></div></div>
        <div className="delivery-dialog-actions"><Button variant="outline" disabled={saving} onClick={() => setSelected(null)}>Cancel</Button><Button disabled={saving || comment.trim().length < 10 || (decision === "published" && (!providerPostId.trim() || !canonicalUrl.trim()))} onClick={() => void submitReconciliation()}>{saving ? "Saving…" : "Record decision"}</Button></div>
      </DialogContent>
    </Dialog>
  </div>;
}

function ConnectionsPage({ role }: { role: string }) {
  const canManage = role === "owner" || role === "admin";
  type Account = { id: number; platform: string; handle: string; displayName: string; status: string; capabilities: { read?: boolean; publish?: boolean }; connectedAt: string | null };
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [providers, setProviders] = useState<Array<{ id: "x" | "linkedin"; configured: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    try {
      const response = await fetch("/api/integrations/accounts", { cache: "no-store" });
      const payload = await response.json() as { accounts?: Account[]; providers?: typeof providers; error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to load social accounts.");
      setAccounts(payload.accounts ?? []);
      setProviders(payload.providers ?? []);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load social accounts."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function connect(provider: "x" | "linkedin") {
    setBusy(provider); setError("");
    try {
      const response = await fetch(`/api/integrations/${provider}/connect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const payload = await response.json() as { authorizationUrl?: string; error?: string };
      if (!response.ok || !payload.authorizationUrl) throw new Error(payload.error || "Unable to start provider authorization.");
      window.location.assign(payload.authorizationUrl);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to connect provider."); setBusy(null); }
  }
  async function disconnect(id: number) {
    setBusy(String(id)); setError("");
    try {
      const response = await fetch(`/api/integrations/accounts/${id}`, { method: "DELETE" });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to disconnect account.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to disconnect account."); }
    finally { setBusy(null); }
  }
  return <div className="page-stack">
    <PageIntro eyebrow="PUBLISHING / SOCIAL ACCOUNTS" title={<>Bring your channels <span className="title-accent">into OX.</span></>} description="Connect accounts through OAuth. Access tokens are encrypted server-side and never exposed to the browser." action={<Button variant="outline" onClick={() => void refresh()}><Activity size={15} /> Refresh status</Button>} />
    {error && <Card><CardContent><p className="connection-error">{error}</p></CardContent></Card>}
    <div className="connections-grid">
      {(["x", "linkedin"] as const).map((provider) => {
        const configured = providers.find((item) => item.id === provider)?.configured ?? false;
        const list = accounts.filter((account) => account.platform === provider);
        const label = provider === "x" ? "X" : "LinkedIn";
        return <Card className="connection-card" key={provider}>
          <CardHeader><div className="connection-card-heading"><div><CardTitle>{label}</CardTitle><CardDescription>{provider === "x" ? "Profile and post access through X API v2." : "Member profile and organic text posts through LinkedIn."}</CardDescription></div><Badge variant={configured ? "success" : "outline"}>{configured ? "Configured" : "Setup required"}</Badge></div></CardHeader>
          <CardContent>
            {loading ? <p className="connection-muted">Loading account status…</p> : list.length ? <div className="connection-account-list">{list.map((account) => <div className="connection-account" key={account.id}><div><strong>{account.displayName || account.handle}</strong><span>@{account.handle.replace(/^@/, "")} · {account.status}</span><small>{account.capabilities.publish ? "Publishing permission granted" : "Read-only or missing publishing permission"}</small></div>{canManage && <Button size="sm" variant="outline" disabled={busy === String(account.id)} onClick={() => void disconnect(account.id)}>{busy === String(account.id) ? "Disconnecting…" : "Disconnect"}</Button>}</div>)}</div> : <p className="connection-muted">No {label} accounts connected.</p>}
            <div className="connection-card-footer"><Button disabled={!configured || !canManage || busy === provider} onClick={() => void connect(provider)}>{busy === provider ? "Connecting…" : `Connect ${label}`} <ArrowUpRight size={14} /></Button><span>{list.length} connected</span></div>
          </CardContent>
        </Card>;
      })}
    </div>
    <Card><CardContent><div className="connection-security"><ShieldCheck size={18} /><div><strong>Credential and publishing controls</strong><p>OAuth state is single-use and PKCE-protected. Tokens are encrypted with AES-256-GCM and bound to workspace, provider and account. Disconnecting disables local access and cancels queued jobs; revoke OX from the provider's connected-app settings to revoke provider-side consent.</p></div></div></CardContent></Card>
  </div>;
}

function NotificationPreferencesPanel() {
  const [preferences, setPreferences] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<NotificationCategory | null>(null);
  const [error, setError] = useState("");

  const categories: Array<{ id: NotificationCategory; label: string; description: string }> = [
    { id: "content", label: "Content and approvals", description: "Draft creation, edits, review decisions and revision requests." },
    { id: "publishing", label: "Publishing and delivery", description: "Scheduled posts, delivery outcomes and reconciliation." },
    { id: "agent", label: "OX agent runs", description: "Agent completion, failure and cancellation updates." },
    { id: "research", label: "Research activity", description: "Source ingestion and saved research brief updates." },
    { id: "system", label: "Workspace updates", description: "Other operational and administrative events." },
    { id: "monitoring", label: "Monitor incidents", description: "New monitor incidents and automatic recovery notices." },
  ];

  useEffect(() => {
    let active = true;
    void fetch("/api/notifications/preferences", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { preferences?: NotificationPreferences; error?: string };
        if (!response.ok) throw new Error(payload.error || "Unable to load notification preferences.");
        if (active && payload.preferences) setPreferences(payload.preferences);
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load notification preferences."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function toggle(category: NotificationCategory) {
    if (saving) return;
    const enabled = !preferences[category];
    setSaving(category);
    setError("");
    try {
      const response = await fetch("/api/notifications/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, enabled }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to save notification preference.");
      setPreferences((current) => ({ ...current, [category]: enabled }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save notification preference.");
    } finally {
      setSaving(null);
    }
  }

  return <Card>
    <CardHeader>
      <CardTitle>Notification preferences</CardTitle>
      <CardDescription>Choose which operational events appear in your personal inbox. Audit activity remains recorded even when inbox notifications are disabled.</CardDescription>
    </CardHeader>
    <CardContent>
      {error && <p className="connection-error" role="alert">{error}</p>}
      {loading ? <p className="connection-muted">Loading preferences…</p> : <div className="notification-preference-list">
        {categories.map((category) => <div className="notification-preference-row" key={category.id}>
          <div><strong>{category.label}</strong><p>{category.description}</p></div>
          <Button
            type="button"
            size="sm"
            variant={preferences[category.id] ? "default" : "outline"}
            aria-pressed={preferences[category.id]}
            disabled={saving !== null}
            onClick={() => void toggle(category.id)}
          >{saving === category.id ? "Saving…" : preferences[category.id] ? "Enabled" : "Muted"}</Button>
        </div>)}
      </div>}
    </CardContent>
  </Card>;
}

function AgentUsagePanel({ role }: { role: string }) {
  const [usage, setUsage] = useState<{
    limits: { dailyRuns: number; concurrentRuns: number };
    usage: { dailyRuns: number; activeRuns: number; inputTokens: string; outputTokens: string; totalTokens: string; measuredModelRounds: number; roundsWithoutProviderUsage: number };
    cost: { amount: number | null; currency: string | null; explanation: string };
    modelTelemetry: {
      periodDays: number; totalAttempts: number; succeededAttempts: number; failedAttempts: number; abandonedAttempts: number;
      averageLatencyMs: number | null;
      recentAttempts: Array<{
        id: number; gatewayId: string; providerId: string; modelId: string; modelRound: number;
        status: "running" | "succeeded" | "failed" | "abandoned"; startedAt: string; durationMs: number | null; errorCode: string | null;
      }>;
    };
    traces: { recentRuns: Array<{ id: number; traceId: string; status: string; createdAt: string; startedAt: string | null; finishedAt: string | null }> };
  } | null>(null);
  const [dailyLimit, setDailyLimit] = useState("50");
  const [concurrentLimit, setConcurrentLimit] = useState("3");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [selectedTrace, setSelectedTrace] = useState<{ runId: number; traceId: string; spans: Array<{
    spanId: string; parentSpanId: string | null; name: string; kind: string; status: string;
    startedAt: string; finishedAt: string | null; durationMs: number | null; attributes: Record<string, unknown>;
  }> } | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const canManage = role === "owner" || role === "admin";

  async function refresh() {
    const response = await fetch("/api/agent/usage", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to load agent usage.");
    setUsage(payload);
    setDailyLimit(String(payload.limits.dailyRuns));
    setConcurrentLimit(String(payload.limits.concurrentRuns));
  }
  useEffect(() => {
    let active = true;
    void fetch("/api/agent/usage", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Unable to load agent usage.");
        if (active) {
          setUsage(payload);
          setDailyLimit(String(payload.limits.dailyRuns));
          setConcurrentLimit(String(payload.limits.concurrentRuns));
        }
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load agent usage."); });
    return () => { active = false; };
  }, []);

  async function inspectTrace(runId: number) {
    setTraceLoading(true); setError("");
    try {
      const response = await fetch(`/api/agent/runs/${runId}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load execution trace.");
      setSelectedTrace({ runId, traceId: payload.run.traceId, spans: payload.trace ?? [] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load execution trace.");
    } finally { setTraceLoading(false); }
  }

  async function save() {
    setSaving(true); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/agent/usage", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailyRunLimit: Number(dailyLimit), concurrentRunLimit: Number(concurrentLimit) }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to save agent limits.");
      await refresh();
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save agent limits.");
    } finally { setSaving(false); }
  }

  return <Card>
    <CardHeader><CardTitle>Agent usage and limits</CardTitle>
      <CardDescription>Workspace run budgets and provider-reported token consumption. Token counts are usage measurements, not monetary billing estimates.</CardDescription>
    </CardHeader>
    <CardContent className="agent-usage-content">
      {error && <p className="connection-error" role="alert">{error}</p>}
      {usage ? <>
        <div className="agent-usage-metrics">
          <div><span>Runs today</span><strong>{usage.usage.dailyRuns} / {usage.limits.dailyRuns}</strong></div>
          <div><span>Active runs</span><strong>{usage.usage.activeRuns} / {usage.limits.concurrentRuns}</strong></div>
          <div><span>Input tokens this month</span><strong>{Number(usage.usage.inputTokens).toLocaleString()}</strong></div>
          <div><span>Output tokens this month</span><strong>{Number(usage.usage.outputTokens).toLocaleString()}</strong></div>
          <div><span>Total tokens this month</span><strong>{Number(usage.usage.totalTokens).toLocaleString()}</strong></div>
          <div><span>Usage reporting</span><strong>{usage.usage.measuredModelRounds} measured / {usage.usage.roundsWithoutProviderUsage} unavailable</strong></div>
        </div>
        <p className="agent-usage-note">{usage.cost.explanation}</p>
        <div className="agent-telemetry">
          <div className="agent-telemetry-heading">
            <div><strong>Model reliability · last {usage.modelTelemetry.periodDays} days</strong><span>Actual gateway requests only; checkpoint replays are excluded.</span></div>
          </div>
          <div className="agent-usage-metrics">
            <div><span>Provider requests</span><strong>{usage.modelTelemetry.totalAttempts.toLocaleString()}</strong></div>
            <div><span>Successful requests</span><strong>{usage.modelTelemetry.succeededAttempts.toLocaleString()}</strong></div>
            <div><span>Failed requests</span><strong>{usage.modelTelemetry.failedAttempts.toLocaleString()}</strong></div>
            <div><span>Interrupted requests</span><strong>{usage.modelTelemetry.abandonedAttempts.toLocaleString()}</strong></div>
            <div><span>Average latency</span><strong>{usage.modelTelemetry.averageLatencyMs === null ? "—" : usage.modelTelemetry.averageLatencyMs.toLocaleString() + " ms"}</strong></div>
          </div>
          <div className="agent-attempt-list">
            {usage.modelTelemetry.recentAttempts.length ? usage.modelTelemetry.recentAttempts.map((attempt) => <div className="agent-attempt-row" key={attempt.id}>
              <div><strong>{attempt.providerId} / {attempt.modelId}</strong><span>{attempt.gatewayId} · round {attempt.modelRound + 1} · {new Date(attempt.startedAt).toLocaleString()}</span></div>
              <div><strong className={attempt.status === "failed" || attempt.status === "abandoned" ? "agent-attempt-failed" : ""}>{attempt.status}</strong><span>{attempt.durationMs === null ? "In progress" : attempt.durationMs.toLocaleString() + " ms"}{attempt.errorCode ? " · " + attempt.errorCode : ""}</span></div>
            </div>) : <p className="connection-muted">No model requests recorded yet.</p>}
          </div>
        </div>
        <div className="agent-telemetry">
          <div className="agent-telemetry-heading">
            <div><strong>Execution traces</strong><span>Correlated run, model, tool and workflow spans. Payloads and credentials are never included.</span></div>
          </div>
          <div className="agent-attempt-list">
            {usage.traces.recentRuns.length ? usage.traces.recentRuns.map((run) => <div className="agent-attempt-row" key={run.id}>
              <div><strong>Run #{run.id}</strong><span>{run.status} · {new Date(run.createdAt).toLocaleString()}</span><span className="agent-trace-id">{run.traceId}</span></div>
              <Button variant="outline" size="sm" disabled={traceLoading} onClick={() => void inspectTrace(run.id)}>Inspect trace</Button>
            </div>) : <p className="connection-muted">No agent runs recorded yet.</p>}
          </div>
          {selectedTrace && <div className="agent-trace-detail">
            <div className="agent-telemetry-heading"><div><strong>Trace for run #{selectedTrace.runId}</strong><span>{selectedTrace.traceId}</span></div></div>
            {selectedTrace.spans.length ? selectedTrace.spans.map((span) => <div className="agent-trace-span" key={span.spanId}>
              <div><strong>{span.name}</strong><span>{span.kind} · {span.status}</span></div>
              <span>{span.durationMs === null ? "In progress" : span.durationMs.toLocaleString() + " ms"}</span>
              {Object.keys(span.attributes).length > 0 && <small>{Object.entries(span.attributes).map(([key, value]) => `${key}: ${String(value)}`).join(" · ")}</small>}
            </div>) : <p className="connection-muted">No spans recorded for this run. Runs created before tracing was enabled may not have trace data.</p>}
          </div>}
        </div>
        {canManage && <div className="agent-budget-editor">
          <div><Label htmlFor="agent-daily-limit">Daily run limit</Label><Input id="agent-daily-limit" inputMode="numeric" type="number" min={1} max={10000} value={dailyLimit} onChange={(event) => setDailyLimit(event.target.value)} /></div>
          <div><Label htmlFor="agent-concurrent-limit">Concurrent run limit</Label><Input id="agent-concurrent-limit" inputMode="numeric" type="number" min={1} max={100} value={concurrentLimit} onChange={(event) => setConcurrentLimit(event.target.value)} /></div>
          <Button onClick={() => void save()} disabled={saving}>{saving ? "Saving…" : "Save limits"}</Button>
          {saved && <span className="connection-muted">Limits updated.</span>}
        </div>}
      </> : <p className="connection-muted">Loading usage…</p>}
    </CardContent>
  </Card>;
}

function SettingsPage({ workspaceName, role, isPersonal }: { workspaceName: string; role: string; isPersonal: boolean }) {
  const settings = [
    { title: "Social accounts", description: "Connect X, LinkedIn, Instagram and supported social platforms.", icon: Users, status: "Manage in Connections" },
    { title: "Workspace data", description: "Review data retention, exports and workspace-level controls.", icon: Layers3, status: "Preview only" },
  ];
  return <div className="page-stack"><PageIntro eyebrow="WORKSPACE / SETTINGS" title={<>Make OX work <span className="title-accent">your way.</span></>} description="Set the context, permissions and operating rules behind your workspace." />
    <Card className="settings-profile"><CardContent><Avatar className="settings-avatar"><AvatarFallback>OX</AvatarFallback></Avatar><span><strong>{workspaceName}</strong><small>{isPersonal ? "Personal workspace" : "Team workspace"} · {role}</small></span><Badge variant="outline">Workspace active</Badge><Button variant="outline" size="sm" disabled>Manage workspace</Button></CardContent></Card>
    <BrandProfileEditor />
    <AgentModelSettings />
    <AgentUsagePanel role={role} />
    <WorkspaceMembersPanel role={role} isPersonal={isPersonal} />
    <NotificationPreferencesPanel />
    <div className="settings-grid">{settings.map((item) => { const Icon = item.icon; return <Card className="settings-card" key={item.title}><CardContent><div className="settings-card-icon"><Icon size={18} /></div><div className="settings-card-heading"><strong>{item.title}</strong><Badge variant="outline">{item.status}</Badge></div><p>{item.description}</p><Button variant="ghost" size="sm" disabled>Configure <ArrowUpRight size={14} /></Button></CardContent></Card>; })}</div>
  </div>;
}
