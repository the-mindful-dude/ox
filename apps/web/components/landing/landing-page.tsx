import Link from "next/link";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BellRing,
  Check, CheckCircle2, ChevronDown, Clock3, GitBranch, Layers3, LockKeyhole,
  RadioTower, Search, ShieldCheck, Sparkles, Workflow, Zap,
} from "lucide-react";
import "./landing.css";

const capabilities = [
  { number: "01", icon: RadioTower, title: "Observe the world around your work", copy: "Watch selected sources, services and events. OX turns relevant changes into structured signals instead of another stream of noise." },
  { number: "02", icon: Search, title: "Understand before moving", copy: "Bring evidence, workspace context and previous outcomes together. Agents investigate within the boundaries your team defines." },
  { number: "03", icon: Workflow, title: "Coordinate the next action", copy: "Move work through durable steps, tools and integrations. Keep people in the loop wherever a decision or approval is required." },
  { number: "04", icon: ShieldCheck, title: "Verify what actually happened", copy: "Retain run history, checkpoints, decisions and outcomes. An attempted action is never presented as a verified result." },
];

const applications = [
  { number: "01", code: "INTELLIGENCE", icon: Search, eyebrow: "Research & intelligence", title: "Know what changed. Understand why it matters.", copy: "Monitor publications, competitors and selected sources. Keep evidence attached to findings and turn meaningful developments into useful, reviewable briefs.", tags: ["Source monitoring", "Evidence", "Briefings"] },
  { number: "02", code: "OPERATIONS", icon: Activity, eyebrow: "Service & operations", title: "Catch the signal. Coordinate the response.", copy: "Watch service health and operational conditions. Route incidents, gather context, coordinate follow-through and make recovery visible.", tags: ["Health checks", "Incidents", "Runbooks"] },
  { number: "03", code: "COMMUNICATIONS", icon: Layers3, eyebrow: "Brand & communications", title: "Make every response deliberate.", copy: "Bring brand context and research into content workflows. Prepare platform-aware drafts, preserve revisions and route consequential publishing through review.", tags: ["Brand context", "Content", "Approval"] },
];

const principles = [
  { icon: LockKeyhole, title: "Authority is explicit", copy: "Workspace roles, server-side permissions and action policies determine what an agent can access or execute." },
  { icon: CheckCircle2, title: "People remain accountable", copy: "Approval requirements are enforced by the application, bound to the exact work being authorized." },
  { icon: GitBranch, title: "Execution stays inspectable", copy: "Signals, runs, steps, attempts and outcomes retain durable history for operators to understand." },
];

const modules = [
  { icon: RadioTower, title: "Signals", copy: "Schedules, webhooks, monitors and events." },
  { icon: Sparkles, title: "Agents", copy: "Bounded reasoning with workspace context." },
  { icon: Workflow, title: "Automations", copy: "Versioned workflows that keep moving." },
  { icon: ShieldCheck, title: "Governance", copy: "Permissions, approvals and audit history." },
];

export function LandingPage() {
  return (
    <main className="ox-landing" id="top">
      <div className="landing-grain" aria-hidden="true" />
      <header className="landing-header">
        <Link className="landing-brand" href="/" aria-label="OX home">
          <span className="landing-brand-symbol" aria-hidden="true"><span /></span>
          <span>ox<span className="brand-period">.</span></span>
        </Link>

        <nav className="landing-nav" aria-label="Main navigation">
          <details className="nav-group">
            <summary>Platform <ChevronDown size={13} /></summary>
            <div className="nav-dropdown">
              <a href="#platform"><span className="nav-drop-icon"><Layers3 size={15} /></span><span><strong>Platform overview</strong><small>One operating layer, connected.</small></span></a>
              <a href="#how-it-works"><span className="nav-drop-icon"><Workflow size={15} /></span><span><strong>How it works</strong><small>From signal to verified outcome.</small></span></a>
              <a href="#capabilities"><span className="nav-drop-icon"><Zap size={15} /></span><span><strong>Core capabilities</strong><small>Observe, understand, coordinate.</small></span></a>
            </div>
          </details>
          <details className="nav-group">
            <summary>Solutions <ChevronDown size={13} /></summary>
            <div className="nav-dropdown">
              <a href="#applications"><span className="nav-drop-icon"><Search size={15} /></span><span><strong>Research & intelligence</strong><small>Monitor change with evidence.</small></span></a>
              <a href="#applications"><span className="nav-drop-icon"><Activity size={15} /></span><span><strong>Service operations</strong><small>Detect, coordinate, resolve.</small></span></a>
              <a href="#applications"><span className="nav-drop-icon"><Layers3 size={15} /></span><span><strong>Brand & communications</strong><small>Prepare work with oversight.</small></span></a>
            </div>
          </details>
          <details className="nav-group nav-group-resources">
            <summary>Explore <ChevronDown size={13} /></summary>
            <div className="nav-dropdown">
              <a href="#how-it-works"><span className="nav-drop-icon"><Workflow size={15} /></span><span><strong>Operating model</strong><small>Follow work from signal to outcome.</small></span></a>
              <a href="#modules-title"><span className="nav-drop-icon"><Layers3 size={15} /></span><span><strong>Platform architecture</strong><small>See how the system fits together.</small></span></a>
              <a href="#principles"><span className="nav-drop-icon"><ShieldCheck size={15} /></span><span><strong>Trust & governance</strong><small>Permissions, approvals and evidence.</small></span></a>
            </div>
          </details>
          <a className="nav-direct" href="#principles">Trust & control</a>
          <a className="nav-direct" href="#about">About OX</a>
        </nav>

        <div className="landing-header-actions">
          <Link className="landing-signin" href="/sign-in">Sign in</Link>
          <Link className="landing-header-cta" href="/sign-in">Get started <ArrowUpRight size={14} /></Link>
        </div>
      </header>

      <section className="landing-hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <div className="landing-eyebrow"><span className="eyebrow-pulse" /> THE OPERATING LAYER FOR CONTINUOUS WORK</div>
          <h1 id="hero-title">Make room for<br />the work that<br /><em>moves everything.</em></h1>
          <p className="hero-description">OX is an agentic operations platform that connects signals, context, people and governed workflows—so important work keeps moving long after the conversation ends.</p>
          <div className="hero-actions">
            <Link className="button-primary" href="/sign-in">Enter your workspace <ArrowUpRight size={16} /></Link>
            <a className="button-secondary" href="#platform">Discover OX <ArrowDownRight size={15} /></a>
          </div>
          <div className="hero-assurance">
            <span><ShieldCheck size={14} /> Human oversight, built in</span>
            <i />
            <span>Durable by design</span>
            <i />
            <span>Workspace-first</span>
          </div>
          <div className="hero-index"><span>01</span><span className="hero-index-line" /><span>THE BIGGER PICTURE</span></div>
        </div>

        <div className="product-stage" aria-label="Illustrative OX workspace preview">
          <div className="stage-orbit stage-orbit-one" aria-hidden="true" />
          <div className="stage-orbit stage-orbit-two" aria-hidden="true" />
          <div className="stage-caption"><span>OX / LIVE OPERATIONS VIEW</span><span>INTERFACE PREVIEW · ILLUSTRATIVE DATA</span></div>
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
                  <div><span>Signals observed</span><strong>18</strong><small><i /> Across monitored sources</small></div>
                  <div><span>Runs completed</span><strong>06</strong><small><Check size={11} /> Last 24 hours</small></div>
                  <div className="stat-attention"><span>Awaiting decision</span><strong>02</strong><small><BellRing size={11} /> Human review</small></div>
                </div>
                <div className="window-content-grid">
                  <section className="activity-panel">
                    <div className="panel-heading"><strong>Execution activity</strong><span>Run history <ArrowRight size={11} /></span></div>
                    <div className="activity-row"><span className="activity-icon violet"><RadioTower size={13} /></span><div><strong>Research source changed</strong><small>Evidence matched a saved topic</small></div><span className="activity-time">4m</span></div>
                    <div className="activity-row"><span className="activity-icon green"><CheckCircle2 size={13} /></span><div><strong>Service check verified</strong><small>HTTP monitor · Production API</small></div><span className="activity-time">18m</span></div>
                    <div className="activity-row"><span className="activity-icon amber"><GitBranch size={13} /></span><div><strong>Workflow ready for review</strong><small>Weekly operations briefing</small></div><span className="activity-time">32m</span></div>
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
          <div className="stage-floating-card stage-card-a"><span className="float-icon"><RadioTower size={14} /></span><span><strong>Signal received</strong><small>Source change detected</small></span><i /></div>
          <div className="stage-floating-card stage-card-b"><span className="float-icon float-icon-green"><CheckCircle2 size={14} /></span><span><strong>Outcome recorded</strong><small>Run completed · verified</small></span></div>
          <div className="stage-footnote"><span>01</span><span className="stage-footnote-rule" /><span>A clearer view of work in motion</span></div>
        </div>
      </section>

      <section className="landing-marquee" aria-label="OX operating model">
        <div className="marquee-track"><span>OBSERVE</span><i /> <span>UNDERSTAND</span><i /> <span>COORDINATE</span><i /> <span>VERIFY</span><i /> <span>OBSERVE</span><i /> <span>UNDERSTAND</span><i /> <span>COORDINATE</span><i /> <span>VERIFY</span><i /></div>
      </section>

      <section className="landing-positioning" id="platform">
        <div className="positioning-label"><span className="section-index">01 / THE OX APPROACH</span><span className="positioning-mark">O<span>.</span></span><span className="positioning-side-note">BUILT FOR THE<br />IN-BETWEEN</span></div>
        <div className="positioning-copy">
          <p className="positioning-intro">Most software waits for someone to open it.</p>
          <h2>OX works across<br /><em>the in-between.</em></h2>
          <p className="positioning-detail">The recurring checks. The quiet monitoring. The follow-through after a decision. OX gives these overlooked parts of running an organisation a shared operating system—with context, permissions and a durable record of what happened.</p>
          <div className="positioning-proof"><span><Check size={13} /> Not just another chat interface</span><span><Check size={13} /> Not an unrestricted autonomous agent</span></div>
        </div>
      </section>

      <section className="landing-how" id="how-it-works">
        <div className="how-intro"><span className="section-index">02 / HOW OX WORKS</span><h2>A connected loop.<br /><em>Not disconnected tools.</em></h2><p>OX turns incoming events and recurring responsibilities into work that can be understood, coordinated and verified.</p></div>
        <div className="how-flow">
          <article className="flow-step"><span className="flow-index">01</span><span className="flow-icon"><RadioTower size={19} /></span><div><h3>Signals arrive</h3><p>A schedule, webhook, monitor, integration event or person starts the work.</p></div><span className="flow-connector" /></article>
          <article className="flow-step"><span className="flow-index">02</span><span className="flow-icon"><Search size={19} /></span><div><h3>Context is assembled</h3><p>OX brings together workspace knowledge, source evidence and previous outcomes.</p></div><span className="flow-connector" /></article>
          <article className="flow-step"><span className="flow-index">03</span><span className="flow-icon"><Sparkles size={19} /></span><div><h3>Agents do bounded work</h3><p>Configured agents reason, prepare and use only the tools they are allowed to access.</p></div><span className="flow-connector" /></article>
          <article className="flow-step"><span className="flow-index">04</span><span className="flow-icon"><ShieldCheck size={19} /></span><div><h3>People decide where needed</h3><p>Approval gates keep consequential decisions with the people responsible for them.</p></div><span className="flow-connector" /></article>
          <article className="flow-step"><span className="flow-index">05</span><span className="flow-icon"><CheckCircle2 size={19} /></span><div><h3>Outcomes stay visible</h3><p>Runs, attempts, decisions and verified results remain available for inspection.</p></div></article>
        </div>
      </section>

      <section className="landing-capabilities" id="capabilities">
        <div className="section-heading">
          <div><span className="section-index">03 / CORE CAPABILITIES</span><h2>From first signal<br />to <em>verified outcome.</em></h2></div>
          <p>Not an assistant that leaves you with a list. A governed workflow that can carry work forward—and show you what it did.</p>
        </div>
        <div className="capability-list">
          {capabilities.map((item) => {
            const Icon = item.icon;
            return <article className="capability-row" key={item.number}><span className="capability-number">{item.number}</span><span className="capability-icon"><Icon size={19} strokeWidth={1.6} /></span><div className="capability-copy"><h3>{item.title}</h3><p>{item.copy}</p></div><ArrowUpRight className="capability-arrow" size={17} /></article>;
          })}
        </div>
      </section>

      <section className="landing-applications" id="applications">
        <div className="section-heading">
          <div><span className="section-index">04 / WHERE OX FITS</span><h2>One foundation.<br /><em>Many kinds of work.</em></h2></div>
          <p>Start with a single operational need. Extend into the connected workflows around it as your organisation grows.</p>
        </div>
        <div className="application-grid">
          {applications.map((item) => {
            const Icon = item.icon;
            return <article className="application-card" key={item.number}><div className="application-top"><span>{item.number} / 03 · {item.code}</span><Icon size={17} /></div><span className="application-eyebrow">{item.eyebrow}</span><h3>{item.title}</h3><p>{item.copy}</p><div className="application-tags">{item.tags.map((tag) => <span key={tag}>{tag}</span>)}</div></article>;
          })}
        </div>
        <p className="applications-note">OX is a horizontal platform. Each connector and external action is enabled only when its integration, permissions and operating policy are in place.</p>
      </section>

      <section className="landing-modules" aria-labelledby="modules-title">
        <div className="modules-heading"><span className="section-index">05 / ONE CONNECTED SYSTEM</span><h2 id="modules-title">Everything has<br /><em>a place.</em></h2><p>Separate responsibilities. Shared context. A consistent operating model.</p></div>
        <div className="module-grid">
          {modules.map((item, index) => {
            const Icon = item.icon;
            return <article className="module-card" key={item.title}><span className="module-index">0{index + 1}</span><span className="module-icon"><Icon size={19} /></span><h3>{item.title}</h3><p>{item.copy}</p><span className="module-card-glow" /></article>;
          })}
        </div>
      </section>

      <section className="landing-principles" id="principles">
        <div className="principles-heading"><span className="section-index">06 / TRUST & CONTROL</span><h2>More capability.<br /><em>Never less control.</em></h2><p>Automation should make an organisation more dependable, not harder to understand.</p></div>
        <div className="principle-list">
          {principles.map((item) => {
            const Icon = item.icon;
            return <div key={item.title}><span className="principle-icon"><Icon size={17} /></span><div><strong>{item.title}</strong><p>{item.copy}</p></div></div>;
          })}
        </div>
      </section>

      <section className="landing-cta" id="about">
        <div className="cta-ambient" aria-hidden="true" />
        <span className="section-index">07 / THE NEXT STEP</span>
        <h2>Let the important work<br />keep <em>moving.</em></h2>
        <p>Bring your signals, your context and your standards. OX gives them a place to work together.</p>
        <Link className="button-primary" href="/sign-in">Open OX <ArrowUpRight size={16} /></Link>
        <span className="cta-assurance"><ShieldCheck size={13} /> Secure sign-in with GitHub</span>
      </section>

      <footer className="landing-footer">
        <Link className="landing-brand" href="/"><span className="landing-brand-symbol" aria-hidden="true"><span /></span><span>ox<span className="brand-period">.</span></span></Link>
        <span className="footer-tagline">An operating layer for work that keeps moving.</span>
        <div className="footer-links"><a href="#top">Back to top <ArrowUpRight size={13} /></a><span>© 2026 OX</span></div>
      </footer>
    </main>
  );
}
