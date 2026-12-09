"use client";

import Link from "next/link";
import {
  Activity, ArrowRight, ArrowUpRight, BellRing, Check, CheckCircle2,
  CircleDot, Clock3, GitBranch, LockKeyhole, RadioTower, ShieldCheck,
  Workflow, Zap,
} from "lucide-react";
import "./landing.css";

const capabilities = [
  {
    number: "01",
    icon: RadioTower,
    title: "Notice the change.",
    copy: "Keep watch on the sources, systems and events that matter. OX brings meaningful changes into view without asking someone to check every hour.",
  },
  {
    number: "02",
    icon: Activity,
    title: "Understand the context.",
    copy: "Bring evidence, history and workspace knowledge together before a workflow moves. Decisions start with what is known, not a guess.",
  },
  {
    number: "03",
    icon: Workflow,
    title: "Carry it through.",
    copy: "Coordinate the next steps, request approval where needed and preserve a clear record from the first signal to the final outcome.",
  },
];

const applications = [
  {
    number: "01",
    eyebrow: "Research & intelligence",
    title: "Stay ahead of what is changing.",
    copy: "Monitor publications, competitors and selected sources. Keep the evidence, identify what matters and turn it into a brief your team can use.",
    detail: "Source monitoring · Evidence · Briefings",
  },
  {
    number: "02",
    eyebrow: "Service & operations",
    title: "Catch the issue. Close the loop.",
    copy: "Watch service health, route incidents and coordinate follow-through. Give recurring operational work a dependable path from detection to resolution.",
    detail: "Monitoring · Incidents · Runbooks",
  },
  {
    number: "03",
    eyebrow: "Brand & communications",
    title: "Make every response considered.",
    copy: "Follow relevant conversations, prepare useful responses and move content through a review process with clear ownership and approval.",
    detail: "Listening · Preparation · Approval",
  },
];

export function LandingPage() {
  return (
    <main className="ox-landing">
      <header className="landing-header">
        <Link className="landing-brand" href="/" aria-label="OX home">
          <span className="landing-brand-symbol" aria-hidden="true"><span /></span>
          <span>ox<span className="brand-period">.</span></span>
        </Link>
        <nav className="landing-nav" aria-label="Main navigation">
          <a href="#platform">Platform</a>
          <a href="#applications">Applications</a>
          <a href="#principles">Principles</a>
        </nav>
        <div className="landing-header-actions">
          <Link className="landing-signin" href="/sign-in">Sign in</Link>
          <Link className="landing-header-cta" href="/sign-in">Get started <ArrowUpRight size={15} /></Link>
        </div>
      </header>

      <section className="landing-hero" id="top">
        <div className="hero-copy">
          <div className="landing-eyebrow"><span className="eyebrow-rule" /> AN OPERATING LAYER FOR THE WORK THAT NEVER STOPS</div>
          <h1>The work behind<br />the work, <em>handled.</em></h1>
          <p className="hero-description">
            OX connects signals, context and governed workflows—so important work keeps moving between the moments that need your attention.
          </p>
          <div className="hero-actions">
            <Link className="button-primary" href="/sign-in">Open your workspace <ArrowUpRight size={16} /></Link>
            <a className="button-secondary" href="#platform">Explore the platform <ArrowRight size={15} /></a>
          </div>
          <div className="hero-assurance">
            <span><ShieldCheck size={14} /> Human oversight built in</span>
            <span className="assurance-divider" />
            <span>One connected operating layer</span>
          </div>
        </div>

        <div className="product-stage" aria-label="Illustrative OX workspace interface">
          <div className="stage-caption"><span>OX / WORKSPACE</span><span>PRODUCT PREVIEW · ILLUSTRATIVE DATA</span></div>
          <div className="product-window">
            <div className="window-topbar">
              <div className="window-brand"><span className="mini-mark">o</span><strong>ox</strong><span className="window-separator">/</span><span>Northstar workspace</span></div>
              <div className="window-top-actions"><span className="window-status"><i /> All systems normal</span><span className="window-avatar">N</span></div>
            </div>
            <div className="window-body">
              <aside className="window-sidebar">
                <span className="sidebar-label">WORKSPACE</span>
                <span className="sidebar-item active"><Activity size={13} /> Overview</span>
                <span className="sidebar-item"><Workflow size={13} /> Automations</span>
                <span className="sidebar-item"><RadioTower size={13} /> Monitors</span>
                <span className="sidebar-item"><CheckCircle2 size={13} /> Approvals <b>2</b></span>
                <div className="sidebar-bottom"><span className="sidebar-label">CONTROL</span><span className="sidebar-item"><LockKeyhole size={13} /> Policies</span></div>
              </aside>
              <div className="window-main">
                <div className="window-greeting"><div><span className="window-kicker">MONDAY / OPERATIONS</span><h2>Good morning.</h2><p>Here is what needs your attention.</p></div><span className="window-date">Workspace overview <ArrowUpRight size={12} /></span></div>
                <div className="overview-stats">
                  <div><span>Signals reviewed</span><strong>18</strong><small><i /> Across monitored sources</small></div>
                  <div><span>Workflows completed</span><strong>06</strong><small><Check size={11} /> Last 24 hours</small></div>
                  <div className="stat-attention"><span>Awaiting review</span><strong>02</strong><small><BellRing size={11} /> Requires a decision</small></div>
                </div>
                <div className="window-content-grid">
                  <section className="activity-panel">
                    <div className="panel-heading"><strong>Recent activity</strong><span>View history <ArrowRight size={11} /></span></div>
                    <div className="activity-row"><span className="activity-icon violet"><RadioTower size={13} /></span><div><strong>Research source updated</strong><small>New evidence matched a saved topic</small></div><span className="activity-time">4m</span></div>
                    <div className="activity-row"><span className="activity-icon green"><CheckCircle2 size={13} /></span><div><strong>Service check completed</strong><small>HTTP monitor · Production API</small></div><span className="activity-time">18m</span></div>
                    <div className="activity-row"><span className="activity-icon amber"><GitBranch size={13} /></span><div><strong>Workflow prepared for review</strong><small>Weekly operations briefing</small></div><span className="activity-time">32m</span></div>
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
          <div className="stage-footnote"><span>01</span><span className="stage-footnote-rule" /><span>A clearer view of work in motion</span></div>
        </div>
      </section>

      <section className="landing-positioning" id="platform">
        <div className="positioning-label"><span className="section-index">THE OX APPROACH</span><span className="positioning-mark">O<span>.</span></span></div>
        <div className="positioning-copy">
          <p className="positioning-intro">Most software waits for someone to open it.</p>
          <h2>OX works across<br /><em>the in-between.</em></h2>
          <p className="positioning-detail">
            The recurring checks. The quiet monitoring. The follow-through after a decision. OX gives these overlooked parts of running an organisation a shared system—with context, permissions and a record of what happened.
          </p>
        </div>
      </section>

      <section className="landing-capabilities">
        <div className="section-heading">
          <div><span className="section-index">A CONNECTED METHOD / 01—03</span><h2>From first signal<br />to <em>verified outcome.</em></h2></div>
          <p>Not another assistant that leaves you with a list. A governed workflow that can carry work forward—and show you what it did.</p>
        </div>
        <div className="capability-list">
          {capabilities.map((item) => {
            const Icon = item.icon;
            return (
              <article className="capability-row" key={item.number}>
                <span className="capability-number">{item.number}</span>
                <span className="capability-icon"><Icon size={19} strokeWidth={1.6} /></span>
                <div className="capability-copy"><h3>{item.title}</h3><p>{item.copy}</p></div>
                <ArrowUpRight className="capability-arrow" size={17} />
              </article>
            );
          })}
        </div>
      </section>

      <section className="landing-applications" id="applications">
        <div className="section-heading">
          <div><span className="section-index">ONE FOUNDATION / MANY APPLICATIONS</span><h2>Built around the work<br />that <em>keeps coming.</em></h2></div>
          <p>Start with a single operational need. Extend into the connected workflows around it as your organisation grows.</p>
        </div>
        <div className="application-grid">
          {applications.map((item) => (
            <article className="application-card" key={item.number}>
              <div className="application-top"><span>{item.number} / 03</span><ArrowUpRight size={16} /></div>
              <span className="application-eyebrow">{item.eyebrow}</span>
              <h3>{item.title}</h3>
              <p>{item.copy}</p>
              <div className="application-detail">{item.detail}</div>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-principles" id="principles">
        <div className="principles-heading"><span className="section-index">THE STANDARD</span><h2>More capability.<br /><em>Not less control.</em></h2><p>Automation should make an organisation more dependable, not harder to understand.</p></div>
        <div className="principle-list">
          <div><span className="principle-icon"><LockKeyhole size={17} /></span><div><strong>Permission before action</strong><p>Workspace roles and explicit policies define what a workflow can do. A model never grants itself authority.</p></div></div>
          <div><span className="principle-icon"><ShieldCheck size={17} /></span><div><strong>People stay accountable</strong><p>Consequential actions can require approval, with decisions recorded against the work they authorize.</p></div></div>
          <div><span className="principle-icon"><GitBranch size={17} /></span><div><strong>A record you can inspect</strong><p>Signals, workflow runs and outcomes retain their history, so teams can understand what happened and why.</p></div></div>
        </div>
      </section>

      <section className="landing-cta">
        <div className="cta-rule" />
        <span className="section-index">MAKE ROOM FOR THE WORK THAT MATTERS</span>
        <h2>Let the important work<br />keep <em>moving.</em></h2>
        <p>Bring your signals, your context and your standards. OX gives them a place to work together.</p>
        <Link className="button-primary" href="/sign-in">Enter OX <ArrowUpRight size={16} /></Link>
        <span className="cta-assurance"><ShieldCheck size={13} /> Secure sign-in with GitHub</span>
      </section>

      <footer className="landing-footer">
        <Link className="landing-brand" href="/"><span className="landing-brand-symbol" aria-hidden="true"><span /></span><span>ox<span className="brand-period">.</span></span></Link>
        <span>Agentic operations, thoughtfully connected.</span>
        <div><a href="#top">Back to top <ArrowUpRight size={13} /></a><span>© 2026 OX</span></div>
      </footer>
    </main>
  );
}
