import Link from "next/link";
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BellRing,
  Check, CheckCircle2, Clock3, GitBranch, Layers3, LockKeyhole,
  RadioTower, Search, ShieldCheck, Sparkles, Workflow, Zap,
} from "lucide-react";
import { LandingNavigation } from "./landing-navigation";
import { LandingHeroPreview } from "./landing-hero-preview";
import { LandingOperatingModel } from "./landing-operating-model";
import "./landing.css";

const capabilities = [
  { number: "01", icon: RadioTower, title: "Observe the world around your work", copy: "Watch selected sources, services and events. OX turns relevant changes into structured signals instead of another stream of noise." },
  { number: "02", icon: Search, title: "Understand before moving", copy: "Bring evidence, workspace context and previous outcomes together. Agents investigate within the boundaries your team defines." },
  { number: "03", icon: Workflow, title: "Coordinate the next action", copy: "Move work through durable steps, tools and integrations. Keep people in the loop wherever a decision or approval is required." },
  { number: "04", icon: ShieldCheck, title: "Verify what actually happened", copy: "Retain run history, checkpoints, decisions and outcomes. An attempted action is never presented as a verified result." },
];

const applications = [
  { number: "01", code: "INTELLIGENCE", icon: Search, eyebrow: "Research & intelligence", title: "Know what changed. Understand why it matters.", copy: "Monitor publications, competitors and selected sources. Keep evidence attached to findings and turn meaningful developments into useful, reviewable briefs.", tags: ["Source monitoring", "Evidence", "Briefings"] },
  { number: "02", code: "OPERATIONS", icon: Activity, eyebrow: "Service & operations", title: "Catch the signal. Coordinate the response.", copy: "Watch service health and operational conditions. Route incidents, gather context, coordinate follow through and make recovery visible.", tags: ["Health checks", "Incidents", "Runbooks"] },
  { number: "03", code: "COMMUNICATIONS", icon: Layers3, eyebrow: "Brand & communications", title: "Make every response deliberate.", copy: "Bring brand context and research into content workflows. Prepare drafts tailored to each platform, preserve revisions and route consequential publishing through review.", tags: ["Brand context", "Content", "Approval"] },
];

const principles = [
  { icon: LockKeyhole, title: "Authority is explicit", copy: "Workspace roles, enforced workspace permissions and action policies determine what an agent can access or execute." },
  { icon: CheckCircle2, title: "People remain accountable", copy: "Approval requirements are enforced by the application, bound to the exact work being authorized." },
  { icon: GitBranch, title: "Execution stays inspectable", copy: "Signals, runs, steps, attempts and outcomes retain durable history for operators to understand." },
];

export function LandingPage() {
  return (
    <main className="ox-landing" id="top">
      <div className="landing-grain" aria-hidden="true" />
      <LandingNavigation />

      <section className="landing-hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <div className="landing-eyebrow"><span className="eyebrow-pulse" /> THE OPERATING LAYER FOR CONTINUOUS WORK</div>
          <h1 id="hero-title">Make room for<br />the work that<br /><em>moves everything.</em></h1>
          <p className="hero-description">OX connects signals, context, people and governed workflows, giving important work a clear path from the first event to a verified outcome.</p>
          <div className="hero-actions">
            <Link className="button-primary" href="/sign-in">Enter your workspace <ArrowUpRight size={16} /></Link>
            <a className="button-secondary" href="#platform">Discover OX <ArrowDownRight size={15} /></a>
          </div>
          <div className="hero-assurance">
            <span><ShieldCheck size={14} /> Human oversight, built in</span>
            <i />
            <span>Durable by design</span>
            <i />
            <span>Built around your workspace</span>
          </div>
        </div>

        <LandingHeroPreview />
      </section>

      <section className="landing-marquee" aria-label="OX operating model">
        <div className="marquee-track"><span>OBSERVE</span><i /> <span>UNDERSTAND</span><i /> <span>COORDINATE</span><i /> <span>VERIFY</span><i /> <span>OBSERVE</span><i /> <span>UNDERSTAND</span><i /> <span>COORDINATE</span><i /> <span>VERIFY</span><i /></div>
      </section>

      <section className="landing-positioning" id="platform">
        <div className="positioning-label"><span className="positioning-mark">O<span>.</span></span></div>
        <div className="positioning-copy">
          <p className="positioning-intro">Most software waits for someone to open it.</p>
          <h2>OX works between<br /><em>the moments that matter.</em></h2>
          <p className="positioning-detail">The recurring checks. The quiet monitoring. The follow through after a decision. OX gives these overlooked parts of running an organisation a shared operating system with context, permissions and a durable record of what happened.</p>
          <div className="positioning-proof"><span><Check size={13} /> Not just another chat interface</span><span><Check size={13} /> Not an unrestricted autonomous agent</span></div>
        </div>
      </section>

      <section className="landing-how" id="how-it-works">
        <div className="how-intro"><h2>A connected loop.<br /><em>One clear operating model.</em></h2><p>OX turns incoming events and recurring responsibilities into work that can be understood, coordinated and verified.</p></div>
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
          <div><h2>From first signal<br />to <em>verified outcome.</em></h2></div>
          <p>A governed workflow carries work forward and shows what happened at every step.</p>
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
          <div><h2>One foundation.<br /><em>Many kinds of work.</em></h2></div>
          <p>Start with a single operational need. Extend into the connected workflows around it as your organisation grows.</p>
        </div>
        <div className="application-grid">
          {applications.map((item) => {
            const Icon = item.icon;
            return <article className="application-card" key={item.number}><span className="application-eyebrow"><Icon size={15} /> {item.eyebrow}</span><h3>{item.title}</h3><p>{item.copy}</p><div className="application-tags">{item.tags.map((tag) => <span key={tag}>{tag}</span>)}</div></article>;
          })}
        </div>
        <p className="applications-note">OX is a horizontal platform. Each connector and external action is enabled only when its integration, permissions and operating policy are in place.</p>
      </section>

      <LandingOperatingModel />

      <section className="landing-principles" id="principles">
        <div className="principles-heading"><h2>More capability.<br /><em>Never less control.</em></h2><p>Automation should make an organisation more dependable, not harder to understand.</p></div>
        <div className="principle-list">
          {principles.map((item) => {
            const Icon = item.icon;
            return <div key={item.title}><span className="principle-icon"><Icon size={17} /></span><div><strong>{item.title}</strong><p>{item.copy}</p></div></div>;
          })}
        </div>
      </section>

      <section className="landing-cta" id="about">
        <div className="cta-ambient" aria-hidden="true" />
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
