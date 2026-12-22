"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ArrowUpRight, CheckCircle2, RadioTower, ShieldCheck, Sparkles, Workflow } from "lucide-react";

const modules = [
  { icon: RadioTower, title: "Signals", copy: "Schedules, signed webhooks, monitors and events.", detail: "Schedules, signed webhooks, integration events and service checks give OX a reason to begin. Each event enters a bounded intake path with workspace context and replay protection.", kicker: "INTAKE & OBSERVATION", outputs: ["Scheduled work", "Verified webhook", "Monitor condition"] },
  { icon: Sparkles, title: "Agents", copy: "Bounded reasoning with workspace context.", detail: "Agents bring saved research, workspace knowledge and previous outcomes together. They can reason and prepare work, while access to tools remains explicitly scoped.", kicker: "CONTEXT & REASONING", outputs: ["Relevant evidence", "Workspace context", "Allowed tool access"] },
  { icon: Workflow, title: "Automations", copy: "Versioned workflows that keep moving.", detail: "Automations turn incoming signals into versioned steps with durable execution state. Retries, checkpoints and run history make progress recoverable and inspectable.", kicker: "DURABLE EXECUTION", outputs: ["Version pinned runs", "Recoverable steps", "Execution history"] },
  { icon: ShieldCheck, title: "Governance", copy: "Permissions, approvals and audit history.", detail: "Workspace roles and action policies define what can happen. Approval gates keep consequential decisions with people, and the audit trail records what was authorized and what followed.", kicker: "AUTHORITY & ACCOUNTABILITY", outputs: ["Server checked permissions", "Explicit approvals", "Auditable decisions"] },
];

export function LandingOperatingModel() {
  const [activeModule, setActiveModule] = useState(0);
  const activeModuleItem = modules[activeModule] ?? modules[0]!;
  const ActiveModuleIcon = activeModuleItem.icon;
  return (
<section className="landing-modules" aria-labelledby="modules-title">
        <div className="modules-heading">
          <span className="section-index">05 / THE OX ENGINE</span>
          <h2 id="modules-title">One system.<br /><em>Work in motion.</em></h2>
          <p>OX connects distinct capabilities through one operating model. Select a layer to see the responsibility it handles and the record it leaves behind.</p>
          <div className="module-model-caption"><span className="eyebrow-pulse" /> A CONNECTED OPERATING MODEL</div>
        </div>
        <div className="module-experience">
          <div className="module-tabs" aria-label="Explore the OX operating model">
            {modules.map((item, index) => {
              const Icon = item.icon;
              return <Button key={item.title} type="button" variant="ghost" className={`module-tab ${activeModule === index ? "is-active" : ""}`} aria-pressed={activeModule === index} onClick={() => setActiveModule(index)}>
                <span className="module-tab-icon"><Icon size={17} /></span>
                <span className="module-tab-copy"><small>0{index + 1}</small><strong>{item.title}</strong><em>{item.copy}</em></span>
                <ArrowUpRight size={14} className="module-tab-arrow" />
              </Button>;
            })}
          </div>
          <div className="module-detail" key={activeModule}>
            <div className="module-detail-visual" aria-hidden="true">
              <div className="module-visual-orbit orbit-a" />
              <div className="module-visual-orbit orbit-b" />
              <div className="module-visual-core"><ActiveModuleIcon size={34} strokeWidth={1.35} /></div>
              <span className="module-visual-node node-a" />
              <span className="module-visual-node node-b" />
              <span className="module-visual-node node-c" />
              <span className="module-visual-line line-a" />
              <span className="module-visual-line line-b" />
              <span className="module-visual-line line-c" />
              <span className="module-visual-caption">OX / 0{activeModule + 1}</span>
            </div>
            <div className="module-detail-copy">
              <span className="module-detail-kicker">0{activeModule + 1} / {activeModuleItem.kicker}</span>
              <h3>{activeModuleItem.title}</h3>
              <p>{activeModuleItem.detail}</p>
              <div className="module-output-list">
                <span>WHAT THIS LAYER PRODUCES</span>
                {activeModuleItem.outputs.map((output) => <div key={output}><CheckCircle2 size={14} /><strong>{output}</strong></div>)}
              </div>
            </div>
          </div>
          <div className="module-experience-foot"><span>ONE WORKSPACE</span><span className="module-foot-line" /><span>SHARED CONTEXT</span><span className="module-foot-line" /><span>TRACEABLE OUTCOMES</span></div>
        </div>
      </section>
  );
}
