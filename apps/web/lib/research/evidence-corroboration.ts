export type CorroborationSource = {
  evidenceId: number;
  url: string;
};

export type CorroborationFinding = {
  claim: string;
  assessment: string;
  citations: Array<{ evidenceId: number; stance?: string }>;
};

function stripWww(hostname: string) {
  const host = hostname.toLowerCase();
  return host.startsWith("www.") ? host.slice(4) : host;
}

function hostOf(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? stripWww(url.hostname) : null;
  } catch {
    return null;
  }
}

function normalizedUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    url.hash = "";
    url.hostname = stripWww(url.hostname);
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Reports traceable citation coverage for each saved finding. Cross-host counts
 * are descriptive signals only and must never be presented as proof of source
 * independence, factual correctness, or causal corroboration.
 */
export function analyzeFindingCorroboration(
  findings: CorroborationFinding[],
  sources: CorroborationSource[],
) {
  const byId = new Map(sources.map((source) => [source.evidenceId, source]));
  return findings.map((finding, index) => {
    const citedIds = [...new Set(finding.citations.map((citation) => citation.evidenceId))];
    const citedSources = citedIds.flatMap((id) => {
      const source = byId.get(id);
      return source ? [{ ...source, host: hostOf(source.url), normalizedUrl: normalizedUrl(source.url) }] : [];
    });
    const hosts = [...new Set(citedSources.flatMap((source) => source.host ? [source.host] : []))];
    const urls = citedSources.flatMap((source) => source.normalizedUrl ? [source.normalizedUrl] : []);
    const duplicateUrl = new Set(urls).size < urls.length;
    const citationCount = finding.citations.length;
    const evidenceCount = citedSources.length;
    const hostCount = hosts.length;
    let signal: "no_citations" | "single_source" | "same_publisher" | "multiple_hosts" = "no_citations";
    if (evidenceCount === 1) signal = "single_source";
    else if (evidenceCount > 1 && hostCount <= 1) signal = "same_publisher";
    else if (hostCount > 1) signal = "multiple_hosts";
    return {
      findingIndex: index,
      claim: finding.claim,
      assessment: finding.assessment,
      citationCount,
      distinctEvidenceCount: evidenceCount,
      distinctPublisherHostCount: hostCount,
      publisherHosts: hosts,
      signal,
      containsRepeatedCanonicalUrl: duplicateUrl,
      note: signal === "multiple_hosts"
        ? "Citations span multiple publisher hosts. This is a discovery signal, not proof of independent ownership, editorial independence, or agreement."
        : signal === "same_publisher"
          ? "Multiple cited records resolve to the same publisher host; they may share editorial or ownership dependencies."
          : signal === "single_source"
            ? "This finding is cited to one retained evidence record."
            : "No resolvable retained evidence citations were found for this finding.",
    };
  });
}
