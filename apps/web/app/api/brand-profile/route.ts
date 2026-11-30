import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, brandProfiles, workspaces } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [profile] = await getDb().select({
    id: brandProfiles.id, name: brandProfiles.name, description: brandProfiles.description,
    niche: brandProfiles.niche, audience: brandProfiles.audience, voice: brandProfiles.voice,
    contentPillars: brandProfiles.contentPillars, prohibitedTopics: brandProfiles.prohibitedTopics,
    styleGuide: brandProfiles.styleGuide, version: brandProfiles.version, updatedAt: brandProfiles.updatedAt,
  }).from(brandProfiles)
    .where(and(eq(brandProfiles.workspaceId, workspace.id), eq(brandProfiles.isDefault, true)))
    .orderBy(desc(brandProfiles.updatedAt))
    .limit(1);
  return NextResponse.json({ profile: profile ?? null });
}

function parseList(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const values: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const normalized = item.trim();
    if (!normalized) continue;
    if (normalized.length > maxLength) return null;
    values.push(normalized);
  }
  return [...new Set(values)];
}

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A brand profile object is required." }, { status: 400 });
  const input = payload as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const niche = typeof input.niche === "string" ? input.niche.trim() : "";
  const audience = typeof input.audience === "string" ? input.audience.trim() : "";
  const styleGuide = typeof input.styleGuide === "string" ? input.styleGuide.trim() : "";
  const voice = parseList(input.voice, 8, 60);
  const contentPillars = parseList(input.contentPillars, 12, 100);
  const prohibitedTopics = parseList(input.prohibitedTopics, 30, 100);
  const expectedVersion = input.expectedVersion === undefined ? 0 : Number(input.expectedVersion);

  if (name.length < 2 || name.length > 80) return NextResponse.json({ error: "Brand name must be between 2 and 80 characters." }, { status: 400 });
  if (description.length > 2000 || niche.length > 120 || audience.length > 1200 || styleGuide.length > 5000) {
    return NextResponse.json({ error: "One or more brand profile fields exceed their allowed length." }, { status: 400 });
  }
  if (!voice || !contentPillars || !prohibitedTopics) return NextResponse.json({ error: "Invalid brand voice, content pillars or prohibited topics." }, { status: 400 });
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return NextResponse.json({ error: "Invalid profile version." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot edit the brand profile." }, { status: 403 });
  }

  const result = await getDb().transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspace.id)).for("update");
    const [current] = await tx.select({
      id: brandProfiles.id, version: brandProfiles.version,
    }).from(brandProfiles)
      .where(and(eq(brandProfiles.workspaceId, workspace.id), eq(brandProfiles.isDefault, true)))
      .for("update")
      .limit(1);

    if (current && current.version !== expectedVersion) {
      return { kind: "conflict" as const, currentVersion: current.version };
    }
    if (!current && expectedVersion !== 0) return { kind: "conflict" as const, currentVersion: 0 };

    const values = { name, description, niche, audience, voice, contentPillars, prohibitedTopics, styleGuide, updatedAt: new Date() };
    let profile: typeof brandProfiles.$inferSelect | undefined;
    if (current) {
      [profile] = await tx.update(brandProfiles).set({ ...values, version: current.version + 1 })
        .where(and(eq(brandProfiles.id, current.id), eq(brandProfiles.workspaceId, workspace.id), eq(brandProfiles.version, current.version)))
        .returning();
    } else {
      [profile] = await tx.insert(brandProfiles).values({
        workspaceId: workspace.id, ...values, version: 1, isDefault: true,
      }).returning();
    }
    if (!profile) return { kind: "conflict" as const, currentVersion: current?.version ?? 0 };

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: current ? "brand_profile.updated" : "brand_profile.created",
      entityType: "brand_profile", entityId: String(profile.id),
      summary: current ? "Brand profile updated" : "Brand profile created",
      metadata: { version: profile.version },
    });
    return { kind: "saved" as const, profile };
  });

  if (result.kind === "conflict") return NextResponse.json({ error: "Brand profile changed since it was loaded. Reload before saving.", currentVersion: result.currentVersion }, { status: 409 });
  return NextResponse.json({ profile: result.profile });
}
