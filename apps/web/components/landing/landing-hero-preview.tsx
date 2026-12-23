"use client";

import { useCallback, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Activity, ArrowRight, ArrowUpRight, BellRing, Check, CheckCircle2,
  Clock3, GitBranch, LockKeyhole, RadioTower, ShieldCheck, Workflow,
} from "lucide-react";

type FloatingCardId = "signal" | "execution" | "approval" | "outcome" | "monitor";
type Offset = { x: number; y: number };
type DragOrigin = { id: FloatingCardId; pointerId: number; x: number; y: number; offset: Offset; moved: boolean };

const floatingCards: Array<{
  id: FloatingCardId;
  className: string;
  title: string;
  description: string;
  detail: string;
  icon: typeof RadioTower;
  tone: "violet" | "green" | "amber" | "blue";
  status?: string;
}> = [
  { id: "signal", className: "stage-card-a", title: "Signal received", description: "Source change detected", detail: "A monitored source changed. OX captured the event, attached its source context and opened a traceable workflow.", icon: RadioTower, tone: "violet", status: "NEW EVENT" },
  { id: "execution", className: "stage-card-execution", title: "Execution activity", description: "Operations brief · Step 4 of 5", detail: "The agent has gathered evidence and prepared the operations brief. The workflow is progressing through its configured steps.", icon: Activity, tone: "blue", status: "RUNNING" },
  { id: "approval", className: "stage-card-approval", title: "Approval required", description: "Brief ready for review", detail: "The next action is waiting for an authorized person. The approval is bound to this exact workflow step.", icon: ShieldCheck, tone: "amber", status: "AWAITING YOU" },
  { id: "outcome", className: "stage-card-b", title: "Outcome recorded", description: "Run completed · verified", detail: "The workflow completed and retained its result, execution history and verification record.", icon: CheckCircle2, tone: "green", status: "COMPLETE" },
  { id: "monitor", className: "stage-card-monitor", title: "Monitor recovered", description: "Production API · Healthy", detail: "A previously unhealthy monitor recovered. OX recorded the cleared condition and retained the underlying probe history.", icon: Activity, tone: "green", status: "RECOVERED" },
];

export function getFloatingCardDragOffset(
  origin: Pick<DragOrigin, "x" | "y" | "offset">,
  pointer: { x: number; y: number },
): Offset {
  return {
    x: Math.max(-110, Math.min(110, origin.offset.x + pointer.x - origin.x)),
    y: Math.max(-86, Math.min(86, origin.offset.y + pointer.y - origin.y)),
  };
}

const initialOffsets: Record<FloatingCardId, Offset> = {
  signal: { x: 0, y: 0 },
  execution: { x: 0, y: 0 },
  approval: { x: 0, y: 0 },
  outcome: { x: 0, y: 0 },
  monitor: { x: 0, y: 0 },
};

export function LandingHeroPreview() {
  const [offsets, setOffsets] = useState(initialOffsets);
  const [dragging, setDragging] = useState<FloatingCardId | null>(null);
  const [selected, setSelected] = useState<FloatingCardId | null>(null);
  const dragOrigin = useRef<DragOrigin | null>(null);
  const suppressClick = useRef(false);

  const handlePointerDown = useCallback((id: FloatingCardId, event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOrigin.current = {
      id,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offset: offsets[id],
      moved: false,
    };
    setDragging(id);
  }, [offsets]);

  const handlePointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const origin = dragOrigin.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    if (Math.abs(event.clientX - origin.x) + Math.abs(event.clientY - origin.y) > 4) origin.moved = true;
    const offset = getFloatingCardDragOffset(origin, { x: event.clientX, y: event.clientY });
    setOffsets((current) => ({ ...current, [origin.id]: offset }));
  }, []);

  const handlePointerUp = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const origin = dragOrigin.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    suppressClick.current = origin.moved;
    if (origin.moved) window.setTimeout(() => { suppressClick.current = false; }, 0);
    dragOrigin.current = null;
    setDragging(null);
    setOffsets((current) => ({ ...current, [origin.id]: { x: 0, y: 0 } }));
  }, []);

  const resetCard = useCallback((id: FloatingCardId) => {
    setOffsets((current) => ({ ...current, [id]: { x: 0, y: 0 } }));
    setDragging(null);
    dragOrigin.current = null;
  }, []);

  const activeCard = floatingCards.find((card) => card.id === selected);

  return (
    <div className="product-stage" role="region" aria-label="Illustrative OX workspace preview" onKeyDownCapture={(event) => { if (event.key === "Escape") setSelected(null); }}>
      <div className="stage-orbit stage-orbit-one" aria-hidden="true" />
      <div className="stage-orbit stage-orbit-two" aria-hidden="true" />
      <div className="stage-caption"><span>INTERFACE PREVIEW · ILLUSTRATIVE DATA</span></div>
      <div className="product-window">
        <div className="window-topbar">
          <div className="window-brand"><span className="mini-mark">o</span><strong>ox</strong><span className="window-separator">/</span><span>Northstar workspace</span></div>
          <div className="window-top-actions"><span className="window-status"><i /> Operational</span><span className="window-avatar">N</span></div>
        </div>
        <div className="window-body">
          <aside className="window-sidebar">
            <span className="sidebar-label">WORKSPACE</span>
            <span className="sidebar-item active"><Activity size={13} /> Overview</span>
            <span className="sidebar-item"><Workflow size={13} /> Automations</span>
            <span className="sidebar-item"><RadioTower size={13} /> Monitors</span>
            <span className="sidebar-item"><CheckCircle2 size={13} /> Approvals <b>2</b></span>
            <div className="sidebar-bottom"><span className="sidebar-label">GOVERNANCE</span><span className="sidebar-item"><LockKeyhole size={13} /> Policies</span></div>
          </aside>
          <div className="window-main">
            <div className="window-greeting"><div><span className="window-kicker">MONDAY / OPERATIONS</span><h2>Good morning.</h2><p>Your work, in context.</p></div><span className="window-date">Workspace overview <ArrowUpRight size={12} /></span></div>
            <div className="overview-stats">
              <div><span>Signals observed</span><strong>18</strong><small><i /> Across monitored sources</small><span className="stat-sparkline" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /></span></div>
              <div><span>Runs completed</span><strong>06</strong><small><Check size={11} /> Last 24 hours</small><span className="stat-sparkline stat-sparkline-green" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /></span></div>
              <div className="stat-attention"><span>Awaiting decision</span><strong>02</strong><small><BellRing size={11} /> Human review</small><span className="stat-status-line">REQUIRES REVIEW</span></div>
            </div>
            <div className="window-content-grid">
              <section className="activity-panel">
                <div className="panel-heading"><strong>Execution activity</strong><span>Run history <ArrowRight size={11} /></span></div>
                <div className="activity-row"><span className="activity-icon violet"><RadioTower size={13} /></span><div><strong>Research source changed</strong><small>Evidence matched a saved topic</small></div><span className="activity-time">4m</span></div>
                <div className="activity-row"><span className="activity-icon green"><CheckCircle2 size={13} /></span><div><strong>Service check verified</strong><small>HTTP monitor · Production API</small></div><span className="activity-time">18m</span></div>
                <div className="activity-row"><span className="activity-icon amber"><GitBranch size={13} /></span><div><strong>Workflow ready for review</strong><small>Weekly operations briefing</small></div><span className="activity-time">32m</span></div>
                <div className="activity-timeline"><span>RECENT EXECUTION</span><div><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /></div><small>12 events tracked</small></div>
              </section>
              <aside className="attention-panel">
                <div className="panel-heading"><strong>Needs your attention</strong><span className="attention-count">02</span></div>
                <div className="attention-item"><span className="attention-dot" /><div><strong>Brief approval</strong><small>Research / Draft ready</small></div><ArrowUpRight size={12} /></div>
                <div className="attention-item"><span className="attention-dot muted" /><div><strong>Review monitor rule</strong><small>Operations / Configuration</small></div><ArrowUpRight size={12} /></div>
                <div className="attention-footer"><Clock3 size={11} /> Decisions stay with your team</div>
              </aside>
            </div>
            <div className="window-foot"><span><span className="foot-pulse" /> Execution history is up to date</span><span>POLICY CONTROL ACTIVE</span></div>
          </div>
        </div>
      </div>
      {floatingCards.map((card) => {
        const Icon = card.icon;
        const offset = offsets[card.id];
        const isDragging = dragging === card.id;
        const isSelected = selected === card.id;
        return (
          <div
            key={card.id}
            className={`floating-card-position ${card.className} ${isDragging ? "is-dragging" : ""}`}
            style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`, zIndex: isDragging ? 9 : isSelected ? 8 : 4 }}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={`stage-floating-card tone-${card.tone} ${isSelected ? "is-selected" : ""}`}
              aria-label={`${card.title}. ${card.description}. Drag to move, release to return. Press Enter for details.`}
              aria-pressed={isSelected}
              onPointerDown={(event) => handlePointerDown(card.id, event)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onLostPointerCapture={() => { if (dragOrigin.current?.id === card.id) resetCard(card.id); }}
              onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } setSelected((current) => current === card.id ? null : card.id); }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSelected(null);
              }}
            >
              <span className="float-icon"><Icon size={14} /></span>
              <span className="float-card-copy"><strong>{card.title}</strong><small>{card.description}</small></span>
              <span className="float-card-status">{card.status}</span>
              {card.id === "execution" ? <span className="float-progress"><i /></span> : null}
              {card.id === "approval" ? <span className="float-card-pulse" /> : null}
            </Button>
          </div>
        );
      })}
      {activeCard ? (
        <div className="stage-detail-popover" role="status" aria-live="polite">
          <div><span>{activeCard.status}</span><small>SELECT THE CARD AGAIN TO DISMISS</small></div>
          <strong>{activeCard.title}</strong>
          <p>{activeCard.detail}</p>
        </div>
      ) : null}
      <span className="sr-only">Drag any floating activity item to explore it. Release to return it to its original position. Select an item to read more.</span>
    </div>
  );
}
