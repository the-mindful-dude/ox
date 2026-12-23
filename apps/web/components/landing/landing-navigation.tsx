"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Activity, ArrowUpRight, ChevronDown, Layers3, RadioTower, Search, ShieldCheck, Workflow, Zap } from "lucide-react";

export function LandingNavigation() {
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const dismissMenus = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest(".nav-group")) return;
      headerRef.current?.querySelectorAll<HTMLDetailsElement>(".nav-group[open]").forEach((menu) => { menu.open = false; });
    };
    document.addEventListener("pointerdown", dismissMenus);
    return () => document.removeEventListener("pointerdown", dismissMenus);
  }, []);

  return (
<header ref={headerRef} className="landing-header">
        <Link className="landing-brand" href="/" aria-label="OX home">
          <span className="landing-brand-symbol" aria-hidden="true"><span /></span>
          <span>ox<span className="brand-period">.</span></span>
        </Link>

        <nav className="landing-nav" aria-label="Main navigation">
          <details className="nav-group" onMouseEnter={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = true; }} onMouseLeave={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = false; }} onKeyDown={(event) => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector<HTMLElement>("summary")?.focus(); } }}>
            <summary>Platform <ChevronDown size={13} /></summary>
            <div className="nav-dropdown" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) { const menu = event.currentTarget.closest("details"); if (menu) menu.open = false; } }}>
              <a href="#platform"><span className="nav-drop-icon"><Layers3 size={15} /></span><span><strong>Platform overview</strong><small>One operating layer, connected.</small></span></a>
              <a href="#how-it-works"><span className="nav-drop-icon"><Workflow size={15} /></span><span><strong>How it works</strong><small>From signal to verified outcome.</small></span></a>
              <a href="#capabilities"><span className="nav-drop-icon"><Zap size={15} /></span><span><strong>Core capabilities</strong><small>Observe, understand, coordinate.</small></span></a>
            </div>
          </details>
          <details className="nav-group" onMouseEnter={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = true; }} onMouseLeave={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = false; }} onKeyDown={(event) => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector<HTMLElement>("summary")?.focus(); } }}>
            <summary>Solutions <ChevronDown size={13} /></summary>
            <div className="nav-dropdown" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) { const menu = event.currentTarget.closest("details"); if (menu) menu.open = false; } }}>
              <a href="#applications"><span className="nav-drop-icon"><Search size={15} /></span><span><strong>Research & intelligence</strong><small>Monitor change with evidence.</small></span></a>
              <a href="#applications"><span className="nav-drop-icon"><Activity size={15} /></span><span><strong>Service operations</strong><small>Detect, coordinate, resolve.</small></span></a>
              <a href="#applications"><span className="nav-drop-icon"><Layers3 size={15} /></span><span><strong>Brand & communications</strong><small>Prepare work with oversight.</small></span></a>
            </div>
          </details>
          <details className="nav-group nav-group-resources" onMouseEnter={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = true; }} onMouseLeave={(event) => { if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) event.currentTarget.open = false; }} onKeyDown={(event) => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector<HTMLElement>("summary")?.focus(); } }}>
            <summary>Explore <ChevronDown size={13} /></summary>
            <div className="nav-dropdown" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) { const menu = event.currentTarget.closest("details"); if (menu) menu.open = false; } }}>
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
  );
}
