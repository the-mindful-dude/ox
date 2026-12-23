"use client";

import { useEffect } from "react";

const revealSelectors = [
  ".landing-marquee",
  ".landing-positioning",
  ".landing-how",
  ".landing-capabilities",
  ".landing-applications",
  ".landing-modules",
  ".landing-principles",
  ".landing-cta",
  ".landing-footer",
  ".positioning-label",
  ".positioning-copy",
  ".how-intro",
  ".flow-step",
  ".section-heading > *",
  ".capability-row",
  ".application-card",
  ".modules-heading",
  ".module-experience",
  ".principles-heading",
  ".principle-list > div",
  ".landing-cta > :not(.cta-ambient)",
] as const;

/**
 * Trigger section reveals on actual viewport entry, then keep them visible.
 * This avoids view-timeline progress animations beginning while content is
 * still outside the visible viewport.
 */
export function LandingMotion() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".ox-landing");
    if (!root) return;

    const targets = Array.from(new Set(
      revealSelectors.flatMap((selector) => Array.from(root.querySelectorAll<HTMLElement>(selector))),
    ));
    if (!targets.length) return;

    targets.forEach((target) => target.setAttribute("data-motion-reveal", ""));
    if (!("IntersectionObserver" in window)) {
      targets.forEach((target) => target.classList.add("is-in-view"));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in-view");
        observer.unobserve(entry.target);
      }
    }, { threshold: 0.12, rootMargin: "0px 0px -7% 0px" });

    targets.forEach((target) => observer.observe(target));
    root.classList.add("landing-motion-ready");

    return () => {
      observer.disconnect();
      root.classList.remove("landing-motion-ready");
    };
  }, []);

  return null;
}
