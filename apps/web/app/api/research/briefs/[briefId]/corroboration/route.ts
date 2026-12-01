import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { researchBriefAnalyses, researchBriefs } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { analyzeFindingCorroboration } from "@/lib/research/evidence-corroboration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SnapshotSource = { evidenceId?: unknown; url?: unknown };
type SavedCitation = { evidenceId?: unknown; stance?: unknown };
type SavedFinding = { claim?: unknown; assessment?: unknown; citations?: unknown };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function GET(_request: Request, context: { params: Promise<{ briefId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { briefId: rawId } = await context.params;
  const briefId = Number(rawId);
  if (!Number.isSafeInteger(briefId) || briefId <= 0) {
    return NextResponse.json({ error: "Invalid brief ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [brief] = await getDb().select({ id: researchBriefs.id })
    .from(researchBriefs)
    .where(and(eq(researchBriefs.id, briefId), eq(researchBriefs.workspaceId, workspace.id)))
    .limit(1);
  if (!brief) return NextResponse.json({ error: "Research brief not found." }, { status: 404 });

  const [analysis] = await getDb().select({
    id: researchBriefAnalyses.id,
    findings: researchBriefAnalyses.findings,
    sourceSnapshot: researchBriefAnalyses.sourceSnapshot,
    createdAt: researchBriefAnalyses.createdAt,
  }).from(researchBriefAnalyses).where(and(
    eq(researchBriefAnalyses.briefId, briefId),
    eq(researchBriefAnalyses.workspaceId, workspace.id),
  )).orderBy(desc(researchBriefAnalyses.createdAt)).limit(1);

  if (!analysis) {
    return NextResponse.json({
      analysisId: null,
      findings: [],
      summary: { findingCount: 0, multipleHostSignals: 0, samePublisherSignals: 0 },
      note: "Generate a model-assisted synthesis before requesting claim-level citation coverage.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const sources = (Array.isArray(analysis.sourceSnapshot) ? analysis.sourceSnapshot : [])
    .map((value) => asRecord(value) as SnapshotSource | null)
    .filter((value): value is SnapshotSource => !!value)
    .flatMap((source) => typeof source.evidenceId === "number" && typeof source.url === "string"
      ? [{ evidenceId: source.evidenceId, url: source.url }]
      : []);

  const findings = (Array.isArray(analysis.findings) ? analysis.findings : [])
    .map((value) => asRecord(value) as SavedFinding | null)
    .filter((value): value is SavedFinding => !!value)
    .map((finding) => ({
      claim: typeof finding.claim === "string" ? finding.claim : "Unlabeled finding",
      assessment: typeof finding.assessment === "string" ? finding.assessment : "unknown",
      citations: (Array.isArray(finding.citations) ? finding.citations : [])
        .map((value) => asRecord(value) as SavedCitation | null)
        .filter((value): value is SavedCitation => !!value)
        .flatMap((citation) => typeof citation.evidenceId === "number"
          ? [{ evidenceId: citation.evidenceId, stance: typeof citation.stance === "string" ? citation.stance : undefined }]
          : []),
    }));

  const coverage = analyzeFindingCorroboration(findings, sources);
  return NextResponse.json({
    analysisId: analysis.id,
    createdAt: analysis.createdAt,
    findings: coverage,
    summary: {
      findingCount: coverage.length,
      multipleHostSignals: coverage.filter((item) => item.signal === "multiple_hosts").length,
      samePublisherSignals: coverage.filter((item) => item.signal === "same_publisher").length,
      singleSourceFindings: coverage.filter((item) => item.signal === "single_source").length,
      uncitedFindings: coverage.filter((item) => item.signal === "no_citations").length,
    },
    limitations: [
      "Publisher-host diversity is a descriptive signal only; it does not prove editorial or ownership independence.",
      "This endpoint evaluates citation coverage in the saved synthesis snapshot, not whether cited sources independently establish the claim.",
      "Repeated URLs are normalized exact matches; paraphrased syndication and shared upstream reporting are not detected.",
    ],
  }, { headers: { "Cache-Control": "private, no-store" } });
}
