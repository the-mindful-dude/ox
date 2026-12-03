import { and, desc, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { workspaceMembers, workspaces } from "@/lib/db/schema";

export const ACTIVE_WORKSPACE_COOKIE = "ox-workspace";

export function normalizeWorkspaceName(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\\s+/g, " ") : "";
}

export function createWorkspaceSlug(name: string, suffix: string) {
  const base = name.toLowerCase()
    .normalize("NFKD")
    .replace(/[\\u0300-\\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "workspace";
  return base + "-" + suffix;
}

export async function ensurePersonalWorkspace(userId: string) {
  const db = getDb();
  const cookieStore = await cookies();
  const selectedSlug = cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value;

  if (selectedSlug) {
    const [selected] = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        role: workspaceMembers.role,
        timezone: workspaces.timezone,
        isPersonal: workspaces.isPersonal,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(and(eq(workspaceMembers.userId, userId), eq(workspaces.slug, selectedSlug)))
      .limit(1);
    if (selected) return selected;
  }

  const existingMembership = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
      timezone: workspaces.timezone,
      isPersonal: workspaces.isPersonal,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaces.isPersonal, true)))
    .limit(1);

  if (existingMembership[0]) return existingMembership[0];

  const slug = "workspace-" + crypto.randomUUID().slice(0, 12);
  await db
    .insert(workspaces)
    .values({ name: "My workspace", slug, ownerUserId: userId, isPersonal: true })
    .onConflictDoNothing({
      target: workspaces.ownerUserId,
      where: eq(workspaces.isPersonal, true),
    });

  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.ownerUserId, userId), eq(workspaces.isPersonal, true)))
    .limit(1);

  if (!workspace) throw new Error("Unable to initialize the personal workspace.");

  await db.insert(workspaceMembers)
    .values({ workspaceId: workspace.id, userId, role: "owner" })
    .onConflictDoNothing();

  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    role: "owner" as const,
    timezone: workspace.timezone,
    isPersonal: true,
  };
}

export async function getWorkspacesForUser(userId: string) {
  const db = getDb();
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
      isPersonal: workspaces.isPersonal,
      timezone: workspaces.timezone,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(desc(workspaces.isPersonal), workspaces.name);
}

export async function getWorkspaceForUser(userId: string, workspaceId?: number) {
  const db = getDb();
  const cookieStore = await cookies();
  const selectedSlug = cookieStore.get(ACTIVE_WORKSPACE_COOKIE)?.value;
  const query = db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
      timezone: workspaces.timezone,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(workspaceId
      ? and(eq(workspaceMembers.userId, userId), eq(workspaces.id, workspaceId))
      : selectedSlug
        ? and(eq(workspaceMembers.userId, userId), eq(workspaces.slug, selectedSlug))
        : eq(workspaceMembers.userId, userId))
    .limit(1);

  const [workspace] = await query;
  return workspace ?? null;
}
