"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Bell, Bookmark,
  CalendarClock, CalendarDays, Check, CheckCircle2, ChevronDown, CircleHelp,
  Clock3, Command, Compass, FileText, Filter, Globe2, Hash, Inbox, Layers3,
  LayoutDashboard, ListFilter, MessageSquareText, Moon, MoreHorizontal, Plus,
  Radio, Search, Send, Settings2, ShieldCheck, Sparkles, Sun, Target, TrendingUp,
  Users, WandSparkles, Zap, Rss, X, LogOut,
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
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import "./workspace.css";

type Section = "overview" | "agent" | "research" | "sources" | "content" | "approvals" | "schedule" | "analytics" | "settings";
type Draft = { id: number; platform: "LinkedIn" | "X" | "Facebook" | "daily.dev"; title: string; body: string; status: "Needs review" | "Approved"; updated: string; kind: string };

const navigation: { group: string; items: { id: Section; label: string; icon: React.ElementType }[] }[] = [
  { group: "WORKSPACE", items: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "agent", label: "OX agent", icon: Sparkles },
  ] },
  { group: "INTELLIGENCE", items: [
    { id: "research", label: "Research", icon: Compass },
    { id: "sources", label: "Sources", icon: Radio },
  ] },
  { group: "PUBLISHING", items: [
    { id: "content", label: "Content studio", icon: Layers3 },
    { id: "approvals", label: "Approvals", icon: Inbox },
    { id: "schedule", label: "Calendar", icon: CalendarDays },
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
  if (platform === "Instagram") return "◎";
  return "𝕏";
}

export function Workspace({ user, workspace }: { user: { name: string; email: string }; workspace: { name: string; role: string } }) {
  const router = useRouter();
  const [section, setSection] = useState<Section>("overview");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [drafts, setDrafts] = useState<Draft[]>(initialDrafts);
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState([
    { role: "OX", text: "I can help turn a topic into a research brief, identify useful angles, and prepare platform-specific drafts. Live model execution is not connected in this preview." },
  ]);
  const [sourceName, setSourceName] = useState("");
  const [sourceList, setSourceList] = useState<string[]>([]);
  const [sourceIdsByLabel, setSourceIdsByLabel] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");

  const pending = drafts.filter((draft) => draft.status === "Needs review").length;
  const active = navigation.flatMap((group) => group.items).find((item) => item.id === section);
  const visibleDrafts = useMemo(() => drafts.filter((draft) => {
    const matchesQuery = (draft.title + draft.body + draft.platform).toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === "all" || (filter === "review" ? draft.status === "Needs review" : draft.status === "Approved");
    return matchesQuery && matchesFilter;
  }), [drafts, query, filter]);

  function sendMessage() {
    const value = prompt.trim();
    if (!value) return;
    setMessages((current) => [...current, { role: "You", text: value }, { role: "OX", text: "Your request has been captured in this browser session. The live agent runtime and model provider are not connected yet." }]);
    setPrompt("");
  }

  useEffect(() => {
    let active = true;
    async function loadWorkspaceData() {
      try {
        const [draftResponse, sourceResponse] = await Promise.all([fetch("/api/drafts"), fetch("/api/sources")]);
        if (!draftResponse.ok || !sourceResponse.ok) return;
        const draftPayload = await draftResponse.json() as { drafts: Array<{ id: number; platform: string; body: string; status: string; updatedAt: string }> };
        const sourcePayload = await sourceResponse.json() as { sources: Array<{ id: number; label: string }> };
        if (!active) return;
        setDrafts(draftPayload.drafts.map((draft) => ({
          id: draft.id,
          platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
          title: draft.body.slice(0, 72) || "Untitled draft",
          body: draft.body,
          status: draft.status === "approved" ? "Approved" : "Needs review",
          updated: new Date(draft.updatedAt).toLocaleDateString(),
          kind: "Workspace draft",
        })));
        setSourceList(sourcePayload.sources.map((source) => source.label));
        setSourceIdsByLabel(Object.fromEntries(sourcePayload.sources.map((source) => [source.label, source.id])));
      } catch {
        // API failures are represented by the empty state; no demo data is substituted.
      }
    }
    void loadWorkspaceData();
    return () => { active = false; };
  }, []);

  async function persistSource(label: string, sourceType: string, sourceUrl: string | null = null) {
    const response = await fetch("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, sourceType, sourceUrl }),
    });
    if (!response.ok) return;
    const payload = await response.json() as { source: { id: number; label: string } };
    setSourceList((current) => current.includes(payload.source.label) ? current : [...current, payload.source.label]);
    setSourceIdsByLabel((current) => ({ ...current, [payload.source.label]: payload.source.id }));
  }

  function addSource() {
    const value = sourceName.trim();
    if (!value) return;
    const isUrl = /^https:\/\//i.test(value);
    void persistSource(value, isUrl ? "website" : "custom", isUrl ? value : null);
    setSourceName("");
  }

  function addCatalogSource(label: string, sourceType: string) {
    if (!sourceList.includes(label)) void persistSource(label, sourceType);
  }

  async function removeSource(label: string) {
    const id = sourceIdsByLabel[label];
    if (!id) return;
    const response = await fetch("/api/sources?id=" + id, { method: "DELETE" });
    if (!response.ok) return;
    setSourceList((current) => current.filter((item) => item !== label));
    setSourceIdsByLabel((current) => {
      const next = { ...current };
      delete next[label];
      return next;
    });
  }

  async function createDraft(input: { platform: string; body: string }) {
    const response = await fetch("/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return false;
    const payload = await response.json() as { draft: { id: number; platform: string; body: string; status: string; updatedAt: string } };
    const draft = payload.draft;
    setDrafts((current) => [{
      id: draft.id,
      platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
      title: draft.body.slice(0, 72) || "Untitled draft",
      body: draft.body,
      status: "Needs review",
      updated: new Date(draft.updatedAt).toLocaleDateString(),
      kind: "Workspace draft",
    }, ...current]);
    return true;
  }

  async function approve(id: number) {
    const response = await fetch("/api/drafts/" + id + "/approve", { method: "POST" });
    if (!response.ok) return;
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, status: "Approved" } : draft));
  }

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-shell" data-theme={theme}>
        <aside className="sidebar">
          <div className="sidebar-brand-row">
            <div className="brand-lockup">
              <div className="brand-symbol"><span>o</span></div>
              <div className="brand-wordmark">OX<span>.</span></div>
            </div>
            <Badge variant="outline" className="version-badge">BETA</Badge>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="workspace-switch">
                <Avatar className="workspace-avatar"><AvatarFallback>MD</AvatarFallback></Avatar>
                <span className="workspace-switch-copy"><strong>{workspace.name}</strong><small>{workspace.role} workspace</small></span>
                <ChevronDown size={15} className="workspace-chevron" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="workspace-menu">
              <DropdownMenuLabel>Workspace</DropdownMenuLabel>
              <DropdownMenuItem><Check size={14} /> My workspace</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled><Plus size={14} /> Create workspace</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ScrollArea className="sidebar-navigation">
            <div className="navigation-content">
              {navigation.map((group) => (
                <div className="nav-group" key={group.group}>
                  <div className="nav-group-label">{group.group}</div>
                  <div className="nav-items">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const selected = section === item.id;
                      return (
                        <Button key={item.id} variant="ghost" className={selected ? "nav-item nav-item-active" : "nav-item"} onClick={() => setSection(item.id as Section)}>
                          <Icon size={17} strokeWidth={1.8} />
                          <span>{item.label}</span>
                          {item.id === "approvals" && pending > 0 && <Badge className="nav-count">{pending}</Badge>}
                          {item.id === "agent" && <span className="nav-spark"><span /></span>}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>

          <div className="sidebar-bottom">
            <Card className="plan-card">
              <div className="plan-card-top"><span className="plan-orb"><Zap size={14} /></span><Badge variant="warning">Preview</Badge></div>
              <strong>Your workspace is ready</strong>
              <p>Connect your sources and brand profile to prepare for your first run.</p>
              <Button variant="secondary" size="sm" className="plan-action" onClick={() => setSection("settings")}>Set up workspace <ArrowUpRight size={14} /></Button>
            </Card>
            <Separator className="sidebar-separator" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="profile-button">
                  <Avatar><AvatarFallback>MD</AvatarFallback></Avatar>
                  <span><strong>{user.name}</strong><small>{user.email}</small></span>
                  <MoreHorizontal size={17} className="profile-more" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="profile-menu">
                <DropdownMenuLabel>Account</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setSection("settings")}><Settings2 size={14} /> Workspace settings</DropdownMenuItem>
                <DropdownMenuItem disabled><ShieldCheck size={14} /> Security & access</DropdownMenuItem>
                <DropdownMenuItem onSelect={async () => { await authClient.signOut(); router.replace("/sign-in"); router.refresh(); }}><LogOut size={14} /> Sign out</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </aside>

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-left">
              <div className="breadcrumbs"><span>Workspace</span><span className="breadcrumb-divider">/</span><strong>{active?.label ?? "Overview"}</strong></div>
              <Badge variant="outline" className="environment-badge"><span className="environment-dot" /> Preview environment</Badge>
            </div>
            <div className="topbar-actions">
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Search workspace"><Search size={17} /></Button></TooltipTrigger><TooltipContent>Search workspace</TooltipContent></Tooltip>
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Notifications"><Bell size={17} /></Button></TooltipTrigger><TooltipContent>Notifications</TooltipContent></Tooltip>
              <Separator orientation="vertical" className="topbar-separator" />
              <Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon" aria-label="Toggle theme" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}</Button></TooltipTrigger><TooltipContent>Switch to {theme === "dark" ? "light" : "dark"} mode</TooltipContent></Tooltip>
              <Button variant="secondary" size="sm" className="help-button" onClick={() => setSection("settings")}><CircleHelp size={15} /> Help</Button>
            </div>
          </header>

          <div className="preview-strip"><span className="preview-strip-icon"><Activity size={14} /></span><span><strong>Preview workspace</strong><span className="preview-strip-copy">Your account and workspace are secured. AI execution, research providers, social connections and publishing are not active yet.</span></span><Badge variant="outline">Foundation setup</Badge></div>

          <ScrollArea className="page-scroll">
            <main className="page-content">
              {section === "overview" && <OverviewPage drafts={drafts} pending={pending} sources={sourceList} onApprove={approve} onNavigate={setSection} />}
              {section === "agent" && <AgentPage messages={messages} prompt={prompt} setPrompt={setPrompt} onSend={sendMessage} sourceCount={sourceList.length} />}
              {section === "research" && <ResearchPage onNavigate={setSection} />}
              {section === "sources" && <SourcesPage sourceName={sourceName} setSourceName={setSourceName} sourceList={sourceList} onAdd={addSource} onAddCatalog={addCatalogSource} onRemove={removeSource} />}
              {section === "content" && <ContentPage drafts={visibleDrafts} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} onApprove={approve} onCreateDraft={createDraft} />}
              {section === "approvals" && <ApprovalsPage drafts={drafts.filter((draft) => draft.status === "Needs review")} onApprove={approve} onNavigate={setSection} />}
              {section === "schedule" && <SchedulePage onNavigate={setSection} />}
              {section === "analytics" && <AnalyticsPage />}
              {section === "settings" && <SettingsPage workspaceName={workspace.name} role={workspace.role} />}
            </main>
            <div className="page-footer"><span>OX <span className="footer-dot">·</span> Social operations, with an agent</span><span>Workspace preview <span className="footer-dot">·</span> 0.2.0</span></div>
          </ScrollArea>
        </div>
      </div>
    </TooltipProvider>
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

function OverviewPage({ drafts, pending, sources, onApprove, onNavigate }: { drafts: Draft[]; pending: number; sources: string[]; onApprove: (id: number) => void; onNavigate: (section: Section) => void }) {
  return (
    <div className="page-stack">
      <PageIntro eyebrow="MONDAY, NOVEMBER 30" title={<>Make room for <span className="title-accent">better work.</span></>} description="Your content operation, research signals and next decisions—together." action={<Button onClick={() => onNavigate("agent")}><Sparkles size={16} /> Start with OX <ArrowRight size={15} /></Button>} />
      <div className="metric-grid">
        <MetricCard label="Connected accounts" value="0" note="Connect your social channels" icon={Users} />
        <MetricCard label="Research signals" value="—" note="Waiting for live sources" icon={Radio} tone="accent" />
        <MetricCard label="Drafts to review" value={String(pending).padStart(2, "0")} note="Across your content pipeline" icon={FileText} tone="positive" />
        <MetricCard label="Published this month" value="0" note="Publishing is not enabled" icon={CalendarClock} />
      </div>

      <div className="overview-main-grid">
        <Card className="signal-card">
          <CardHeader className="section-card-header">
            <div><div className="section-kicker"><span className="live-indicator" /> WORKSPACE PULSE</div><CardTitle>Build momentum, not noise.</CardTitle><CardDescription>Your operation at a glance.</CardDescription></div>
            <Badge variant="outline">Preview metrics</Badge>
          </CardHeader>
          <CardContent>
            <div className="pulse-visual">
              <div className="pulse-chart-labels"><span>Activity</span><span>Last 7 days</span></div>
              <div className="pulse-bars" aria-label="Illustrative activity chart">{[24, 38, 31, 54, 42, 68, 48, 78, 58, 88, 63, 74, 45, 61, 82, 56, 92, 69, 100, 76, 60, 84, 67, 94].map((height, index) => <span key={index} style={{ height: height + "%" }} />)}</div>
              <div className="pulse-chart-axis"><span>MON</span><span>TUE</span><span>WED</span><span>THU</span><span>FRI</span><span>SAT</span><span>SUN</span></div>
              <div className="pulse-footnote"><span><span className="legend-dot" /> Illustrative activity pattern</span><span>Live analytics not connected</span></div>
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
              <div className="next-step-item"><span className="step-number">02</span><span><strong>Choose research sources</strong><small>{sources.length} sources selected in preview</small></span><Badge variant="success">Started</Badge></div>
              <div className="next-step-item"><span className="step-number">03</span><span><strong>Prepare your first brief</strong><small>Turn a topic into useful content</small></span><Badge variant="outline">To do</Badge></div>
            </div>
            <Button variant="secondary" className="next-step-button" onClick={() => onNavigate("settings")}>Configure workspace <ArrowRight size={14} /></Button>
          </CardContent>
        </Card>
      </div>

      <div className="lower-grid">
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">CONTENT PIPELINE</div><CardTitle>Recently prepared</CardTitle><CardDescription>Drafts waiting for your judgement.</CardDescription></div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate("content")}>View studio <ArrowUpRight size={14} /></Button>
          </CardHeader>
          <CardContent><DraftList drafts={drafts.slice(0, 3)} onApprove={onApprove} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">AGENT ACTIVITY</div><CardTitle>Nothing running yet</CardTitle><CardDescription>Your agent's work will show up here.</CardDescription></div>
            <span className="activity-icon"><Activity size={17} /></span>
          </CardHeader>
          <CardContent>
            <div className="activity-empty"><div className="activity-empty-art"><span /><span /><span /><Sparkles size={20} /></div><strong>Your next useful signal starts here.</strong><p>Ask OX to explore a topic, compare perspectives or prepare a research brief.</p><Button variant="outline" onClick={() => onNavigate("agent")}>Open OX agent <ArrowRight size={14} /></Button></div>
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

function DraftList({ drafts, onApprove, empty = "No drafts to show." }: { drafts: Draft[]; onApprove: (id: number) => void; empty?: string }) {
  if (!drafts.length) return <div className="empty-inline"><div className="empty-inline-icon"><CheckCircle2 size={19} /></div><strong>All clear</strong><span>{empty}</span></div>;
  return <div className="draft-list">{drafts.map((draft) => (
    <div className="draft-row" key={draft.id}>
      <div className={"platform-mark platform-" + draft.platform.toLowerCase()}>{getPlatformLabel(draft.platform)}</div>
      <div className="draft-copy"><div className="draft-title-line"><strong>{draft.title}</strong><Badge variant={draft.status === "Approved" ? "success" : "warning"}>{draft.status}</Badge></div><p>{draft.body}</p><div className="draft-meta"><span>{draft.platform}</span><span className="meta-dot" /><span>{draft.kind}</span><span className="meta-dot" /><span>{draft.updated}</span></div></div>
      {draft.status === "Needs review" && <Button size="sm" variant="outline" className="draft-approve" onClick={() => onApprove(draft.id)}><Check size={13} /> Approve</Button>}
    </div>
  ))}</div>;
}

function AgentPage({ messages, prompt, setPrompt, onSend, sourceCount }: { messages: { role: string; text: string }[]; prompt: string; setPrompt: (value: string) => void; onSend: () => void; sourceCount: number }) {
  return <div className="page-stack"><PageIntro eyebrow="OX AGENT" title={<>Think clearly. <span className="title-accent">Move deliberately.</span></>} description="A workspace for research, synthesis and content decisions." action={<Badge variant="outline"><span className="offline-dot" /> Runtime offline</Badge>} />
    <div className="agent-workspace-grid">
      <Card className="agent-chat-card">
        <div className="agent-chat-header"><div className="agent-identity"><div className="agent-avatar"><Sparkles size={18} /></div><span><strong>OX assistant</strong><small>Research and content workspace</small></span></div><Badge variant="warning">Preview mode</Badge></div>
        <ScrollArea className="agent-messages"><div className="agent-message-list">{messages.map((message, index) => <div className={"agent-message " + (message.role === "You" ? "agent-message-user" : "")} key={index}><Avatar className="message-avatar"><AvatarFallback>{message.role === "You" ? "Y" : <Sparkles size={14} />}</AvatarFallback></Avatar><div className="message-content"><div className="message-author">{message.role}<span>{index === 0 ? "Welcome" : "Just now"}</span></div><div className="message-bubble">{message.text}</div></div></div>)}</div></ScrollArea>
        <div className="agent-composer"><Textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe what you want to research, understand or create…" rows={3} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSend(); } }} /><div className="composer-footer"><span><Command size={12} /> Enter to send <span className="composer-hint">· Shift + Enter for a new line</span></span><Button onClick={onSend} disabled={!prompt.trim()}>Send message <Send size={14} /></Button></div></div>
      </Card>
      <div className="agent-side-stack">
        <Card><CardHeader><div className="section-kicker">RUN CONTEXT</div><CardTitle>Workspace context</CardTitle><CardDescription>What OX will use to guide its work.</CardDescription></CardHeader><CardContent className="context-list"><ContextRow label="Brand profile" value="Not configured" /><ContextRow label="Research sources" value={sourceCount + " selected"} /><ContextRow label="Approval policy" value="Always required" /><ContextRow label="Execution mode" value="Not connected" /></CardContent></Card>
        <Card className="agent-capability-card"><CardHeader><div className="section-kicker">DESIGNED FOR</div><CardTitle>More than a chat box.</CardTitle></CardHeader><CardContent><div className="capability-item"><Compass size={16} /><span><strong>Research with evidence</strong><small>Source selection and provenance</small></span></div><div className="capability-item"><Layers3 size={16} /><span><strong>Platform-aware content</strong><small>Distinct drafts for each channel</small></span></div><div className="capability-item"><ShieldCheck size={16} /><span><strong>Human approval</strong><small>You retain publishing control</small></span></div></CardContent></Card>
      </div>
    </div>
  </div>;
}

function ContextRow({ label, value }: { label: string; value: string }) {
  return <div className="context-row"><span>{label}</span><strong>{value}</strong></div>;
}

function ResearchPage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="INTELLIGENCE / RESEARCH" title={<>Find the signal <span className="title-accent">beneath the noise.</span></>} description="Build evidence-backed briefs from the conversations and sources that matter." action={<Button onClick={() => onNavigate("sources")}><Plus size={15} /> Configure sources</Button>} />
    <div className="research-stat-grid"><MetricCard label="Monitored sources" value="0" note="No live providers connected" icon={Radio} /><MetricCard label="Signals collected" value="0" note="No research runs yet" icon={Activity} /><MetricCard label="Saved briefs" value="0" note="Your research library is empty" icon={Bookmark} /></div>
    <Card className="research-start-card"><CardContent><div className="research-start-art"><div className="research-orbit orbit-one" /><div className="research-orbit orbit-two" /><div className="research-orbit orbit-three" /><div className="research-center"><Compass size={23} /></div><span className="orbit-node node-one"><Radio size={13} /></span><span className="orbit-node node-two"><MessageSquareText size={13} /></span><span className="orbit-node node-three"><Globe2 size={13} /></span></div><div className="research-start-copy"><Badge variant="outline">RESEARCH WORKSPACE</Badge><div className="research-start-title">Start with a question worth answering.</div><p>Choose your sources, define the topic and let OX organize the evidence into useful themes. Research execution is not connected in this preview.</p><Button variant="secondary" onClick={() => onNavigate("sources")}>Choose research sources <ArrowRight size={14} /></Button></div></CardContent></Card>
    <Card><CardHeader><div className="section-kicker">RESEARCH WORKFLOW</div><CardTitle>From curiosity to clarity</CardTitle><CardDescription>A repeatable process for turning research into editorial direction.</CardDescription></CardHeader><CardContent className="workflow-steps"><div><span>01</span><strong>Frame the question</strong><small>Define the audience, time window and what you need to learn.</small></div><div><span>02</span><strong>Gather evidence</strong><small>Collect sources, deduplicate findings and preserve provenance.</small></div><div><span>03</span><strong>Find the pattern</strong><small>Separate repeated signals from isolated opinions.</small></div><div><span>04</span><strong>Turn insight into action</strong><small>Build a brief and prepare content for human review.</small></div></CardContent></Card>
  </div>;
}

function SourcesPage({ sourceName, setSourceName, sourceList, onAdd, onAddCatalog, onRemove }: { sourceName: string; setSourceName: (value: string) => void; sourceList: string[]; onAdd: () => void; onAddCatalog: (label: string, sourceType: string) => void; onRemove: (label: string) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="INTELLIGENCE / SOURCES" title={<>Choose what <span className="title-accent">OX listens to.</span></>} description="A deliberate source mix produces stronger research and more relevant content." action={<Badge variant="outline">{sourceList.length} selected</Badge>} />
    <div className="sources-layout"><Card><CardHeader><div className="section-kicker">SOURCE CATALOGUE</div><CardTitle>Available source types</CardTitle><CardDescription>Source selections are saved to your workspace. Provider ingestion will be enabled separately.</CardDescription></CardHeader><CardContent className="source-catalogue">{sources.map((source) => { const Icon = source.icon; return <div className="source-catalogue-row" key={source.name}><div className="source-icon"><Icon size={17} /></div><span><strong>{source.name}</strong><small>{source.detail}</small></span><Badge variant="secondary">{source.type}</Badge><Button variant="ghost" size="icon" aria-label={"Add " + source.name} onClick={() => onAddCatalog(source.name, source.name === "Reddit" ? "reddit" : source.name === "RSS publications" ? "rss" : source.name === "Web discovery" ? "website" : "daily_dev")}><Plus size={16} /></Button></div>; })}</CardContent></Card>
      <Card><CardHeader><div className="section-kicker">YOUR SOURCE MIX</div><CardTitle>Selected sources</CardTitle><CardDescription>Saved to this workspace.</CardDescription></CardHeader><CardContent><form className="add-source-form" onSubmit={(event) => { event.preventDefault(); onAdd(); }}><Input value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder="Add a subreddit, feed or URL" /><Button type="submit" size="icon" aria-label="Add source" disabled={!sourceName.trim()}><Plus size={16} /></Button></form><div className="selected-source-list">{sourceList.map((source) => <div className="selected-source-row" key={source}><span><span className="source-status-dot" />{source}</span><Button variant="ghost" size="icon" aria-label={"Remove " + source} onClick={() => onRemove(source)}><X size={15} /></Button></div>)}</div>{sourceList.length === 0 && <div className="empty-source">No sources selected yet.</div>}</CardContent></Card></div>
    <Card className="source-note"><CardContent><ShieldCheck size={17} /><span><strong>Source provenance is a first-class requirement.</strong><small>OX is designed to retain source references and distinguish observed evidence from generated interpretation.</small></span></CardContent></Card>
  </div>;
}

function NewDraftDialog({ onCreate }: { onCreate: (input: { platform: string; body: string }) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState("linkedin");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const created = await onCreate({ platform, body });
      if (!created) {
        setError("The draft could not be saved. Check your connection and workspace setup.");
        return;
      }
      setBody("");
      setOpen(false);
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
            <Select value={platform} onValueChange={setPlatform}>
              <SelectTrigger id="draft-platform"><SelectValue placeholder="Choose a platform" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="linkedin">LinkedIn</SelectItem>
                <SelectItem value="x">X</SelectItem>
                <SelectItem value="facebook_page">Facebook Page</SelectItem>
                <SelectItem value="daily_dev">daily.dev</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="auth-field">
            <Label htmlFor="new-draft-body">Draft content</Label>
            <Textarea id="new-draft-body" value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write your draft…" maxLength={20000} required />
          </div>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <Button type="submit" disabled={pending || !body.trim()}>{pending ? "Saving…" : "Save draft"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContentPage({ drafts, query, setQuery, filter, setFilter, onApprove, onCreateDraft }: { drafts: Draft[]; query: string; setQuery: (value: string) => void; filter: string; setFilter: (value: string) => void; onApprove: (id: number) => void; onCreateDraft: (input: { platform: string; body: string }) => Promise<boolean> }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / CONTENT STUDIO" title={<>Make every post <span className="title-accent">feel intentional.</span></>} description="Platform-aware drafts, organized for editing and review." action={<NewDraftDialog onCreate={onCreateDraft} />} />
    <Card><CardContent className="content-toolbar"><div className="content-search"><Search size={16} /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your drafts…" /></div><Select value={filter} onValueChange={setFilter}><SelectTrigger className="content-filter"><ListFilter size={14} /><SelectValue placeholder="Filter status" /></SelectTrigger><SelectContent><SelectItem value="all">All drafts</SelectItem><SelectItem value="review">Needs review</SelectItem><SelectItem value="approved">Approved</SelectItem></SelectContent></Select><Badge variant="outline">{drafts.length} results</Badge></CardContent></Card>
    <Card><CardContent><DraftList drafts={drafts} onApprove={onApprove} empty="Try a different search or status filter." /></CardContent></Card>
  </div>;
}

function ApprovalsPage({ drafts, onApprove, onNavigate }: { drafts: Draft[]; onApprove: (id: number) => void; onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / APPROVALS" title={<>Your voice. <span className="title-accent">Your final say.</span></>} description="Review every draft before it can move toward publishing." action={<Badge variant={drafts.length ? "warning" : "success"}>{drafts.length} awaiting review</Badge>} />
    <Card><CardHeader className="section-card-header"><div><CardTitle>Needs your attention</CardTitle><CardDescription>Approval is tied to a specific draft revision.</CardDescription></div><Badge variant="outline"><ShieldCheck size={12} /> Approval gate enabled</Badge></CardHeader><CardContent><DraftList drafts={drafts} onApprove={onApprove} empty="You are all caught up. There are no drafts waiting for review." /></CardContent></Card>
    <Card className="approval-policy"><CardContent><ShieldCheck size={18} /><span><strong>Human approval is mandatory.</strong><small>Approval does not publish content in this preview. Live publishing will require a separate, explicit action and provider authorization.</small></span></CardContent></Card>
    <div className="inline-next-step"><span>Want to prepare more content?</span><Button variant="outline" onClick={() => onNavigate("agent")}>Start with OX <ArrowRight size={14} /></Button></div>
  </div>;
}

function SchedulePage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / CALENDAR" title={<>A calmer way to <span className="title-accent">stay consistent.</span></>} description="Plan approved content around your audience, cadence and capacity." action={<Button disabled><Plus size={15} /> Schedule post</Button>} />
    <Card className="calendar-placeholder"><CardContent><div className="calendar-art"><div className="calendar-art-top"><span /><span /><span /></div><div className="calendar-art-grid">{Array.from({ length: 21 }, (_, i) => <span key={i} className={i === 9 || i === 15 ? "calendar-day calendar-day-active" : "calendar-day"}>{i + 1}</span>)}</div><div className="calendar-art-event"><span /><span /></div></div><div className="calendar-placeholder-copy"><Badge variant="outline">CALENDAR PREVIEW</Badge><div className="research-start-title">Your publishing rhythm starts here.</div><p>Connect a social account and approve a draft before scheduling. No posts can be scheduled or published from this preview.</p><Button variant="secondary" onClick={() => onNavigate("content")}>Explore content drafts <ArrowRight size={14} /></Button></div></CardContent></Card>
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
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function SettingsPage({ workspaceName, role }: { workspaceName: string; role: string }) {
  const settings = [
    { title: "Social accounts", description: "Connect X, LinkedIn, Instagram and supported social platforms.", icon: Users, status: "No accounts" },
    { title: "Agent preferences", description: "Set research cadence, source rules, model preferences and approval requirements.", icon: Sparkles, status: "Defaults" },
    { title: "Security & access", description: "Manage workspace members, roles, sessions and connected credentials.", icon: ShieldCheck, status: "Not enabled" },
    { title: "Notifications", description: "Choose when to receive updates about research runs, approvals and publishing.", icon: Bell, status: "Defaults" },
    { title: "Workspace data", description: "Review data retention, exports and workspace-level controls.", icon: Layers3, status: "Preview only" },
  ];
  return <div className="page-stack"><PageIntro eyebrow="WORKSPACE / SETTINGS" title={<>Make OX work <span className="title-accent">your way.</span></>} description="Set the context, permissions and operating rules behind your workspace." />
    <Card className="settings-profile"><CardContent><Avatar className="settings-avatar"><AvatarFallback>OX</AvatarFallback></Avatar><span><strong>{workspaceName}</strong><small>Personal workspace · {role}</small></span><Badge variant="outline">Workspace active</Badge><Button variant="outline" size="sm" disabled>Manage workspace</Button></CardContent></Card>
    <BrandProfileEditor />
    <div className="settings-grid">{settings.map((item) => { const Icon = item.icon; return <Card className="settings-card" key={item.title}><CardContent><div className="settings-card-icon"><Icon size={18} /></div><div className="settings-card-heading"><strong>{item.title}</strong><Badge variant="outline">{item.status}</Badge></div><p>{item.description}</p><Button variant="ghost" size="sm" disabled>Configure <ArrowUpRight size={14} /></Button></CardContent></Card>; })}</div>
  </div>;
}
 client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Bell, Bookmark,
  CalendarClock, CalendarDays, Check, CheckCircle2, ChevronDown, CircleHelp,
  Clock3, Command, Compass, FileText, Filter, Globe2, Hash, Inbox, Layers3,
  LayoutDashboard, ListFilter, MessageSquareText, Moon, MoreHorizontal, Plus,
  Radio, Search, Send, Settings2, ShieldCheck, Sparkles, Sun, Target, TrendingUp,
  Users, WandSparkles, Zap, Rss, X, LogOut,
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
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import "./workspace.css";

type Section = "overview" | "agent" | "research" | "sources" | "content" | "approvals" | "schedule" | "analytics" | "settings";
type Draft = { id: number; platform: "LinkedIn" | "X" | "Facebook" | "daily.dev"; title: string; body: string; status: "Needs review" | "Approved"; updated: string; kind: string };

const navigation: { group: string; items: { id: Section; label: string; icon: React.ElementType }[] }[] = [
  { group: "WORKSPACE", items: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "agent", label: "OX agent", icon: Sparkles },
  ] },
  { group: "INTELLIGENCE", items: [
    { id: "research", label: "Research", icon: Compass },
    { id: "sources", label: "Sources", icon: Radio },
  ] },
  { group: "PUBLISHING", items: [
    { id: "content", label: "Content studio", icon: Layers3 },
    { id: "approvals", label: "Approvals", icon: Inbox },
    { id: "schedule", label: "Calendar", icon: CalendarDays },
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
  if (platform === "Instagram") return "◎";
  return "𝕏";
}

export function Workspace({ user, workspace }: { user: { name: string; email: string }; workspace: { name: string; role: string } }) {
  const router = useRouter();
  const [section, setSection] = useState<Section>("overview");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [drafts, setDrafts] = useState<Draft[]>(initialDrafts);
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState([
    { role: "OX", text: "I can help turn a topic into a research brief, identify useful angles, and prepare platform-specific drafts. Live model execution is not connected in this preview." },
  ]);
  const [sourceName, setSourceName] = useState("");
  const [sourceList, setSourceList] = useState<string[]>([]);
  const [sourceIdsByLabel, setSourceIdsByLabel] = useState<Record<string, number>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");

  const pending = drafts.filter((draft) => draft.status === "Needs review").length;
  const active = navigation.flatMap((group) => group.items).find((item) => item.id === section);
  const visibleDrafts = useMemo(() => drafts.filter((draft) => {
    const matchesQuery = (draft.title + draft.body + draft.platform).toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === "all" || (filter === "review" ? draft.status === "Needs review" : draft.status === "Approved");
    return matchesQuery && matchesFilter;
  }), [drafts, query, filter]);

  function sendMessage() {
    const value = prompt.trim();
    if (!value) return;
    setMessages((current) => [...current, { role: "You", text: value }, { role: "OX", text: "Your request has been captured in this browser session. The live agent runtime and model provider are not connected yet." }]);
    setPrompt("");
  }

  useEffect(() => {
    let active = true;
    async function loadWorkspaceData() {
      try {
        const [draftResponse, sourceResponse] = await Promise.all([fetch("/api/drafts"), fetch("/api/sources")]);
        if (!draftResponse.ok || !sourceResponse.ok) return;
        const draftPayload = await draftResponse.json() as { drafts: Array<{ id: number; platform: string; body: string; status: string; updatedAt: string }> };
        const sourcePayload = await sourceResponse.json() as { sources: Array<{ id: number; label: string }> };
        if (!active) return;
        setDrafts(draftPayload.drafts.map((draft) => ({
          id: draft.id,
          platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
          title: draft.body.slice(0, 72) || "Untitled draft",
          body: draft.body,
          status: draft.status === "approved" ? "Approved" : "Needs review",
          updated: new Date(draft.updatedAt).toLocaleDateString(),
          kind: "Workspace draft",
        })));
        setSourceList(sourcePayload.sources.map((source) => source.label));
        setSourceIdsByLabel(Object.fromEntries(sourcePayload.sources.map((source) => [source.label, source.id])));
      } catch {
        // API failures are represented by the empty state; no demo data is substituted.
      }
    }
    void loadWorkspaceData();
    return () => { active = false; };
  }, []);

  async function persistSource(label: string, sourceType: string, sourceUrl: string | null = null) {
    const response = await fetch("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, sourceType, sourceUrl }),
    });
    if (!response.ok) return;
    const payload = await response.json() as { source: { id: number; label: string } };
    setSourceList((current) => current.includes(payload.source.label) ? current : [...current, payload.source.label]);
    setSourceIdsByLabel((current) => ({ ...current, [payload.source.label]: payload.source.id }));
  }

  function addSource() {
    const value = sourceName.trim();
    if (!value) return;
    const isUrl = /^https:\/\//i.test(value);
    void persistSource(value, isUrl ? "website" : "custom", isUrl ? value : null);
    setSourceName("");
  }

  function addCatalogSource(label: string, sourceType: string) {
    if (!sourceList.includes(label)) void persistSource(label, sourceType);
  }

  async function removeSource(label: string) {
    const id = sourceIdsByLabel[label];
    if (!id) return;
    const response = await fetch("/api/sources?id=" + id, { method: "DELETE" });
    if (!response.ok) return;
    setSourceList((current) => current.filter((item) => item !== label));
    setSourceIdsByLabel((current) => {
      const next = { ...current };
      delete next[label];
      return next;
    });
  }

  async function createDraft(input: { platform: string; body: string }) {
    const response = await fetch("/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return false;
    const payload = await response.json() as { draft: { id: number; platform: string; body: string; status: string; updatedAt: string } };
    const draft = payload.draft;
    setDrafts((current) => [{
      id: draft.id,
      platform: draft.platform === "linkedin" ? "LinkedIn" : draft.platform === "facebook_page" ? "Facebook" : draft.platform === "daily_dev" ? "daily.dev" : "X",
      title: draft.body.slice(0, 72) || "Untitled draft",
      body: draft.body,
      status: "Needs review",
      updated: new Date(draft.updatedAt).toLocaleDateString(),
      kind: "Workspace draft",
    }, ...current]);
    return true;
  }

  async function approve(id: number) {
    const response = await fetch("/api/drafts/" + id + "/approve", { method: "POST" });
    if (!response.ok) return;
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, status: "Approved" } : draft));
  }

  return (
    <TooltipProvider delayDuration={250}>
      <div className="app-shell" data-theme={theme}>
        <aside className="sidebar">
          <div className="sidebar-brand-row">
            <div className="brand-lockup">
              <div className="brand-symbol"><span>o</span></div>
              <div className="brand-wordmark">OX<span>.</span></div>
            </div>
            <Badge variant="outline" className="version-badge">BETA</Badge>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="workspace-switch">
                <Avatar className="workspace-avatar"><AvatarFallback>MD</AvatarFallback></Avatar>
                <span className="workspace-switch-copy"><strong>{workspace.name}</strong><small>{workspace.role} workspace</small></span>
                <ChevronDown size={15} className="workspace-chevron" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="workspace-menu">
              <DropdownMenuLabel>Workspace</DropdownMenuLabel>
              <DropdownMenuItem><Check size={14} /> My workspace</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled><Plus size={14} /> Create workspace</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ScrollArea className="sidebar-navigation">
            <div className="navigation-content">
              {navigation.map((group) => (
                <div className="nav-group" key={group.group}>
                  <div className="nav-group-label">{group.group}</div>
                  <div className="nav-items">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const selected = section === item.id;
                      return (
                        <Button key={item.id} variant="ghost" className={selected ? "nav-item nav-item-active" : "nav-item"} onClick={() => setSection(item.id as Section)}>
                          <Icon size={17} strokeWidth={1.8} />
                          <span>{item.label}</span>
                          {item.id === "approvals" && pending > 0 && <Badge className="nav-count">{pending}</Badge>}
                          {item.id === "agent" && <span className="nav-spark"><span /></span>}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>

          <div className="sidebar-bottom">
            <Card className="plan-card">
              <div className="plan-card-top"><span className="plan-orb"><Zap size={14} /></span><Badge variant="warning">Preview</Badge></div>
              <strong>Your workspace is ready</strong>
              <p>Connect your sources and brand profile to prepare for your first run.</p>
              <Button variant="secondary" size="sm" className="plan-action" onClick={() => setSection("settings")}>Set up workspace <ArrowUpRight size={14} /></Button>
            </Card>
            <Separator className="sidebar-separator" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="profile-button">
                  <Avatar><AvatarFallback>MD</AvatarFallback></Avatar>
                  <span><strong>{user.name}</strong><small>{user.email}</small></span>
                  <MoreHorizontal size={17} className="profile-more" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="profile-menu">
                <DropdownMenuLabel>Account</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setSection("settings")}><Settings2 size={14} /> Workspace settings</DropdownMenuItem>
                <DropdownMenuItem disabled><ShieldCheck size={14} /> Security & access</DropdownMenuItem>
                <DropdownMenuItem onSelect={async () => { await authClient.signOut(); router.replace("/sign-in"); router.refresh(); }}><LogOut size={14} /> Sign out</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </aside>

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-left">
              <div className="breadcrumbs"><span>Workspace</span><span className="breadcrumb-divider">/</span><strong>{active?.label ?? "Overview"}</strong></div>
              <Badge variant="outline" className="environment-badge"><span className="environment-dot" /> Preview environment</Badge>
            </div>
            <div className="topbar-actions">
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Search workspace"><Search size={17} /></Button></TooltipTrigger><TooltipContent>Search workspace</TooltipContent></Tooltip>
              <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Notifications"><Bell size={17} /></Button></TooltipTrigger><TooltipContent>Notifications</TooltipContent></Tooltip>
              <Separator orientation="vertical" className="topbar-separator" />
              <Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon" aria-label="Toggle theme" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}</Button></TooltipTrigger><TooltipContent>Switch to {theme === "dark" ? "light" : "dark"} mode</TooltipContent></Tooltip>
              <Button variant="secondary" size="sm" className="help-button" onClick={() => setSection("settings")}><CircleHelp size={15} /> Help</Button>
            </div>
          </header>

          <div className="preview-strip"><span className="preview-strip-icon"><Activity size={14} /></span><span><strong>Preview workspace</strong><span className="preview-strip-copy">Your account and workspace are secured. AI execution, research providers, social connections and publishing are not active yet.</span></span><Badge variant="outline">Foundation setup</Badge></div>

          <ScrollArea className="page-scroll">
            <main className="page-content">
              {section === "overview" && <OverviewPage drafts={drafts} pending={pending} sources={sourceList} onApprove={approve} onNavigate={setSection} />}
              {section === "agent" && <AgentPage messages={messages} prompt={prompt} setPrompt={setPrompt} onSend={sendMessage} sourceCount={sourceList.length} />}
              {section === "research" && <ResearchPage onNavigate={setSection} />}
              {section === "sources" && <SourcesPage sourceName={sourceName} setSourceName={setSourceName} sourceList={sourceList} onAdd={addSource} onAddCatalog={addCatalogSource} onRemove={removeSource} />}
              {section === "content" && <ContentPage drafts={visibleDrafts} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} onApprove={approve} onCreateDraft={createDraft} />}
              {section === "approvals" && <ApprovalsPage drafts={drafts.filter((draft) => draft.status === "Needs review")} onApprove={approve} onNavigate={setSection} />}
              {section === "schedule" && <SchedulePage onNavigate={setSection} />}
              {section === "analytics" && <AnalyticsPage />}
              {section === "settings" && <SettingsPage workspaceName={workspace.name} role={workspace.role} />}
            </main>
            <div className="page-footer"><span>OX <span className="footer-dot">·</span> Social operations, with an agent</span><span>Workspace preview <span className="footer-dot">·</span> 0.2.0</span></div>
          </ScrollArea>
        </div>
      </div>
    </TooltipProvider>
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

function OverviewPage({ drafts, pending, sources, onApprove, onNavigate }: { drafts: Draft[]; pending: number; sources: string[]; onApprove: (id: number) => void; onNavigate: (section: Section) => void }) {
  return (
    <div className="page-stack">
      <PageIntro eyebrow="MONDAY, NOVEMBER 30" title={<>Make room for <span className="title-accent">better work.</span></>} description="Your content operation, research signals and next decisions—together." action={<Button onClick={() => onNavigate("agent")}><Sparkles size={16} /> Start with OX <ArrowRight size={15} /></Button>} />
      <div className="metric-grid">
        <MetricCard label="Connected accounts" value="0" note="Connect your social channels" icon={Users} />
        <MetricCard label="Research signals" value="—" note="Waiting for live sources" icon={Radio} tone="accent" />
        <MetricCard label="Drafts to review" value={String(pending).padStart(2, "0")} note="Across your content pipeline" icon={FileText} tone="positive" />
        <MetricCard label="Published this month" value="0" note="Publishing is not enabled" icon={CalendarClock} />
      </div>

      <div className="overview-main-grid">
        <Card className="signal-card">
          <CardHeader className="section-card-header">
            <div><div className="section-kicker"><span className="live-indicator" /> WORKSPACE PULSE</div><CardTitle>Build momentum, not noise.</CardTitle><CardDescription>Your operation at a glance.</CardDescription></div>
            <Badge variant="outline">Preview metrics</Badge>
          </CardHeader>
          <CardContent>
            <div className="pulse-visual">
              <div className="pulse-chart-labels"><span>Activity</span><span>Last 7 days</span></div>
              <div className="pulse-bars" aria-label="Illustrative activity chart">{[24, 38, 31, 54, 42, 68, 48, 78, 58, 88, 63, 74, 45, 61, 82, 56, 92, 69, 100, 76, 60, 84, 67, 94].map((height, index) => <span key={index} style={{ height: height + "%" }} />)}</div>
              <div className="pulse-chart-axis"><span>MON</span><span>TUE</span><span>WED</span><span>THU</span><span>FRI</span><span>SAT</span><span>SUN</span></div>
              <div className="pulse-footnote"><span><span className="legend-dot" /> Illustrative activity pattern</span><span>Live analytics not connected</span></div>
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
              <div className="next-step-item"><span className="step-number">02</span><span><strong>Choose research sources</strong><small>{sources.length} sources selected in preview</small></span><Badge variant="success">Started</Badge></div>
              <div className="next-step-item"><span className="step-number">03</span><span><strong>Prepare your first brief</strong><small>Turn a topic into useful content</small></span><Badge variant="outline">To do</Badge></div>
            </div>
            <Button variant="secondary" className="next-step-button" onClick={() => onNavigate("settings")}>Configure workspace <ArrowRight size={14} /></Button>
          </CardContent>
        </Card>
      </div>

      <div className="lower-grid">
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">CONTENT PIPELINE</div><CardTitle>Recently prepared</CardTitle><CardDescription>Drafts waiting for your judgement.</CardDescription></div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate("content")}>View studio <ArrowUpRight size={14} /></Button>
          </CardHeader>
          <CardContent><DraftList drafts={drafts.slice(0, 3)} onApprove={onApprove} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="section-card-header">
            <div><div className="section-kicker">AGENT ACTIVITY</div><CardTitle>Nothing running yet</CardTitle><CardDescription>Your agent's work will show up here.</CardDescription></div>
            <span className="activity-icon"><Activity size={17} /></span>
          </CardHeader>
          <CardContent>
            <div className="activity-empty"><div className="activity-empty-art"><span /><span /><span /><Sparkles size={20} /></div><strong>Your next useful signal starts here.</strong><p>Ask OX to explore a topic, compare perspectives or prepare a research brief.</p><Button variant="outline" onClick={() => onNavigate("agent")}>Open OX agent <ArrowRight size={14} /></Button></div>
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

function DraftList({ drafts, onApprove, empty = "No drafts to show." }: { drafts: Draft[]; onApprove: (id: number) => void; empty?: string }) {
  if (!drafts.length) return <div className="empty-inline"><div className="empty-inline-icon"><CheckCircle2 size={19} /></div><strong>All clear</strong><span>{empty}</span></div>;
  return <div className="draft-list">{drafts.map((draft) => (
    <div className="draft-row" key={draft.id}>
      <div className={"platform-mark platform-" + draft.platform.toLowerCase()}>{getPlatformLabel(draft.platform)}</div>
      <div className="draft-copy"><div className="draft-title-line"><strong>{draft.title}</strong><Badge variant={draft.status === "Approved" ? "success" : "warning"}>{draft.status}</Badge></div><p>{draft.body}</p><div className="draft-meta"><span>{draft.platform}</span><span className="meta-dot" /><span>{draft.kind}</span><span className="meta-dot" /><span>{draft.updated}</span></div></div>
      {draft.status === "Needs review" && <Button size="sm" variant="outline" className="draft-approve" onClick={() => onApprove(draft.id)}><Check size={13} /> Approve</Button>}
    </div>
  ))}</div>;
}

function AgentPage({ messages, prompt, setPrompt, onSend, sourceCount }: { messages: { role: string; text: string }[]; prompt: string; setPrompt: (value: string) => void; onSend: () => void; sourceCount: number }) {
  return <div className="page-stack"><PageIntro eyebrow="OX AGENT" title={<>Think clearly. <span className="title-accent">Move deliberately.</span></>} description="A workspace for research, synthesis and content decisions." action={<Badge variant="outline"><span className="offline-dot" /> Runtime offline</Badge>} />
    <div className="agent-workspace-grid">
      <Card className="agent-chat-card">
        <div className="agent-chat-header"><div className="agent-identity"><div className="agent-avatar"><Sparkles size={18} /></div><span><strong>OX assistant</strong><small>Research and content workspace</small></span></div><Badge variant="warning">Preview mode</Badge></div>
        <ScrollArea className="agent-messages"><div className="agent-message-list">{messages.map((message, index) => <div className={"agent-message " + (message.role === "You" ? "agent-message-user" : "")} key={index}><Avatar className="message-avatar"><AvatarFallback>{message.role === "You" ? "Y" : <Sparkles size={14} />}</AvatarFallback></Avatar><div className="message-content"><div className="message-author">{message.role}<span>{index === 0 ? "Welcome" : "Just now"}</span></div><div className="message-bubble">{message.text}</div></div></div>)}</div></ScrollArea>
        <div className="agent-composer"><Textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe what you want to research, understand or create…" rows={3} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSend(); } }} /><div className="composer-footer"><span><Command size={12} /> Enter to send <span className="composer-hint">· Shift + Enter for a new line</span></span><Button onClick={onSend} disabled={!prompt.trim()}>Send message <Send size={14} /></Button></div></div>
      </Card>
      <div className="agent-side-stack">
        <Card><CardHeader><div className="section-kicker">RUN CONTEXT</div><CardTitle>Workspace context</CardTitle><CardDescription>What OX will use to guide its work.</CardDescription></CardHeader><CardContent className="context-list"><ContextRow label="Brand profile" value="Not configured" /><ContextRow label="Research sources" value={sourceCount + " selected"} /><ContextRow label="Approval policy" value="Always required" /><ContextRow label="Execution mode" value="Not connected" /></CardContent></Card>
        <Card className="agent-capability-card"><CardHeader><div className="section-kicker">DESIGNED FOR</div><CardTitle>More than a chat box.</CardTitle></CardHeader><CardContent><div className="capability-item"><Compass size={16} /><span><strong>Research with evidence</strong><small>Source selection and provenance</small></span></div><div className="capability-item"><Layers3 size={16} /><span><strong>Platform-aware content</strong><small>Distinct drafts for each channel</small></span></div><div className="capability-item"><ShieldCheck size={16} /><span><strong>Human approval</strong><small>You retain publishing control</small></span></div></CardContent></Card>
      </div>
    </div>
  </div>;
}

function ContextRow({ label, value }: { label: string; value: string }) {
  return <div className="context-row"><span>{label}</span><strong>{value}</strong></div>;
}

function ResearchPage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="INTELLIGENCE / RESEARCH" title={<>Find the signal <span className="title-accent">beneath the noise.</span></>} description="Build evidence-backed briefs from the conversations and sources that matter." action={<Button onClick={() => onNavigate("sources")}><Plus size={15} /> Configure sources</Button>} />
    <div className="research-stat-grid"><MetricCard label="Monitored sources" value="0" note="No live providers connected" icon={Radio} /><MetricCard label="Signals collected" value="0" note="No research runs yet" icon={Activity} /><MetricCard label="Saved briefs" value="0" note="Your research library is empty" icon={Bookmark} /></div>
    <Card className="research-start-card"><CardContent><div className="research-start-art"><div className="research-orbit orbit-one" /><div className="research-orbit orbit-two" /><div className="research-orbit orbit-three" /><div className="research-center"><Compass size={23} /></div><span className="orbit-node node-one"><Radio size={13} /></span><span className="orbit-node node-two"><MessageSquareText size={13} /></span><span className="orbit-node node-three"><Globe2 size={13} /></span></div><div className="research-start-copy"><Badge variant="outline">RESEARCH WORKSPACE</Badge><div className="research-start-title">Start with a question worth answering.</div><p>Choose your sources, define the topic and let OX organize the evidence into useful themes. Research execution is not connected in this preview.</p><Button variant="secondary" onClick={() => onNavigate("sources")}>Choose research sources <ArrowRight size={14} /></Button></div></CardContent></Card>
    <Card><CardHeader><div className="section-kicker">RESEARCH WORKFLOW</div><CardTitle>From curiosity to clarity</CardTitle><CardDescription>A repeatable process for turning research into editorial direction.</CardDescription></CardHeader><CardContent className="workflow-steps"><div><span>01</span><strong>Frame the question</strong><small>Define the audience, time window and what you need to learn.</small></div><div><span>02</span><strong>Gather evidence</strong><small>Collect sources, deduplicate findings and preserve provenance.</small></div><div><span>03</span><strong>Find the pattern</strong><small>Separate repeated signals from isolated opinions.</small></div><div><span>04</span><strong>Turn insight into action</strong><small>Build a brief and prepare content for human review.</small></div></CardContent></Card>
  </div>;
}

function SourcesPage({ sourceName, setSourceName, sourceList, onAdd, onAddCatalog, onRemove }: { sourceName: string; setSourceName: (value: string) => void; sourceList: string[]; onAdd: () => void; onAddCatalog: (label: string, sourceType: string) => void; onRemove: (label: string) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="INTELLIGENCE / SOURCES" title={<>Choose what <span className="title-accent">OX listens to.</span></>} description="A deliberate source mix produces stronger research and more relevant content." action={<Badge variant="outline">{sourceList.length} selected</Badge>} />
    <div className="sources-layout"><Card><CardHeader><div className="section-kicker">SOURCE CATALOGUE</div><CardTitle>Available source types</CardTitle><CardDescription>Source selections are saved to your workspace. Provider ingestion will be enabled separately.</CardDescription></CardHeader><CardContent className="source-catalogue">{sources.map((source) => { const Icon = source.icon; return <div className="source-catalogue-row" key={source.name}><div className="source-icon"><Icon size={17} /></div><span><strong>{source.name}</strong><small>{source.detail}</small></span><Badge variant="secondary">{source.type}</Badge><Button variant="ghost" size="icon" aria-label={"Add " + source.name} onClick={() => onAddCatalog(source.name, source.name === "Reddit" ? "reddit" : source.name === "RSS publications" ? "rss" : source.name === "Web discovery" ? "website" : "daily_dev")}><Plus size={16} /></Button></div>; })}</CardContent></Card>
      <Card><CardHeader><div className="section-kicker">YOUR SOURCE MIX</div><CardTitle>Selected sources</CardTitle><CardDescription>Saved to this workspace.</CardDescription></CardHeader><CardContent><form className="add-source-form" onSubmit={(event) => { event.preventDefault(); onAdd(); }}><Input value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder="Add a subreddit, feed or URL" /><Button type="submit" size="icon" aria-label="Add source" disabled={!sourceName.trim()}><Plus size={16} /></Button></form><div className="selected-source-list">{sourceList.map((source) => <div className="selected-source-row" key={source}><span><span className="source-status-dot" />{source}</span><Button variant="ghost" size="icon" aria-label={"Remove " + source} onClick={() => onRemove(source)}><X size={15} /></Button></div>)}</div>{sourceList.length === 0 && <div className="empty-source">No sources selected yet.</div>}</CardContent></Card></div>
    <Card className="source-note"><CardContent><ShieldCheck size={17} /><span><strong>Source provenance is a first-class requirement.</strong><small>OX is designed to retain source references and distinguish observed evidence from generated interpretation.</small></span></CardContent></Card>
  </div>;
}

function NewDraftDialog({ onCreate }: { onCreate: (input: { platform: string; body: string }) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState("linkedin");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const created = await onCreate({ platform, body });
      if (!created) {
        setError("The draft could not be saved. Check your connection and workspace setup.");
        return;
      }
      setBody("");
      setOpen(false);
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
            <Select value={platform} onValueChange={setPlatform}>
              <SelectTrigger id="draft-platform"><SelectValue placeholder="Choose a platform" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="linkedin">LinkedIn</SelectItem>
                <SelectItem value="x">X</SelectItem>
                <SelectItem value="facebook_page">Facebook Page</SelectItem>
                <SelectItem value="daily_dev">daily.dev</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="auth-field">
            <Label htmlFor="new-draft-body">Draft content</Label>
            <Textarea id="new-draft-body" value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write your draft…" maxLength={20000} required />
          </div>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <Button type="submit" disabled={pending || !body.trim()}>{pending ? "Saving…" : "Save draft"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContentPage({ drafts, query, setQuery, filter, setFilter, onApprove, onCreateDraft }: { drafts: Draft[]; query: string; setQuery: (value: string) => void; filter: string; setFilter: (value: string) => void; onApprove: (id: number) => void; onCreateDraft: (input: { platform: string; body: string }) => Promise<boolean> }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / CONTENT STUDIO" title={<>Make every post <span className="title-accent">feel intentional.</span></>} description="Platform-aware drafts, organized for editing and review." action={<NewDraftDialog onCreate={onCreateDraft} />} />
    <Card><CardContent className="content-toolbar"><div className="content-search"><Search size={16} /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your drafts…" /></div><Select value={filter} onValueChange={setFilter}><SelectTrigger className="content-filter"><ListFilter size={14} /><SelectValue placeholder="Filter status" /></SelectTrigger><SelectContent><SelectItem value="all">All drafts</SelectItem><SelectItem value="review">Needs review</SelectItem><SelectItem value="approved">Approved</SelectItem></SelectContent></Select><Badge variant="outline">{drafts.length} results</Badge></CardContent></Card>
    <Card><CardContent><DraftList drafts={drafts} onApprove={onApprove} empty="Try a different search or status filter." /></CardContent></Card>
  </div>;
}

function ApprovalsPage({ drafts, onApprove, onNavigate }: { drafts: Draft[]; onApprove: (id: number) => void; onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / APPROVALS" title={<>Your voice. <span className="title-accent">Your final say.</span></>} description="Review every draft before it can move toward publishing." action={<Badge variant={drafts.length ? "warning" : "success"}>{drafts.length} awaiting review</Badge>} />
    <Card><CardHeader className="section-card-header"><div><CardTitle>Needs your attention</CardTitle><CardDescription>Approval is tied to a specific draft revision.</CardDescription></div><Badge variant="outline"><ShieldCheck size={12} /> Approval gate enabled</Badge></CardHeader><CardContent><DraftList drafts={drafts} onApprove={onApprove} empty="You are all caught up. There are no drafts waiting for review." /></CardContent></Card>
    <Card className="approval-policy"><CardContent><ShieldCheck size={18} /><span><strong>Human approval is mandatory.</strong><small>Approval does not publish content in this preview. Live publishing will require a separate, explicit action and provider authorization.</small></span></CardContent></Card>
    <div className="inline-next-step"><span>Want to prepare more content?</span><Button variant="outline" onClick={() => onNavigate("agent")}>Start with OX <ArrowRight size={14} /></Button></div>
  </div>;
}

function SchedulePage({ onNavigate }: { onNavigate: (section: Section) => void }) {
  return <div className="page-stack"><PageIntro eyebrow="PUBLISHING / CALENDAR" title={<>A calmer way to <span className="title-accent">stay consistent.</span></>} description="Plan approved content around your audience, cadence and capacity." action={<Button disabled><Plus size={15} /> Schedule post</Button>} />
    <Card className="calendar-placeholder"><CardContent><div className="calendar-art"><div className="calendar-art-top"><span /><span /><span /></div><div className="calendar-art-grid">{Array.from({ length: 21 }, (_, i) => <span key={i} className={i === 9 || i === 15 ? "calendar-day calendar-day-active" : "calendar-day"}>{i + 1}</span>)}</div><div className="calendar-art-event"><span /><span /></div></div><div className="calendar-placeholder-copy"><Badge variant="outline">CALENDAR PREVIEW</Badge><div className="research-start-title">Your publishing rhythm starts here.</div><p>Connect a social account and approve a draft before scheduling. No posts can be scheduled or published from this preview.</p><Button variant="secondary" onClick={() => onNavigate("content")}>Explore content drafts <ArrowRight size={14} /></Button></div></CardContent></Card>
  </div>;
}

function AnalyticsPage() {
  return <div className="page-stack"><PageIntro eyebrow="INSIGHTS / ANALYTICS" title={<>Measure what <span className="title-accent">actually matters.</span></>} description="Understand which ideas earn attention, trust and meaningful action." action={<Badge variant="outline">No accounts connected</Badge>} />
    <div className="metric-grid"><MetricCard label="Total reach" value="—" note="Waiting for provider data" icon={Users} /><MetricCard label="Engagement rate" value="—" note="Waiting for provider data" icon={Activity} /><MetricCard label="Best performing post" value="—" note="No published content" icon={TrendingUp} /><MetricCard label="Audience growth" value="—" note="No account data" icon={ArrowUpRight} /></div>
    <Card className="analytics-empty"><CardContent><div className="analytics-empty-visual"><div className="analytics-ring ring-a" /><div className="analytics-ring ring-b" /><div className="analytics-ring ring-c" /><BarChart3 size={25} /></div><div className="research-start-title">No vanity metrics. No invented numbers.</div><p>Connect social accounts with analytics permissions to see real performance data. OX will keep provider metrics separate from its own estimates and recommendations.</p></CardContent></Card>
  </div>;
}

function SettingsPage() {
  const settings = [
    { title: "Brand profile", description: "Define your niche, audience, voice, content pillars and topics to avoid.", icon: Target, status: "Not configured" },
    { title: "Social accounts", description: "Connect X, LinkedIn, Instagram and supported social platforms.", icon: Users, status: "No accounts" },
    { title: "Agent preferences", description: "Set research cadence, source rules, model preferences and approval requirements.", icon: Sparkles, status: "Defaults" },
    { title: "Security & access", description: "Manage workspace members, roles, sessions and connected credentials.", icon: ShieldCheck, status: "Not enabled" },
    { title: "Notifications", description: "Choose when to receive updates about research runs, approvals and publishing.", icon: Bell, status: "Defaults" },
    { title: "Workspace data", description: "Review data retention, exports and workspace-level controls.", icon: Layers3, status: "Preview only" },
  ];
  return <div className="page-stack"><PageIntro eyebrow="WORKSPACE / SETTINGS" title={<>Make OX work <span className="title-accent">your way.</span></>} description="Set the context, permissions and operating rules behind your workspace." />
    <Card className="settings-profile"><CardContent><Avatar className="settings-avatar"><AvatarFallback>MD</AvatarFallback></Avatar><span><strong>My workspace</strong><small>Personal workspace · Preview environment</small></span><Badge variant="warning">Setup incomplete</Badge><Button variant="outline" size="sm" disabled>Manage workspace</Button></CardContent></Card>
    <div className="settings-grid">{settings.map((item) => { const Icon = item.icon; return <Card className="settings-card" key={item.title}><CardContent><div className="settings-card-icon"><Icon size={18} /></div><div className="settings-card-heading"><strong>{item.title}</strong><Badge variant="outline">{item.status}</Badge></div><p>{item.description}</p><Button variant="ghost" size="sm" disabled>Configure <ArrowUpRight size={14} /></Button></CardContent></Card>; })}</div>
  </div>;
}
