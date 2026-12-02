"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import {
  ArrowDown, ArrowRight, ArrowUpRight, Aperture, Check, Compass, Fingerprint,
  GitBranch, LockKeyhole, MoveUpRight, Orbit, Radio, ShieldCheck, Sparkles, Workflow,
} from "lucide-react";
import "./landing.css";

const capabilities = [
  { number: "01", icon: Radio, title: "Notice what changes", copy: "Watch the sources, systems and signals that matter. OX keeps the context warm, so important changes do not disappear between check-ins." },
  { number: "02", icon: Compass, title: "Understand the situation", copy: "Bring together evidence, history and workspace knowledge before deciding what deserves attention or action." },
  { number: "03", icon: Workflow, title: "Move work forward", copy: "Turn a signal into a sequence of useful steps: prepare, coordinate, ask, act and verify—with clear boundaries at every step." },
];

const useCases = [
  { label: "Brand & communications", title: "Keep your presence thoughtful.", copy: "Follow conversations, understand emerging topics, prepare a considered response and move approved content through its publishing workflow.", tag: "Social operations", tone: "lilac" },
  { label: "Research & intelligence", title: "Know when the picture changes.", copy: "Track publications, competitors and chosen sources. Surface the signal, preserve the evidence and turn findings into a brief your team can use.", tag: "Continuous intelligence", tone: "sand" },
  { label: "Business operations", title: "Close the loop on the everyday.", copy: "Notice a service issue, route a customer concern, prepare a report or follow up on a task—without relying on someone to remember every next step.", tag: "Operational workflows", tone: "mint" },
];

export function LandingPage() {
  const pageRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const root = pageRef.current;
    if (!root) return;
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const bounds = root.getBoundingClientRect();
        const scroll = Math.max(0, Math.min(1, -bounds.top / Math.max(1, root.scrollHeight - window.innerHeight)));
        root.style.setProperty("--scroll-progress", String(scroll));
        root.style.setProperty("--scroll-percent", (scroll * 100) + "%");
        root.style.setProperty("--pointer-x", (((pointerX / Math.max(1, window.innerWidth)) - 0.5) * 12) + "%");
        root.style.setProperty("--cursor-x", pointerX + "px");
        root.style.setProperty("--cursor-y", pointerY + "px");
        root.style.setProperty("--scroll-shift", (scroll * 23) + "%");
        root.style.setProperty("--scroll-shift-px", (scroll * -90) + "px");
      });
    };
    const move = (event: PointerEvent) => {
      pointerX = event.clientX;
      pointerY = event.clientY;
      update();
    };
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });
    root.querySelectorAll("[data-reveal]").forEach((element) => observer.observe(element));
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("pointermove", move, { passive: true });
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", update);
      window.removeEventListener("pointermove", move);
    };
  }, []);

  return (
    <main className="ox-landing" ref={pageRef}>
      <div className="landing-atmosphere" aria-hidden="true"><div className="atmosphere-grain" /><div className="atmosphere-orbit orbit-one" /><div className="atmosphere-orbit orbit-two" /><div className="atmosphere-glow" /></div>
      <div className="landing-progress" aria-hidden="true" />
      <header className="landing-header">
        <Link className="landing-brand" href="/" aria-label="OX home"><span className="landing-brand-mark"><span /></span><span>ox<span className="brand-period">.</span></span></Link>
        <nav className="landing-nav" aria-label="Main navigation">
          <a href="#approach">Approach</a><a href="#capabilities">Capabilities</a><a href="#applications">Applications</a>
        </nav>
        <div className="landing-header-actions"><Link className="landing-signin" href="/sign-in">Sign in</Link><Link className="landing-header-cta" href="/sign-in">Get started <ArrowUpRight size={14} /></Link></div>
      </header>

      <section className="landing-hero" id="top">
        <div className="hero-copy">
          <div className="landing-overline"><span className="overline-pulse" /> A new way to keep work in motion</div>
          <h1>Work doesn't<br />have to <em>wait</em><br />for you.</h1>
          <p className="hero-description">OX is an agentic operations platform that watches what matters, understands what is changing and carries the right work forward—with the judgement, context and control your team expects.</p>
          <div className="hero-actions"><Link className="button-primary" href="/sign-in">Enter your workspace <ArrowUpRight size={16} /></Link><a className="button-secondary" href="#approach">Discover the approach <ArrowDown size={15} /></a></div>
          <div className="hero-footnote"><span><ShieldCheck size={13} /> Human control, built in</span><i /> <span>One platform. Many ways to work.</span></div>
        </div>

        <div className="hero-art" aria-label="Illustration of OX coordinating signals and background work">
          <div className="hero-art-label"><span>OX / OPERATIONS FIELD</span><span>01 — 03</span></div>
          <div className="field-grid" />
          <div className="field-ring ring-large" /><div className="field-ring ring-small" />
          <div className="field-node node-a"><span className="node-icon"><Radio size={16} /></span><span><small>INCOMING SIGNAL</small><strong>Source changed</strong></span><b /></div>
          <div className="field-node node-b"><span className="node-icon"><Compass size={16} /></span><span><small>CONTEXT ASSEMBLED</small><strong>Evidence reviewed</strong></span><b /></div>
          <div className="field-node node-c"><span className="node-icon"><Workflow size={16} /></span><span><small>WORKFLOW IN MOTION</small><strong>Next step prepared</strong></span><b /></div>
          <div className="field-core"><div className="core-aura" /><div className="core-mark"><span>o</span></div><strong>OX</strong><small>OPERATIONS, IN MOTION</small></div>
          <div className="field-caption"><span className="caption-line" /> <span>Observe <b>·</b> Understand <b>·</b> Act</span></div>
          <div className="hero-art-note"><Sparkles size={13} /> Work continues. Oversight stays with you.</div>
        </div>
        <div className="hero-index"><span>01</span><span className="index-rule" /><span>THE OPERATING MODEL</span></div>
      </section>

      <section className="landing-statement" id="approach">
        <div className="statement-aside" data-reveal><span className="section-index">A DIFFERENT KIND OF SOFTWARE</span><span className="aside-mark"><Orbit size={18} /></span></div>
        <div className="statement-main" data-reveal>
          <p className="statement-lead">Most tools help you do the work in front of you.</p>
          <h2>OX helps take care of<br /><span>the work between.</span></h2>
          <p className="statement-detail">The quiet monitoring. The recurring checks. The follow-through after a decision. The small but consequential actions that keep an organisation moving. OX brings those moments into one governed operating layer.</p>
        </div>
      </section>

      <section className="landing-capabilities" id="capabilities">
        <div className="section-heading" data-reveal><div><span className="section-index">THE OX METHOD / 01—03</span><h2>From signal<br />to <em>something done.</em></h2></div><p>Not another conversation that ends with a to-do list. A connected system that can move from awareness to verified outcome.</p></div>
        <div className="capability-grid">
          {capabilities.map((item) => { const Icon = item.icon; return <article className="capability-card" key={item.number} data-reveal><div className="capability-top"><span>{item.number}</span><Icon size={19} strokeWidth={1.5} /></div><h3>{item.title}</h3><p>{item.copy}</p><div className="capability-foot"><span className="capability-line" /><span>OX / {item.number}</span></div></article>; })}
        </div>
      </section>

      <section className="landing-interlude">
        <div className="interlude-visual" data-reveal><div className="interlude-orbit orbit-a" /><div className="interlude-orbit orbit-b" /><div className="interlude-center"><Aperture size={27} strokeWidth={1.2} /></div><span className="interlude-label label-a">TRIGGERS</span><span className="interlude-label label-b">CONTEXT</span><span className="interlude-label label-c">ACTIONS</span><span className="interlude-label label-d">OUTCOMES</span></div>
        <div className="interlude-copy" data-reveal><span className="section-index">ONE OPERATING LAYER</span><h2>Many disciplines.<br /><em>One coherent system.</em></h2><p>Social operations, research, customer workflows and business monitoring should not require separate islands of automation. OX gives them a shared foundation for signals, tools, policies and accountability.</p><a href="#applications" className="text-link">Explore what OX can do <ArrowRight size={15} /></a></div>
      </section>

      <section className="landing-applications" id="applications">
        <div className="section-heading" data-reveal><div><span className="section-index">WHERE IT CAN TAKE YOU</span><h2>Built for the work<br />that <em>keeps coming.</em></h2></div><p>Start with one important workflow. Expand into the connected operations around it.</p></div>
        <div className="application-list">
          {useCases.map((item, index) => <article className={"application-row " + item.tone} key={item.label} data-reveal><div className="application-number">0{index + 1}</div><div className="application-copy"><span>{item.label}</span><h3>{item.title}</h3><p>{item.copy}</p></div><div className="application-tag">{item.tag}<ArrowUpRight size={14} /></div><div className="application-orb" aria-hidden="true" /></article>)}
        </div>
      </section>

      <section className="landing-principles">
        <div className="principles-heading" data-reveal><span className="section-index">POWER WITH A POINT OF VIEW</span><h2>Capable by design.<br /><em>Careful by default.</em></h2></div>
        <div className="principles-grid">
          <div data-reveal><LockKeyhole size={18} /><strong>Permission before action</strong><p>Tools operate within explicit workspace and connector permissions. A model never grants itself authority.</p></div>
          <div data-reveal><Fingerprint size={18} /><strong>Accountability throughout</strong><p>Runs, decisions and consequential actions leave an operational history that can be inspected.</p></div>
          <div data-reveal><GitBranch size={18} /><strong>Human judgement, preserved</strong><p>Approvals and autonomy policies keep people in control of the actions that matter.</p></div>
        </div>
      </section>

      <section className="landing-cta" data-reveal>
        <div className="cta-ornament"><div /><div /><div /></div>
        <span className="section-index">THE NEXT STEP IS YOURS</span>
        <h2>Give important work<br />a way to <em>move forward.</em></h2>
        <p>Bring your signals, your context and your standards. Start shaping an operating system around the work that matters.</p>
        <Link className="button-primary" href="/sign-in">Enter OX <ArrowUpRight size={16} /></Link>
        <span className="cta-note"><Check size={13} /> Sign in securely with GitHub</span>
      </section>

      <footer className="landing-footer"><Link className="landing-brand" href="/"><span className="landing-brand-mark"><span /></span><span>ox<span className="brand-period">.</span></span></Link><span>Agentic operations, thoughtfully connected.</span><div><a href="#top">Back to top <MoveUpRight size={13} /></a><span>© 2026 OX</span></div></footer>
    </main>
  );
}
