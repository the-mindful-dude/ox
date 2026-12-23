"use client";

import { useEffect } from "react";

export const landingRevealSelectors = [
  ".marquee-track",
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
  ".landing-footer > *",
] as const;

/**
 * Reveal content after it enters the viewport without hiding structural
 * sections. Structural wrappers remain visible so a missed observer callback
 * can never make an entire page section disappear.
 */
export function LandingMotion() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".ox-landing");
    if (!root) return;

    const targets = Array.from(new Set(
      landingRevealSelectors.flatMap((selector) => Array.from(root.querySelectorAll<HTMLElement>(selector))),
    ));
    if (!targets.length) return;

    targets.forEach((target) => target.setAttribute("data-motion-reveal", ""));
    if (!("IntersectionObserver" in window)) {
      targets.forEach((target) => target.classList.add("is-in-view"));
      return;
    }

    let fallbackTimer: number | undefined;
    let remaining = targets.length;
    let observer: IntersectionObserver;

    const reveal = (target: Element) => {
      const element = target as HTMLElement;
      if (element.classList.contains("is-in-view")) return;
      element.classList.add("is-in-view");
      observer.unobserve(element);
      remaining -= 1;
      if (remaining === 0 && fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
      }
    };

    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) reveal(entry.target);
      }
    }, { threshold: 0.01, rootMargin: "0px 0px -5% 0px" });

    targets.forEach((target) => observer.observe(target));
    root.classList.add("landing-motion-ready");

    // Defensive recovery for browsers/extensions that expose but fail to
    // deliver IntersectionObserver callbacks. Content must never stay hidden.
    fallbackTimer = window.setTimeout(() => {
      targets.forEach((target) => reveal(target));
    }, 2200);

    return () => {
      observer.disconnect();
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      root.classList.remove("landing-motion-ready");
    };
  }, []);

  return null;
}
