import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
  bigserial,
  integer,
  primaryKey,
  customType,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, (table) => [index("session_user_id_idx").on(table.userId)]);

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("account_user_id_idx").on(table.userId),
  uniqueIndex("account_provider_account_unique").on(table.providerId, table.accountId),
]);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("verification_identifier_idx").on(table.identifier)]);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const workspaces = pgTable("workspaces", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  isPersonal: boolean("is_personal").notNull().default(true),
  timezone: text("timezone").notNull().default("UTC"),
  automationExecutionEnabled: boolean("automation_execution_enabled").notNull().default(true),
  automationExecutionUpdatedAt: timestamp("automation_execution_updated_at", { withTimezone: true }).notNull().defaultNow(),
  automationExecutionUpdatedBy: text("automation_execution_updated_by").references(() => user.id, { onDelete: "set null" }),
  automationExecutionReason: text("automation_execution_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspaces_personal_owner_unique").on(table.ownerUserId).where(sql`${table.isPersonal} = true`),
]);

export const workspaceMembers = pgTable("workspace_members", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["owner", "admin", "editor", "reviewer", "member"] }).notNull().default("member"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.userId] }),
  index("workspace_members_user_idx").on(table.userId),
  index("workspace_members_workspace_role_idx").on(table.workspaceId, table.role, table.joinedAt),
]);

export const workspaceInvitations = pgTable("workspace_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role", { enum: ["admin", "editor", "reviewer", "member"] }).notNull(),
  tokenHash: text("token_hash").notNull(),
  status: text("status", { enum: ["pending", "accepted", "revoked", "expired"] }).notNull().default("pending"),
  invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
  acceptedBy: text("accepted_by").references(() => user.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_invitations_token_hash_unique").on(table.tokenHash),
  uniqueIndex("workspace_invitations_pending_email_unique").on(table.workspaceId, table.email).where(sql`${table.status} = 'pending'`),
  index("workspace_invitations_workspace_status_idx").on(table.workspaceId, table.status, sql`${table.createdAt} DESC`),
  index("workspace_invitations_expiry_idx").on(table.expiresAt, table.id).where(sql`${table.status} = 'pending'`),
  index("workspace_invitations_invited_by_idx").on(table.workspaceId, table.invitedBy).where(sql`${table.invitedBy} IS NOT NULL`),
  index("workspace_invitations_accepted_by_idx").on(table.workspaceId, table.acceptedBy).where(sql`${table.acceptedBy} IS NOT NULL`),
]);

export const brandProfiles = pgTable("brand_profiles", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  niche: text("niche").notNull().default(""),
  audience: text("audience").notNull().default(""),
  voice: jsonb("voice").$type<string[]>().notNull().default([]),
  contentPillars: jsonb("content_pillars").$type<string[]>().notNull().default([]),
  prohibitedTopics: jsonb("prohibited_topics").$type<string[]>().notNull().default([]),
  styleGuide: text("style_guide").notNull().default(""),
  version: integer("version").notNull().default(1),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("brand_profiles_workspace_idx").on(table.workspaceId),
  uniqueIndex("brand_profiles_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("brand_profiles_default_workspace_unique").on(table.workspaceId).where(sql`${table.isDefault} = true`),
]);

export const researchSources = pgTable("research_sources", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  sourceType: text("source_type").notNull(),
  label: text("label").notNull(),
  sourceUrl: text("source_url"),
  scope: jsonb("scope").$type<Record<string, unknown>>().notNull().default({}),
  isEnabled: boolean("is_enabled").notNull().default(true),
  pollIntervalMinutes: integer("poll_interval_minutes").notNull().default(360),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("research_sources_workspace_idx").on(table.workspaceId, table.isEnabled),
  uniqueIndex("research_sources_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_sources_created_by_member_fk" }),
]);

export const socialAccounts = pgTable("social_accounts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  providerAccountId: text("provider_account_id").notNull(),
  handle: text("handle").notNull(),
  displayName: text("display_name").notNull().default(""),
  status: text("status").notNull().default("pending"),
  capabilities: jsonb("capabilities").$type<Record<string, boolean>>().notNull().default({}),
  providerMetadata: jsonb("provider_metadata").$type<Record<string, unknown>>().notNull().default({}),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("social_accounts_workspace_provider_unique").on(table.workspaceId, table.platform, table.providerAccountId),
  uniqueIndex("social_accounts_workspace_id_unique").on(table.workspaceId, table.id),
  index("social_accounts_workspace_status_idx").on(table.workspaceId, table.platform, table.status),
  check("social_accounts_status_check", sql`
    ${table.status} IN ('pending','connected','expired','revoked','mock','error','reauthorization_required')
  `),
]);

export const integrationCredentials = pgTable("integration_credentials", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  socialAccountId: bigint("social_account_id", { mode: "number" }),
  provider: text("provider").notNull(),
  encryptedPayload: bytea("encrypted_payload").notNull(),
  keyVersion: text("key_version").notNull(),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  refreshLeaseToken: uuid("refresh_lease_token"),
  refreshLeaseExpiresAt: timestamp("refresh_lease_expires_at", { withTimezone: true }),
  refreshAttemptedAt: timestamp("refresh_attempted_at", { withTimezone: true }),
  refreshErrorCode: text("refresh_error_code"),
  providerRevocationStatus: text("provider_revocation_status").notNull().default("not_requested"),
  providerRevocationAttemptedAt: timestamp("provider_revocation_attempted_at", { withTimezone: true }),
  providerRevocationErrorCode: text("provider_revocation_error_code"),
  providerRevocationLeaseToken: uuid("provider_revocation_lease_token"),
  providerRevocationLeaseExpiresAt: timestamp("provider_revocation_lease_expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("integration_credentials_workspace_idx").on(table.workspaceId, table.provider),
  index("integration_credentials_refresh_lease_expiry_idx")
    .on(table.refreshLeaseExpiresAt, table.id)
    .where(sql`${table.refreshLeaseToken} IS NOT NULL`),
  check("integration_credentials_refresh_lease_pair_check", sql`
    (${table.refreshLeaseToken} IS NULL AND ${table.refreshLeaseExpiresAt} IS NULL)
    OR
    (${table.refreshLeaseToken} IS NOT NULL AND ${table.refreshLeaseExpiresAt} IS NOT NULL)
  `),
  check("integration_credentials_refresh_error_code_length_check", sql`
    ${table.refreshErrorCode} IS NULL OR length(${table.refreshErrorCode}) <= 96
  `),
  index("integration_credentials_provider_revocation_idx")
    .on(table.providerRevocationStatus, table.providerRevocationLeaseExpiresAt, table.id)
    .where(sql`${table.revokedAt} IS NOT NULL AND ${table.providerRevocationStatus} IN ('not_requested','pending','failed')`),
  check("integration_credentials_provider_revocation_status_check", sql`
    ${table.providerRevocationStatus} IN ('not_requested','pending','succeeded','unsupported','failed')
  `),
  check("integration_credentials_provider_revocation_lease_pair_check", sql`
    (${table.providerRevocationLeaseToken} IS NULL AND ${table.providerRevocationLeaseExpiresAt} IS NULL)
    OR
    (${table.providerRevocationLeaseToken} IS NOT NULL AND ${table.providerRevocationLeaseExpiresAt} IS NOT NULL)
  `),
  check("integration_credentials_provider_revocation_error_code_length_check", sql`
    ${table.providerRevocationErrorCode} IS NULL OR length(${table.providerRevocationErrorCode}) <= 96
  `),
  foreignKey({ columns: [table.workspaceId, table.socialAccountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id], name: "integration_credentials_social_account_workspace_fk" }),
]);

export const integrationOAuthStates = pgTable("integration_oauth_states", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  stateHash: text("state_hash").notNull().unique(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  encryptedCodeVerifier: bytea("encrypted_code_verifier").notNull(),
  keyVersion: text("key_version").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("integration_oauth_states_expiry_idx").on(table.expiresAt)]);

export const researchRuns = pgTable("research_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  sourceId: bigint("source_id", { mode: "number" }).notNull().references(() => researchSources.id, { onDelete: "cascade" }),
  requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
  status: text("status", { enum: ["queued", "running", "succeeded", "failed", "cancelled"] }).notNull().default("queued"),
  workflowRunId: text("workflow_run_id").unique(),
  itemsFound: integer("items_found").notNull().default(0),
  errorCode: text("error_code"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  index("research_runs_workspace_recent_idx").on(table.workspaceId, table.startedAt),
  uniqueIndex("research_runs_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("research_runs_workspace_id_source_unique").on(table.workspaceId, table.id, table.sourceId),
  uniqueIndex("research_runs_one_active_per_source_unique")
    .on(table.workspaceId, table.sourceId)
    .where(sql`${table.status} IN ('queued', 'running')`),
  foreignKey({ columns: [table.workspaceId, table.sourceId], foreignColumns: [researchSources.workspaceId, researchSources.id], name: "research_runs_source_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.requestedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_runs_requested_by_member_fk" }),
]);

export const contentDrafts = pgTable("content_drafts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  brandProfileId: bigint("brand_profile_id", { mode: "number" }).references(() => brandProfiles.id, { onDelete: "set null" }),
  targetAccountId: bigint("target_account_id", { mode: "number" }),
  researchRunId: bigint("research_run_id", { mode: "number" }),
  platform: text("platform").notNull(),
  body: text("body").notNull(),
  status: text("status").notNull().default("draft"),
  revision: integer("revision").notNull().default(1),
  approvedRevision: integer("approved_revision"),
  sourceReferences: jsonb("source_references").$type<Array<Record<string, unknown>>>().notNull().default([]),
  generationMetadata: jsonb("generation_metadata").$type<Record<string, unknown>>().notNull().default({}),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("content_drafts_workspace_status_idx").on(table.workspaceId, table.status, table.updatedAt),
  uniqueIndex("content_drafts_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.brandProfileId], foreignColumns: [brandProfiles.workspaceId, brandProfiles.id], name: "content_drafts_brand_profile_workspace_fk" }),
  foreignKey({ columns: [table.workspaceId, table.targetAccountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id], name: "content_drafts_target_account_workspace_fk" }),
  foreignKey({ columns: [table.workspaceId, table.researchRunId], foreignColumns: [researchRuns.workspaceId, researchRuns.id], name: "content_drafts_research_run_workspace_fk" }),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "content_drafts_created_by_member_fk" }),
]);


export const contentRevisions = pgTable("content_revisions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  draftId: bigint("draft_id", { mode: "number" }).notNull().references(() => contentDrafts.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  platform: text("platform").notNull(),
  body: text("body").notNull(),
  changeSummary: text("change_summary").notNull().default(""),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("content_revisions_draft_revision_unique").on(table.draftId, table.revision),
  index("content_revisions_workspace_draft_idx").on(table.workspaceId, table.draftId, table.revision),
  foreignKey({ columns: [table.workspaceId, table.draftId], foreignColumns: [contentDrafts.workspaceId, contentDrafts.id], name: "content_revisions_draft_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "content_revisions_created_by_member_fk" }),
]);

export const contentApprovals = pgTable("content_approvals", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  draftId: bigint("draft_id", { mode: "number" }).notNull().references(() => contentDrafts.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  reviewerId: text("reviewer_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  decision: text("decision").notNull(),
  comment: text("comment"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("content_approvals_workspace_id_unique").on(table.workspaceId, table.id),
  index("content_approvals_workspace_draft_idx").on(table.workspaceId, table.draftId, table.revision),
  foreignKey({ columns: [table.workspaceId, table.draftId], foreignColumns: [contentDrafts.workspaceId, contentDrafts.id], name: "content_approvals_draft_workspace_fk" }).onDelete("cascade"),
]);

export const publishingJobs = pgTable("publishing_jobs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  draftId: bigint("draft_id", { mode: "number" }).notNull().references(() => contentDrafts.id, { onDelete: "cascade" }),
  approvalId: bigint("approval_id", { mode: "number" }).notNull().references(() => contentApprovals.id, { onDelete: "restrict" }),
  targetAccountId: bigint("target_account_id", { mode: "number" }).notNull().references(() => socialAccounts.id, { onDelete: "restrict" }),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  traceId: uuid("trace_id").notNull().defaultRandom(),
  status: text("status").notNull().default("queued"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  attemptCount: integer("attempt_count").notNull().default(0),
  totalAttemptCount: integer("total_attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  leaseToken: text("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  providerResult: jsonb("provider_result").$type<Record<string, unknown>>(),
  errorCode: text("error_code"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("publishing_jobs_due_idx").on(table.status, table.scheduledAt),
  uniqueIndex("publishing_jobs_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.draftId], foreignColumns: [contentDrafts.workspaceId, contentDrafts.id], name: "publishing_jobs_draft_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.approvalId], foreignColumns: [contentApprovals.workspaceId, contentApprovals.id], name: "publishing_jobs_approval_workspace_fk" }).onDelete("restrict"),
  foreignKey({ columns: [table.workspaceId, table.targetAccountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id], name: "publishing_jobs_account_workspace_fk" }).onDelete("restrict"),
  check("publishing_jobs_status_check", sql`${table.status} IN ('queued','running','publishing','succeeded','failed','cancelled','uncertain')`),
]);

export const publishingJobAttempts = pgTable("publishing_job_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  publishingJobId: bigint("publishing_job_id", { mode: "number" }).notNull(),
  attemptNumber: integer("attempt_number").notNull(),
  leaseToken: uuid("lease_token").notNull().unique(),
  state: text("state").notNull(),
  errorCode: text("error_code"),
  providerPostId: text("provider_post_id"),
  canonicalUrl: text("canonical_url"),
  actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("publishing_job_attempts_job_number_unique").on(table.publishingJobId, table.attemptNumber),
  index("publishing_job_attempts_workspace_job_idx").on(table.workspaceId, table.publishingJobId, table.attemptNumber),
  foreignKey({ columns: [table.workspaceId, table.publishingJobId], foreignColumns: [publishingJobs.workspaceId, publishingJobs.id], name: "publishing_job_attempts_job_workspace_fk" }).onDelete("cascade"),
  check("publishing_job_attempts_state_check", sql`${table.state} IN ('started','retry_scheduled','failed','uncertain','succeeded','reconciled_not_published','reconciled_published')`),
]);

export const publishedPosts = pgTable("published_posts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  draftId: bigint("draft_id", { mode: "number" }).notNull().references(() => contentDrafts.id, { onDelete: "restrict" }),
  socialAccountId: bigint("social_account_id", { mode: "number" }).notNull().references(() => socialAccounts.id, { onDelete: "restrict" }),
  providerPostId: text("provider_post_id").notNull(),
  canonicalUrl: text("canonical_url"),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  providerMetadata: jsonb("provider_metadata").$type<Record<string, unknown>>().notNull().default({}),
}, (table) => [
  uniqueIndex("published_posts_account_provider_unique").on(table.socialAccountId, table.providerPostId),
  foreignKey({ columns: [table.workspaceId, table.draftId], foreignColumns: [contentDrafts.workspaceId, contentDrafts.id], name: "published_posts_draft_workspace_fk" }).onDelete("restrict"),
  foreignKey({ columns: [table.workspaceId, table.socialAccountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id], name: "published_posts_account_workspace_fk" }).onDelete("restrict"),
]);

export const activityEvents = pgTable("activity_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
  actorNameSnapshot: text("actor_name_snapshot"),
  eventType: text("event_type").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  summary: text("summary").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("activity_events_workspace_id_unique").on(table.workspaceId, table.id),
  index("activity_events_workspace_idx").on(table.workspaceId, table.createdAt),
  index("activity_events_publishing_reconciliation_lookup_idx").on(table.workspaceId, table.entityId, sql`${table.createdAt} DESC`, sql`${table.id} DESC`).where(sql`${table.entityType} = 'publishing_job' AND ${table.eventType} IN ('publishing.reconciled_published', 'publishing.reconciled_not_published')`),
  uniqueIndex("activity_events_publishing_reconciliation_idempotency_unique").on(table.workspaceId, table.entityId, sql`(${table.metadata}->>'idempotencyKey')`).where(sql`${table.entityType} = 'publishing_job' AND ${table.eventType} IN ('publishing.reconciled_published', 'publishing.reconciled_not_published') AND ${table.metadata} ? 'idempotencyKey'`),
  index("activity_events_dispatch_replay_lookup_idx").on(table.workspaceId, table.entityId, sql`${table.createdAt} DESC`, sql`${table.id} DESC`).where(sql`${table.eventType} = 'automation.dispatch.replayed' AND ${table.entityType} = 'automation_dispatch'`),
  index("activity_events_agent_recovery_lookup_idx").on(table.workspaceId, table.entityId, sql`${table.createdAt} DESC`, sql`${table.id} DESC`).where(sql`${table.eventType} = 'agent.run.dispatch_recovery_requested' AND ${table.entityType} = 'agent_run'`),
  foreignKey({ columns: [table.workspaceId, table.actorUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "activity_events_actor_user_id_member_fk" }),
]);


export const workspaceAgentConversations = pgTable("workspace_agent_conversations", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  title: text("title").notNull().default("New conversation"),
  creationIdempotencyKey: text("creation_idempotency_key"),
  status: text("status", { enum: ["active", "archived"] }).notNull().default("active"),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("workspace_agent_conversations_recent_idx").on(table.workspaceId, sql`${table.updatedAt} DESC`, sql`${table.id} DESC`),
  uniqueIndex("workspace_agent_conversations_creation_key_unique").on(table.workspaceId, table.createdBy, table.creationIdempotencyKey).where(sql`${table.creationIdempotencyKey} IS NOT NULL`),
  uniqueIndex("workspace_agent_conversations_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_conversations_created_by_member_fk" }),
]);

export const workspaceAgentMessages = pgTable("workspace_agent_messages", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  conversationId: bigint("conversation_id", { mode: "number" }).notNull().references(() => workspaceAgentConversations.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["system", "user", "assistant", "tool"] }).notNull(),
  content: text("content").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("workspace_agent_messages_timeline_idx").on(table.workspaceId, table.conversationId, table.id),
  uniqueIndex("workspace_agent_messages_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.conversationId], foreignColumns: [workspaceAgentConversations.workspaceId, workspaceAgentConversations.id], name: "workspace_agent_messages_conversation_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAgentFiles = pgTable("workspace_agent_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  uploadedBy: text("uploaded_by").notNull(),
  fileName: text("file_name").notNull(),
  contentType: text("content_type").notNull(),
  byteSize: bigint("byte_size", { mode: "number" }).notNull(),
  sha256: text("sha256").notNull(),
  content: bytea("content").notNull(),
  conversationId: bigint("conversation_id", { mode: "number" }),
  messageId: bigint("message_id", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  attachedAt: timestamp("attached_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("workspace_agent_files_workspace_id_unique").on(table.workspaceId, table.id),
  index("workspace_agent_files_workspace_recent_idx").on(table.workspaceId, sql`${table.createdAt} DESC`),
  index("workspace_agent_files_unattached_idx").on(table.createdAt, table.id).where(sql`${table.messageId} IS NULL`),
  foreignKey({ columns: [table.workspaceId, table.uploadedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_files_uploader_member_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.conversationId], foreignColumns: [workspaceAgentConversations.workspaceId, workspaceAgentConversations.id], name: "workspace_agent_files_conversation_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.messageId], foreignColumns: [workspaceAgentMessages.workspaceId, workspaceAgentMessages.id], name: "workspace_agent_files_message_workspace_fk" }).onDelete("cascade"),
  check("workspace_agent_files_size_check", sql`${table.byteSize} BETWEEN 1 AND 5242880`),
  check("workspace_agent_files_content_size_check", sql`octet_length(${table.content}) = ${table.byteSize}`),
  check("workspace_agent_files_message_link_check", sql`(${table.conversationId} IS NULL) = (${table.messageId} IS NULL)`),
]);

export const workspaceAgentRuns = pgTable("workspace_agent_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  conversationId: bigint("conversation_id", { mode: "number" }).notNull().references(() => workspaceAgentConversations.id, { onDelete: "cascade" }),
  requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
  requestedByUserIdSnapshot: text("requested_by_user_id_snapshot"),
  requestedByNameSnapshot: text("requested_by_name_snapshot"),
  idempotencyKey: text("idempotency_key").notNull(),
  status: text("status", { enum: ["queued", "running", "waiting_for_approval", "succeeded", "failed", "cancelled"] }).notNull().default("queued"),
  resumeGeneration: integer("resume_generation").notNull().default(0),
  inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull().default({}),
  resultSummary: text("result_summary"),
  errorCode: text("error_code"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  leaseOwner: text("lease_owner"),
  leaseToken: text("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
  workflowRunId: text("workflow_run_id"),
  workflowRunLinkedAt: timestamp("workflow_run_linked_at", { withTimezone: true }),
  workflowStatusCheckedAt: timestamp("workflow_status_checked_at", { withTimezone: true }),
  workflowStatusCheckResult: text("workflow_status_check_result"),
  traceId: uuid("trace_id").notNull().defaultRandom(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_runs_idempotency_unique").on(table.workspaceId, table.conversationId, table.idempotencyKey),
  foreignKey({ columns: [table.workspaceId, table.conversationId], foreignColumns: [workspaceAgentConversations.workspaceId, workspaceAgentConversations.id], name: "workspace_agent_runs_conversation_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.requestedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_runs_requested_by_member_fk" }),
  uniqueIndex("workspace_agent_runs_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("workspace_agent_runs_workflow_run_unique").on(table.workflowRunId).where(sql`workflow_run_id IS NOT NULL`),
  index("workspace_agent_runs_queue_idx").on(table.status, table.createdAt).where(sql`status IN ('queued', 'running')`),
  index("workspace_agent_runs_workflow_reconciliation_idx").on(
    sql`${table.workflowStatusCheckedAt} ASC NULLS FIRST`,
    table.updatedAt,
    table.id,
  ).where(sql`workflow_run_id IS NOT NULL AND status IN ('queued', 'running')`),
  index("workspace_agent_runs_conversation_idx").on(table.workspaceId, table.conversationId, table.createdAt),
  index("workspace_agent_runs_requester_snapshot_idx").on(table.workspaceId, table.requestedByUserIdSnapshot, sql`${table.createdAt} DESC`).where(sql`${table.requestedByUserIdSnapshot} IS NOT NULL`),
]);

export const workspaceAgentBudgets = pgTable("workspace_agent_budgets", {
  workspaceId: bigint("workspace_id", { mode: "number" }).primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  dailyRunLimit: integer("daily_run_limit").notNull().default(50),
  concurrentRunLimit: integer("concurrent_run_limit").notNull().default(3),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.updatedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_budgets_updated_by_member_fk" }),
]);

export const workspaceAgentUsage = pgTable("workspace_agent_usage", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  modelRound: integer("model_round").notNull(),
  gatewayId: text("gateway_id").notNull(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
  outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
  totalTokens: bigint("total_tokens", { mode: "number" }).notNull().default(0),
  usageReported: boolean("usage_reported").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_usage_round_unique").on(table.runId, table.modelRound),
  index("workspace_agent_usage_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_usage_run_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAgentModelAttempts = pgTable("workspace_agent_model_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  modelRound: integer("model_round").notNull(),
  gatewayId: text("gateway_id").notNull(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  status: text("status", { enum: ["running", "succeeded", "failed", "abandoned"] }).notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  errorCode: text("error_code"),
}, (table) => [
  index("workspace_agent_model_attempts_workspace_recent_idx").on(table.workspaceId, table.startedAt),
  index("workspace_agent_model_attempts_run_round_idx").on(table.runId, table.modelRound, table.startedAt),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_model_attempts_run_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAgentRunEvents = pgTable("workspace_agent_run_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_run_events_sequence_unique").on(table.runId, table.sequence),
  index("workspace_agent_run_events_timeline_idx").on(table.workspaceId, table.runId, table.sequence),
  index("workspace_agent_run_events_workspace_cursor_idx").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_run_events_run_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAgentCheckpoints = pgTable("workspace_agent_checkpoints", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  checkpointKey: text("checkpoint_key").notNull(),
  checkpointType: text("checkpoint_type", { enum: ["model_round", "tool_result"] }).notNull(),
  requestHash: text("request_hash").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_checkpoints_run_key_unique").on(table.runId, table.checkpointKey),
  index("workspace_agent_checkpoints_workspace_run_idx").on(table.workspaceId, table.runId, table.id),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_checkpoints_run_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAgentPreferences = pgTable("workspace_agent_preferences", {
  workspaceId: bigint("workspace_id", { mode: "number" }).primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  modelGateway: text("model_gateway", { enum: ["demo", "vercel", "cloudflare"] }).notNull().default("demo"),
  modelProvider: text("model_provider").notNull().default("ox"),
  modelId: text("model_id").notNull().default("ox-deterministic-demo-v1"),
  operatingInstructions: text("operating_instructions").notNull().default(""),
  autonomyMode: text("autonomy_mode", { enum: ["observe", "prepare"] }).notNull().default("prepare"),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.updatedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_preferences_updated_by_member_fk" }),
]);

export const workspaceAgentOutbox = pgTable("workspace_agent_outbox", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull().default("agent.run.requested"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimToken: text("claim_token"),
  attemptCount: integer("attempt_count").notNull().default(0),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_outbox_run_event_unique").on(table.runId, table.eventType),
  index("workspace_agent_outbox_due_idx").on(table.availableAt, table.id).where(sql`completed_at IS NULL`),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_outbox_run_workspace_fk" }).onDelete("cascade"),
]);


export const workspaceAgentToolApprovals = pgTable("workspace_agent_tool_approvals", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  approvalId: uuid("approval_id").notNull().defaultRandom().unique(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).notNull(),
  toolCallId: text("tool_call_id").notNull(),
  toolName: text("tool_name").notNull(),
  actionId: text("action_id").notNull(),
  actionVersion: integer("action_version").notNull(),
  inputHash: text("input_hash").notNull(),
  inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull(),
  requestedByUserId: text("requested_by_user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  status: text("status", { enum: ["pending", "approved", "rejected", "expired"] }).notNull().default("pending"),
  decidedByUserId: text("decided_by_user_id").references(() => user.id, { onDelete: "restrict" }),
  decisionComment: text("decision_comment").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_agent_tool_approvals_run_call_unique").on(table.workspaceId, table.runId, table.toolCallId),
  uniqueIndex("workspace_agent_tool_approvals_workspace_id_unique").on(table.workspaceId, table.id),
  index("workspace_agent_tool_approvals_workspace_status_idx").on(table.workspaceId, table.status, table.createdAt),
  index("workspace_agent_tool_approvals_run_idx").on(table.workspaceId, table.runId, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_tool_approvals_run_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.decidedByUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_agent_tool_approvals_decider_member_fk" }),
  check("workspace_agent_tool_approvals_separation_check", sql`decided_by_user_id IS NULL OR decided_by_user_id <> requested_by_user_id`),
]);



export const researchItems = pgTable("research_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  sourceId: bigint("source_id", { mode: "number" }).notNull().references(() => researchSources.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).references(() => researchRuns.id, { onDelete: "set null" }),
  externalId: text("external_id").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  summary: text("summary").notNull().default(""),
  description: text("description").notNull().default(""),
  canonicalUrl: text("canonical_url"),
  contentHash: text("content_hash"),
  extractionStatus: text("extraction_status", { enum: ["feed_excerpt", "extracted", "failed"] }).notNull().default("feed_excerpt"),
  extractionError: text("extraction_error"),
  author: text("author"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("research_items_source_external_unique").on(table.workspaceId, table.sourceId, table.externalId),
  uniqueIndex("research_items_workspace_id_unique").on(table.workspaceId, table.id),
  index("research_items_workspace_recent_idx").on(table.workspaceId, table.publishedAt, table.fetchedAt),
  index("research_items_source_idx").on(table.workspaceId, table.sourceId, table.fetchedAt),
  index("research_items_workspace_canonical_idx").on(table.workspaceId, table.canonicalUrl),
  index("research_items_content_hash_idx").on(table.workspaceId, table.contentHash),
  foreignKey({ columns: [table.workspaceId, table.sourceId], foreignColumns: [researchSources.workspaceId, researchSources.id], name: "research_items_source_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.runId, table.sourceId], foreignColumns: [researchRuns.workspaceId, researchRuns.id, researchRuns.sourceId], name: "research_items_run_source_workspace_fk" }),
]);

export const researchBriefs = pgTable("research_briefs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  researchQuestion: text("research_question").notNull(),
  summary: text("summary").notNull().default(""),
  status: text("status", { enum: ["draft", "ready", "archived"] }).notNull().default("draft"),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("research_briefs_workspace_recent_idx").on(table.workspaceId, sql`${table.updatedAt} DESC`),
  uniqueIndex("research_briefs_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_briefs_created_by_member_fk" }),
  foreignKey({ columns: [table.workspaceId, table.updatedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_briefs_updated_by_member_fk" }),
]);

export const researchBriefItems = pgTable("research_brief_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  briefId: bigint("brief_id", { mode: "number" }).notNull().references(() => researchBriefs.id, { onDelete: "cascade" }),
  researchItemId: bigint("research_item_id", { mode: "number" }).notNull().references(() => researchItems.id, { onDelete: "cascade" }),
  note: text("note").notNull().default(""),
  addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("research_brief_items_brief_item_unique").on(table.briefId, table.researchItemId),
  index("research_brief_items_workspace_brief_idx").on(table.workspaceId, table.briefId, table.createdAt),
  index("research_brief_items_item_idx").on(table.workspaceId, table.researchItemId),
  foreignKey({ columns: [table.workspaceId, table.briefId], foreignColumns: [researchBriefs.workspaceId, researchBriefs.id], name: "research_brief_items_brief_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.researchItemId], foreignColumns: [researchItems.workspaceId, researchItems.id], name: "research_brief_items_item_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.addedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_brief_items_added_by_member_fk" }).onDelete("set null"),
]);


export const researchBriefAnalyses = pgTable("research_brief_analyses", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  briefId: bigint("brief_id", { mode: "number" }).notNull().references(() => researchBriefs.id, { onDelete: "cascade" }),
  requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
  modelGateway: text("model_gateway", { enum: ["vercel", "cloudflare"] }).notNull(),
  modelProvider: text("model_provider").notNull(),
  modelId: text("model_id").notNull(),
  promptVersion: text("prompt_version").notNull(),
  synthesis: text("synthesis").notNull(),
  findings: jsonb("findings").$type<Array<Record<string, unknown>>>().notNull().default([]),
  limitations: jsonb("limitations").$type<string[]>().notNull().default([]),
  sourceSnapshot: jsonb("source_snapshot").$type<Array<Record<string, unknown>>>().notNull().default([]),
  requestId: text("request_id"),
  usage: jsonb("usage").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("research_brief_analyses_workspace_brief_recent_idx").on(table.workspaceId, table.briefId, sql`${table.createdAt} DESC`),
  foreignKey({ columns: [table.workspaceId, table.briefId], foreignColumns: [researchBriefs.workspaceId, researchBriefs.id], name: "research_brief_analyses_brief_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.requestedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_brief_analyses_requested_by_member_fk" }),
]);


export const researchBriefRankings = pgTable("research_brief_rankings", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  briefId: bigint("brief_id", { mode: "number" }).notNull().references(() => researchBriefs.id, { onDelete: "cascade" }),
  requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
  modelGateway: text("model_gateway", { enum: ["vercel", "cloudflare"] }).notNull(),
  modelProvider: text("model_provider").notNull(),
  modelId: text("model_id").notNull(),
  promptVersion: text("prompt_version").notNull(),
  rankings: jsonb("rankings").$type<Array<Record<string, unknown>>>().notNull().default([]),
  sourceSnapshot: jsonb("source_snapshot").$type<Array<Record<string, unknown>>>().notNull().default([]),
  requestId: text("request_id"),
  usage: jsonb("usage").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("research_brief_rankings_workspace_brief_recent_idx").on(table.workspaceId, table.briefId, sql`${table.createdAt} DESC`),
  foreignKey({ columns: [table.workspaceId, table.briefId], foreignColumns: [researchBriefs.workspaceId, researchBriefs.id], name: "research_brief_rankings_brief_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.requestedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "research_brief_rankings_requested_by_member_fk" }),
]);


export const workspaceNotificationPreferences = pgTable("workspace_notification_preferences", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  content: boolean("content").notNull().default(true),
  publishing: boolean("publishing").notNull().default(true),
  agent: boolean("agent").notNull().default(true),
  research: boolean("research").notNull().default(true),
  system: boolean("system").notNull().default(true),
  monitoring: boolean("monitoring").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.userId] }),
  index("workspace_notification_preferences_user_idx").on(table.userId, table.workspaceId),
]);

export const workspaceNotifications = pgTable("workspace_notifications", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  activityEventId: bigint("activity_event_id", { mode: "number" }).notNull().references(() => activityEvents.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_notifications_user_event_unique").on(table.userId, table.activityEventId),
  index("workspace_notifications_inbox_idx").on(table.workspaceId, table.userId, table.readAt, sql`${table.createdAt} DESC`),
  foreignKey({ columns: [table.workspaceId, table.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_notifications_recipient_member_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.activityEventId], foreignColumns: [activityEvents.workspaceId, activityEvents.id], name: "workspace_notifications_activity_workspace_fk" }).onDelete("cascade"),
]);

 
export const agentApiRateLimits = pgTable("agent_api_rate_limits", {
  bucketHash: text("bucket_hash").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  requestCount: integer("request_count").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.bucketHash, table.windowStart] }),
  index("agent_api_rate_limits_window_idx").on(table.windowStart),
]);

 
export const workspaceAgentTraceSpans = pgTable("workspace_agent_trace_spans", {
  spanId: uuid("span_id").primaryKey().defaultRandom(),
  traceId: uuid("trace_id").notNull(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  runId: bigint("run_id", { mode: "number" }).references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  publishingJobId: bigint("publishing_job_id", { mode: "number" }).references(() => publishingJobs.id, { onDelete: "cascade" }),
  parentSpanId: uuid("parent_span_id"),
  spanName: text("span_name").notNull(),
  spanKind: text("span_kind", { enum: ["run", "model", "tool", "database", "workflow"] }).notNull(),
  status: text("status", { enum: ["running", "succeeded", "failed", "cancelled", "waiting_for_approval"] }).notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
}, (table) => [
  uniqueIndex("workspace_agent_trace_spans_workspace_span_unique").on(table.workspaceId, table.spanId),
  index("workspace_agent_trace_spans_trace_idx").on(table.workspaceId, table.traceId, table.startedAt),
  index("workspace_agent_trace_spans_run_idx").on(table.workspaceId, table.runId, table.startedAt),
  index("workspace_agent_trace_spans_publishing_idx").on(table.workspaceId, table.publishingJobId, table.startedAt).where(sql`publishing_job_id IS NOT NULL`),
  foreignKey({ columns: [table.workspaceId, table.runId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_agent_trace_spans_run_workspace_fk" }).onDelete("set null"),
  foreignKey({ columns: [table.workspaceId, table.publishingJobId], foreignColumns: [publishingJobs.workspaceId, publishingJobs.id], name: "workspace_agent_trace_spans_publishing_job_workspace_fk" }).onDelete("set null"),
  foreignKey({ columns: [table.workspaceId, table.parentSpanId], foreignColumns: [table.workspaceId, table.spanId], name: "workspace_agent_trace_spans_parent_workspace_fk" }).onDelete("set null"),
]);


export const workspaceAutomations = pgTable("workspace_automations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status", { enum: ["draft", "active", "paused", "archived"] }).notNull().default("draft"),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  triggerType: text("trigger_type", { enum: ["manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event"] }).notNull(),
  triggerConfig: jsonb("trigger_config").$type<Record<string, unknown>>().notNull().default({}),
  autonomy: text("autonomy", { enum: ["observe", "prepare", "execute_approved", "bounded_autonomous", "restricted"] }).notNull().default("observe"),
  allowedActionIds: text("allowed_action_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  currentVersion: integer("current_version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("workspace_automations_workspace_status_idx").on(table.workspaceId, table.status, table.updatedAt),
  uniqueIndex("workspace_automations_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_automations_created_by_member_fk" }),
]);

export const workspaceAutomationVersions = pgTable("workspace_automation_versions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_versions_automation_version_unique").on(table.automationId, table.version),
  index("workspace_automation_versions_history_idx").on(table.workspaceId, table.automationId, table.version),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_versions_automation_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAutomationSignals = pgTable("workspace_automation_signals", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").references(() => workspaceAutomations.id, { onDelete: "set null" }),
  triggerId: text("trigger_id").notNull(),
  triggerType: text("trigger_type", { enum: ["manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event"] }).notNull(),
  schemaVersion: integer("schema_version").notNull().default(1),
  eventType: text("event_type").notNull(),
  sourceId: text("source_id").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  deduplicationKey: text("deduplication_key").notNull(),
  correlationId: uuid("correlation_id").notNull().defaultRandom(),
  causationId: uuid("causation_id"),
  depth: integer("depth").notNull().default(0),
  provenance: text("provenance").notNull().default("trusted_adapter"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status", { enum: ["received", "matched", "ignored", "failed"] }).notNull().default("received"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_signals_dedup_unique").on(table.workspaceId, table.triggerId, table.deduplicationKey),
  uniqueIndex("workspace_automation_signals_workspace_id_unique").on(table.workspaceId, table.id),
  index("workspace_automation_signals_workspace_recent_idx").on(table.workspaceId, table.receivedAt),
  index("workspace_automation_signals_monitor_activity_idx").on(table.workspaceId, table.automationId, table.triggerType, table.receivedAt, table.id),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_signals_automation_workspace_fk" }),
]);


export const workspaceAutomationMonitorCursors = pgTable("workspace_automation_monitor_cursors", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  sourceId: bigint("source_id", { mode: "number" }).notNull().references(() => researchSources.id, { onDelete: "cascade" }),
  baselineVersion: integer("baseline_version"),
  baselineCompletedAt: timestamp("baseline_completed_at", { withTimezone: true }),
  lastSignalAt: timestamp("last_signal_at", { withTimezone: true }),
  quietPeriodMinutes: integer("quiet_period_minutes").notNull().default(0),
  observedEntryCount: integer("observed_entry_count").notNull().default(0),
  baselineEntryCount: integer("baseline_entry_count").notNull().default(0),
  quietPeriodSuppressedCount: integer("quiet_period_suppressed_count").notNull().default(0),
  lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
  lastSuppressedAt: timestamp("last_suppressed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.automationId, table.sourceId] }),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_monitor_cursors_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.sourceId], foreignColumns: [researchSources.workspaceId, researchSources.id], name: "workspace_automation_monitor_cursors_source_fk" }).onDelete("cascade"),
  check("workspace_automation_monitor_cursors_quiet_period_check", sql`${table.quietPeriodMinutes} BETWEEN 0 AND 10080`),
]);

export const workspaceAutomationMonitorObservations = pgTable("workspace_automation_monitor_observations", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  automationId: uuid("automation_id").notNull(),
  sourceId: bigint("source_id", { mode: "number" }).notNull(),
  externalId: text("external_id").notNull(),
  contentHash: text("content_hash").notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.automationId, table.sourceId, table.externalId] }),
  foreignKey({ columns: [table.workspaceId, table.automationId, table.sourceId], foreignColumns: [workspaceAutomationMonitorCursors.workspaceId, workspaceAutomationMonitorCursors.automationId, workspaceAutomationMonitorCursors.sourceId], name: "workspace_automation_monitor_observations_cursor_fk" }).onDelete("cascade"),
  index("workspace_automation_monitor_observations_seen_idx").on(table.lastSeenAt),
]);

export const workspaceAutomationDispatches = pgTable("workspace_automation_dispatches", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  signalId: uuid("signal_id").notNull().references(() => workspaceAutomationSignals.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  automationVersion: integer("automation_version").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  definitionSnapshot: jsonb("definition_snapshot").$type<Record<string, unknown>>().notNull(),
  status: text("status", { enum: ["queued", "claimed", "dispatched", "dead_lettered", "cancelled"] }).notNull().default("queued"),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimToken: uuid("claim_token"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(8),
  lastErrorCode: text("last_error_code"),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_dispatch_idempotency_unique").on(table.workspaceId, table.automationId, table.idempotencyKey),
  uniqueIndex("workspace_automation_dispatches_workspace_id_unique").on(table.workspaceId, table.id),
  index("workspace_automation_dispatch_due_idx").on(table.availableAt, table.id).where(sql`${table.status} in ('queued', 'claimed')`),
  index("workspace_automation_dispatch_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  index("workspace_automation_dispatch_signal_trace_idx").on(table.workspaceId, table.signalId, table.automationId),
  index("workspace_automation_dispatch_workspace_due_idx").on(table.workspaceId, table.availableAt).where(sql`${table.status} = 'queued'`),
  index("workspace_automation_dispatch_workspace_claimed_idx").on(table.workspaceId, table.claimedAt).where(sql`${table.status} = 'claimed'`),
  foreignKey({ columns: [table.workspaceId, table.signalId], foreignColumns: [workspaceAutomationSignals.workspaceId, workspaceAutomationSignals.id], name: "workspace_automation_dispatch_signal_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_dispatch_automation_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAutomationDispatchAttempts = pgTable("workspace_automation_dispatch_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  dispatchId: bigint("dispatch_id", { mode: "number" }).notNull(),
  attemptNumber: integer("attempt_number").notNull(),
  budgetAttemptNumber: integer("budget_attempt_number").notNull(),
  claimToken: uuid("claim_token").notNull(),
  status: text("status", { enum: ["started", "succeeded", "retrying", "dead_lettered", "abandoned"] }).notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  durationMs: bigint("duration_ms", { mode: "number" }),
  errorCode: text("error_code"),
  workflowRunId: text("workflow_run_id"),
  agentRunId: bigint("agent_run_id", { mode: "number" }),
  retryAvailableAt: timestamp("retry_available_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("workspace_automation_dispatch_attempt_number_unique").on(table.dispatchId, table.attemptNumber),
  uniqueIndex("workspace_automation_dispatch_attempt_claim_unique").on(table.dispatchId, table.claimToken),
  uniqueIndex("workspace_automation_dispatch_attempt_workflow_run_unique").on(table.workflowRunId)
    .where(sql`${table.workflowRunId} IS NOT NULL`),
  foreignKey({
    columns: [table.workspaceId, table.dispatchId],
    foreignColumns: [workspaceAutomationDispatches.workspaceId, workspaceAutomationDispatches.id],
    name: "workspace_automation_dispatch_attempt_dispatch_workspace_fk",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.workspaceId, table.agentRunId],
    foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id],
    name: "workspace_automation_dispatch_attempt_agent_run_workspace_fk",
  }),
  check("workspace_automation_dispatch_attempt_status_check", sql`${table.status} IN ('started', 'succeeded', 'retrying', 'dead_lettered', 'abandoned')`),
  check("workspace_automation_dispatch_attempt_duration_check", sql`${table.durationMs} IS NULL OR ${table.durationMs} >= 0`),
  check("workspace_automation_dispatch_attempt_completion_check", sql`(${table.status} = 'started' AND ${table.completedAt} IS NULL AND ${table.durationMs} IS NULL) OR (${table.status} <> 'started' AND ${table.completedAt} IS NOT NULL AND ${table.durationMs} IS NOT NULL)`),
  check("workspace_automation_dispatch_attempt_retry_schedule_check", sql`(${table.status} = 'retrying' AND ${table.retryAvailableAt} IS NOT NULL) OR (${table.status} <> 'retrying' AND ${table.retryAvailableAt} IS NULL)`),
  index("workspace_automation_dispatch_attempts_workspace_dispatch_idx").on(table.workspaceId, table.dispatchId, table.attemptNumber),
  index("workspace_automation_dispatch_attempts_agent_run_idx").on(table.workspaceId, table.agentRunId).where(sql`${table.agentRunId} IS NOT NULL`),
  index("workspace_automation_dispatch_attempts_started_idx").on(table.startedAt, table.id).where(sql`${table.status} = 'started'`),
  index("workspace_automation_dispatch_attempts_workspace_started_idx").on(table.workspaceId, table.dispatchId, table.claimToken).where(sql`${table.status} = 'started'`),
  index("workspace_automation_dispatch_attempts_workspace_abandoned_idx").on(table.workspaceId, table.completedAt).where(sql`${table.status} = 'abandoned'`),
]);

export const workspaceHttpMonitorStates = pgTable("workspace_http_monitor_states", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }).notNull(),
  lastConditionMet: boolean("last_condition_met").notNull().default(false),
  consecutiveFailureCount: integer("consecutive_failure_count").notNull().default(0),
  consecutiveRecoveryCount: integer("consecutive_recovery_count").notNull().default(0),
  lastStatusCode: integer("last_status_code"),
  lastLatencyMs: integer("last_latency_ms"),
  lastContentHash: text("last_content_hash"),
  lastErrorCode: text("last_error_code"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.automationId], name: "workspace_http_monitor_states_pk" }),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_http_monitor_state_automation_fk" }).onDelete("cascade"),
  index("workspace_http_monitor_state_due_idx").on(table.lastCheckedAt),
]);


export const workspaceHttpMonitorHistory = pgTable("workspace_http_monitor_history", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  conditionMet: boolean("condition_met").notNull(),
  statusCode: integer("status_code"),
  latencyMs: integer("latency_ms").notNull(),
  errorCode: text("error_code"),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_http_monitor_history_automation_fk" }).onDelete("cascade"),
  index("workspace_http_monitor_history_recent_idx").on(table.workspaceId, table.automationId, table.checkedAt),
]);


export const workspaceMonitorSlos = pgTable("workspace_monitor_slos", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull(),
  name: text("name").notNull(),
  sliType: text("sli_type", { enum: ["availability", "latency"] }).notNull(),
  objectiveBasisPoints: integer("objective_basis_points").notNull(),
  rollingWindowDays: integer("rolling_window_days").notNull().default(30),
  latencyThresholdMs: integer("latency_threshold_ms"),
  warningBudgetPercent: integer("warning_budget_percent").notNull().default(50),
  criticalBudgetPercent: integer("critical_budget_percent").notNull().default(80),
  fastBurnRateThresholdMilli: integer("fast_burn_rate_threshold_milli").notNull().default(14000),
  slowBurnRateThresholdMilli: integer("slow_burn_rate_threshold_milli").notNull().default(6000),
  fastBurnMinimumSamples: integer("fast_burn_minimum_samples").notNull().default(5),
  slowBurnMinimumSamples: integer("slow_burn_minimum_samples").notNull().default(20),
  excludeMaintenance: boolean("exclude_maintenance").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_slos_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("workspace_monitor_slos_name_unique").on(table.workspaceId, table.automationId, table.name),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_slos_automation_fk" }).onDelete("cascade"),
  index("workspace_monitor_slos_active_idx").on(table.workspaceId, table.enabled, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_slos_created_by_member_fk" }),
]);

export const workspaceMonitorSloStates = pgTable("workspace_monitor_slo_states", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  sloId: uuid("slo_id").notNull(),
  currentState: text("current_state", { enum: ["no_data", "healthy", "warning", "critical", "exhausted"] }).notNull().default("no_data"),
  fastBurnActive: boolean("fast_burn_active").notNull().default(false),
  slowBurnActive: boolean("slow_burn_active").notNull().default(false),
  windowStart: timestamp("window_start", { withTimezone: true }),
  windowEnd: timestamp("window_end", { withTimezone: true }),
  totalChecks: integer("total_checks").notNull().default(0),
  goodChecks: integer("good_checks").notNull().default(0),
  badChecks: integer("bad_checks").notNull().default(0),
  actualSliBasisPoints: integer("actual_sli_basis_points"),
  budgetConsumedBasisPoints: integer("budget_consumed_basis_points"),
  budgetRemainingBasisPoints: integer("budget_remaining_basis_points"),
  fastBurnRateMilli: integer("fast_burn_rate_milli"),
  slowBurnRateMilli: integer("slow_burn_rate_milli"),
  lastEvaluatedAt: timestamp("last_evaluated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.sloId] }),
  foreignKey({ columns: [table.workspaceId, table.sloId], foreignColumns: [workspaceMonitorSlos.workspaceId, workspaceMonitorSlos.id], name: "workspace_monitor_slo_states_slo_fk" }).onDelete("cascade"),
  index("workspace_monitor_slo_states_recent_idx").on(table.workspaceId, table.lastEvaluatedAt),
]);

export const workspaceMonitorSloEvents = pgTable("workspace_monitor_slo_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  sloId: uuid("slo_id").notNull(),
  eventType: text("event_type").notNull(),
  previousState: text("previous_state"),
  currentState: text("current_state"),
  summary: text("summary").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.sloId], foreignColumns: [workspaceMonitorSlos.workspaceId, workspaceMonitorSlos.id], name: "workspace_monitor_slo_events_slo_fk" }).onDelete("cascade"),
  index("workspace_monitor_slo_events_timeline_idx").on(table.workspaceId, table.sloId, table.createdAt),
]);

export const workspaceMonitorServices = pgTable("workspace_monitor_services", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description").notNull().default(""),
  tier: text("tier", { enum: ["critical", "high", "standard", "low"] }).notNull().default("standard"),
  ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "set null" }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_services_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("workspace_monitor_services_slug_unique").on(table.workspaceId, table.slug),
  index("workspace_monitor_services_workspace_tier_idx").on(table.workspaceId, table.tier, table.name),
  foreignKey({ columns: [table.workspaceId, table.ownerUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_services_owner_user_id_member_fk" }),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_services_created_by_member_fk" }),
]);

export const workspaceMonitorServiceMonitors = pgTable("workspace_monitor_service_monitors", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  serviceId: uuid("service_id").notNull(),
  automationId: uuid("automation_id").notNull(),
  relationship: text("relationship", { enum: ["primary", "supporting"] }).notNull().default("primary"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_service_monitors_pair_unique").on(table.workspaceId, table.serviceId, table.automationId),
  foreignKey({ columns: [table.workspaceId, table.serviceId], foreignColumns: [workspaceMonitorServices.workspaceId, workspaceMonitorServices.id], name: "workspace_monitor_service_monitors_service_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_service_monitors_automation_fk" }).onDelete("cascade"),
  index("workspace_monitor_service_monitors_automation_idx").on(table.workspaceId, table.automationId),
]);

export const workspaceMonitorServiceDependencies = pgTable("workspace_monitor_service_dependencies", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  serviceId: uuid("service_id").notNull(),
  dependsOnServiceId: uuid("depends_on_service_id").notNull(),
  relationship: text("relationship", { enum: ["depends_on", "calls", "hosted_on", "data_from"] }).notNull().default("depends_on"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_service_dependencies_pair_unique").on(table.workspaceId, table.serviceId, table.dependsOnServiceId),
  foreignKey({ columns: [table.workspaceId, table.serviceId], foreignColumns: [workspaceMonitorServices.workspaceId, workspaceMonitorServices.id], name: "workspace_monitor_service_dependencies_service_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.dependsOnServiceId], foreignColumns: [workspaceMonitorServices.workspaceId, workspaceMonitorServices.id], name: "workspace_monitor_service_dependencies_target_fk" }).onDelete("cascade"),
  index("workspace_monitor_service_dependencies_target_idx").on(table.workspaceId, table.dependsOnServiceId),
]);

export const workspaceMonitorRunbooks = pgTable("workspace_monitor_runbooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id"),
  title: text("title").notNull(),
  bodyMarkdown: text("body_markdown").notNull(),
  severity: text("severity", { enum: ["info", "warning", "critical"] }).notNull().default("warning"),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_runbooks_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_runbooks_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_runbooks_created_member_fk" }),
  foreignKey({ columns: [table.workspaceId, table.updatedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_runbooks_updated_member_fk" }),
  index("workspace_monitor_runbooks_match_idx").on(table.workspaceId, table.enabled, table.severity, table.automationId),
]);

export const workspaceMonitorMaintenanceWindows = pgTable("workspace_monitor_maintenance_windows", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id"),
  name: text("name").notNull(),
  reason: text("reason").notNull().default(""),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  suppressNotifications: boolean("suppress_notifications").notNull().default(true),
  suppressEscalations: boolean("suppress_escalations").notNull().default(true),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_maintenance_windows_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_maintenance_windows_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_maintenance_windows_created_member_fk" }),
  index("workspace_monitor_maintenance_windows_active_idx").on(table.workspaceId, table.startsAt, table.endsAt).where(sql`${table.enabled} = true`),
]);

export const workspaceMonitorMaintenanceSchedules = pgTable("workspace_monitor_maintenance_schedules", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id"),
  name: text("name").notNull(),
  reason: text("reason").notNull().default(""),
  timezone: text("timezone").notNull(),
  recurrence: text("recurrence", { enum: ["daily", "weekly", "monthly"] }).notNull(),
  monthlyMode: text("monthly_mode", { enum: ["day_of_month", "last_day", "nth_weekday"] }).notNull().default("day_of_month"),
  dayOfMonth: integer("day_of_month"),
  monthEndPolicy: text("month_end_policy", { enum: ["skip", "last_day"] }).notNull().default("skip"),
  weekday: integer("weekday"),
  weekOrdinal: integer("week_ordinal"),
  monthInterval: integer("month_interval").notNull().default(1),
  lastMaterializedAt: timestamp("last_materialized_at", { withTimezone: true }),
  daysOfWeek: integer("days_of_week").array().notNull().default(sql`ARRAY[]::integer[]`),
  localStartTime: text("local_start_time").notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  startsOn: text("starts_on").notNull(),
  endsOn: text("ends_on"),
  suppressNotifications: boolean("suppress_notifications").notNull().default(true),
  suppressEscalations: boolean("suppress_escalations").notNull().default(true),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_maintenance_schedules_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_maintenance_schedules_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_maintenance_schedules_created_member_fk" }),
  index("workspace_monitor_maintenance_schedules_active_idx").on(table.workspaceId, table.enabled, table.createdAt),
  index("workspace_monitor_maintenance_schedules_materialize_idx").on(table.enabled, table.lastMaterializedAt, table.createdAt),
]);

export const workspaceMonitorMaintenanceOccurrences = pgTable("workspace_monitor_maintenance_occurrences", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  scheduleId: uuid("schedule_id").notNull(),
  occurrenceKey: text("occurrence_key").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_maintenance_occurrences_key_unique").on(table.workspaceId, table.scheduleId, table.occurrenceKey),
  foreignKey({ columns: [table.workspaceId, table.scheduleId], foreignColumns: [workspaceMonitorMaintenanceSchedules.workspaceId, workspaceMonitorMaintenanceSchedules.id], name: "workspace_monitor_maintenance_occurrences_schedule_fk" }).onDelete("cascade"),
  index("workspace_monitor_maintenance_occurrences_active_idx").on(table.workspaceId, table.startsAt, table.endsAt),
]);

export const workspaceMonitorAlertSuppressions = pgTable("workspace_monitor_alert_suppressions", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id"),
  severity: text("severity", { enum: ["info", "warning", "critical"] }),
  reason: text("reason").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_alert_suppressions_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_alert_suppressions_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_alert_suppressions_created_member_fk" }),
  index("workspace_monitor_alert_suppressions_active_idx").on(table.workspaceId, table.startsAt, table.endsAt).where(sql`${table.enabled} = true`),
]);

export const workspaceMonitorIncidents = pgTable("workspace_monitor_incidents", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  correlationKey: text("correlation_key").notNull().default(""),
  correlationGroupId: uuid("correlation_group_id"),
  runbookId: uuid("runbook_id"),
  runbookSnapshot: jsonb("runbook_snapshot").$type<Record<string, unknown>>().notNull().default({}),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  severity: text("severity", { enum: ["info", "warning", "critical"] }).notNull().default("warning"),
  status: text("status", { enum: ["open", "acknowledged", "resolved"] }).notNull().default("open"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  occurrenceCount: integer("occurrence_count").notNull().default(1),
  acknowledgedBy: text("acknowledged_by").references(() => user.id, { onDelete: "set null" }),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  assignedTo: text("assigned_to").references(() => user.id, { onDelete: "set null" }),
  assignedAt: timestamp("assigned_at", { withTimezone: true }),
  acknowledgementDueAt: timestamp("acknowledgement_due_at", { withTimezone: true }),
  acknowledgementOverdueAt: timestamp("acknowledgement_overdue_at", { withTimezone: true }),
  escalatedAt: timestamp("escalated_at", { withTimezone: true }),
  resolvedBy: text("resolved_by").references(() => user.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolutionReason: text("resolution_reason"),
  latestPayload: jsonb("latest_payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_monitor_incident_automation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.acknowledgedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_incident_acknowledged_member_fk" }),
  foreignKey({ columns: [table.workspaceId, table.assignedTo], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_incident_assigned_member_fk" }),
  foreignKey({ columns: [table.workspaceId, table.resolvedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_incident_resolved_member_fk" }),
  uniqueIndex("workspace_monitor_incident_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.runbookId], foreignColumns: [workspaceMonitorRunbooks.workspaceId, workspaceMonitorRunbooks.id], name: "workspace_monitor_incident_runbook_fk" }).onDelete("set null"),
  index("workspace_monitor_incidents_correlation_idx").on(table.workspaceId, table.correlationKey, table.firstSeenAt).where(sql`${table.status} IN ('open','acknowledged')`),
  index("workspace_monitor_incidents_workspace_status_idx").on(table.workspaceId, table.status, table.lastSeenAt),
  index("workspace_monitor_incidents_automation_recent_idx").on(table.workspaceId, table.automationId, table.firstSeenAt),
  index("workspace_monitor_incidents_analytics_idx").on(table.workspaceId, table.firstSeenAt),
]);

export const workspaceMonitorPolicies = pgTable("workspace_monitor_policies", {
  workspaceId: bigint("workspace_id", { mode: "number" }).primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  acknowledgementSlaMinutes: integer("acknowledgement_sla_minutes").notNull().default(60),
  escalationAfterMinutes: integer("escalation_after_minutes").notNull().default(240),
  minimumEscalationSeverity: text("minimum_escalation_severity", { enum: ["info", "warning", "critical"] }).notNull().default("warning"),
  escalationEnabled: boolean("escalation_enabled").notNull().default(true),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.updatedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_policies_updated_member_fk" }),
]);

export const workspaceNotificationDestinations = pgTable("workspace_notification_destinations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  provider: text("provider", { enum: ["webhook", "slack", "discord", "custom_http", "email", "sms"] }).notNull(),
  endpointUrl: text("endpoint_url").notNull(),
  encryptedSecret: bytea("encrypted_secret").notNull(),
  keyVersion: text("key_version").notNull(),
  eventTypes: text("event_types").array().notNull().default(sql`ARRAY['monitor.incident.opened','monitor.incident.acknowledgement_overdue','monitor.incident.escalated','monitor.incident.resolved']::text[]`),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
  lastDeliveryStatus: text("last_delivery_status", { enum: ["succeeded", "failed"] }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_notification_destinations_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_notification_destinations_created_member_fk" }),
  index("workspace_notification_destinations_active_idx").on(table.workspaceId, table.enabled, table.createdAt),
]);

export const workspaceNotificationDeliveries = pgTable("workspace_notification_deliveries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  destinationId: uuid("destination_id").notNull(),
  eventType: text("event_type").notNull(),
  incidentId: uuid("incident_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status", { enum: ["queued", "claimed", "succeeded", "retrying", "dead_lettered", "cancelled"] }).notNull().default("queued"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(8),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  claimToken: uuid("claim_token"),
  lastStatusCode: integer("last_status_code"),
  lastErrorCode: text("last_error_code"),
  responseExcerpt: text("response_excerpt"),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.destinationId], foreignColumns: [workspaceNotificationDestinations.workspaceId, workspaceNotificationDestinations.id], name: "workspace_notification_delivery_destination_fk" }).onDelete("cascade"),
  uniqueIndex("workspace_notification_delivery_idempotency_unique").on(table.destinationId, table.idempotencyKey),
  uniqueIndex("workspace_notification_deliveries_workspace_id_unique").on(table.workspaceId, table.id),
  index("workspace_notification_deliveries_due_idx").on(table.status, table.availableAt, table.id).where(sql`${table.status} IN ('queued','retrying','claimed')`),
  index("workspace_notification_deliveries_workspace_fair_claim_idx").on(table.workspaceId, table.availableAt, table.id).where(sql`${table.status} IN ('queued','retrying')`),
  index("workspace_notification_deliveries_expired_claim_idx").on(table.claimedAt, table.id).where(sql`${table.status} = 'claimed'`),
  index("workspace_notification_deliveries_workspace_claimed_idx")
    .on(table.workspaceId, table.id, table.claimToken)
    .where(sql`${table.status} = 'claimed'`),
  index("workspace_notification_deliveries_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  index("workspace_notification_deliveries_retention_idx").on(table.status, table.createdAt, table.id),
]);

export const workspaceNotificationDeliveryAttempts = pgTable("workspace_notification_delivery_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  deliveryId: bigint("delivery_id", { mode: "number" }).notNull(),
  attemptNumber: integer("attempt_number").notNull(),
  budgetAttemptNumber: integer("budget_attempt_number").notNull(),
  claimToken: uuid("claim_token").notNull(),
  status: text("status", { enum: ["started", "succeeded", "retrying", "dead_lettered", "abandoned"] }).notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  durationMs: integer("duration_ms"),
  statusCode: integer("status_code"),
  errorCode: text("error_code"),
}, (table) => [
  uniqueIndex("workspace_notification_delivery_attempt_number_unique").on(table.deliveryId, table.attemptNumber),
  uniqueIndex("workspace_notification_delivery_attempt_claim_unique").on(table.deliveryId, table.claimToken),
  foreignKey({
    columns: [table.workspaceId, table.deliveryId],
    foreignColumns: [workspaceNotificationDeliveries.workspaceId, workspaceNotificationDeliveries.id],
    name: "workspace_notification_delivery_attempt_delivery_workspace_fk",
  }).onDelete("cascade"),
  check("workspace_notification_delivery_attempt_status_check", sql`${table.status} IN ('started', 'succeeded', 'retrying', 'dead_lettered', 'abandoned')`),
  check("workspace_notification_delivery_attempt_duration_check", sql`${table.durationMs} IS NULL OR ${table.durationMs} >= 0`),
  check("workspace_notification_delivery_attempt_completion_check", sql`(${table.status} = 'started' AND ${table.completedAt} IS NULL AND ${table.durationMs} IS NULL) OR (${table.status} <> 'started' AND ${table.completedAt} IS NOT NULL AND ${table.durationMs} IS NOT NULL)`),
  index("workspace_notification_delivery_attempts_workspace_delivery_idx").on(table.workspaceId, table.deliveryId, table.attemptNumber),
  index("workspace_notification_delivery_attempts_started_idx").on(table.startedAt, table.id).where(sql`${table.status} = 'started'`),
  index("workspace_notification_delivery_attempts_abandoned_workspace_completed_idx")
    .on(table.workspaceId, table.completedAt.desc())
    .where(sql`${table.status} = 'abandoned'`),
  index("workspace_notification_delivery_attempts_started_workspace_delivery_claim_idx")
    .on(table.workspaceId, table.deliveryId, table.claimToken)
    .where(sql`${table.status} = 'started'`),
]);

export const workspaceMonitorOnCallRotations = pgTable("workspace_monitor_on_call_rotations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  rotationIntervalMinutes: integer("rotation_interval_minutes").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_on_call_rotations_workspace_id_unique").on(table.workspaceId, table.id),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_on_call_rotations_created_member_fk" }),
  index("workspace_monitor_on_call_rotations_active_idx").on(table.workspaceId, table.enabled, table.createdAt),
]);

export const workspaceMonitorOnCallRotationMembers = pgTable("workspace_monitor_on_call_rotation_members", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull(),
  rotationId: uuid("rotation_id").notNull(),
  userId: text("user_id").notNull(),
  position: integer("position").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.rotationId, table.userId] }),
  uniqueIndex("workspace_monitor_on_call_rotation_members_position_unique").on(table.workspaceId, table.rotationId, table.position),
  foreignKey({ columns: [table.workspaceId, table.rotationId], foreignColumns: [workspaceMonitorOnCallRotations.workspaceId, workspaceMonitorOnCallRotations.id], name: "workspace_monitor_on_call_rotation_members_rotation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_on_call_rotation_members_member_fk" }).onDelete("cascade"),
  index("workspace_monitor_on_call_rotation_members_order_idx").on(table.workspaceId, table.rotationId, table.position),
]);

export const workspaceMonitorEscalationSteps = pgTable("workspace_monitor_escalation_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  stepOrder: integer("step_order").notNull(),
  afterMinutes: integer("after_minutes").notNull(),
  minimumSeverity: text("minimum_severity", { enum: ["info", "warning", "critical"] }).notNull(),
  recipientType: text("recipient_type", { enum: ["assignee", "workspace_admins", "workspace_owners", "member", "on_call_rotation", "service_owners"] }).notNull(),
  recipientUserId: text("recipient_user_id").references(() => user.id, { onDelete: "cascade" }),
  recipientRotationId: uuid("recipient_rotation_id"),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_monitor_escalation_steps_workspace_order_unique").on(table.workspaceId, table.stepOrder),
  index("workspace_monitor_escalation_steps_workspace_idx").on(table.workspaceId, table.stepOrder),
  foreignKey({ columns: [table.workspaceId, table.recipientRotationId], foreignColumns: [workspaceMonitorOnCallRotations.workspaceId, workspaceMonitorOnCallRotations.id], name: "workspace_monitor_escalation_steps_rotation_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.recipientUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_escalation_steps_member_fk" }).onDelete("cascade"),
  index("workspace_monitor_escalation_steps_member_idx").on(table.workspaceId, table.recipientUserId).where(sql`${table.recipientUserId} IS NOT NULL`),
]);

export const workspaceMonitorIncidentEscalationRuns = pgTable("workspace_monitor_incident_escalation_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  incidentId: uuid("incident_id").notNull(),
  stepId: uuid("step_id").notNull(),
  recipientType: text("recipient_type", { enum: ["assignee", "workspace_admins", "workspace_owners", "member", "on_call_rotation", "service_owners"] }).notNull(),
  recipientUserId: text("recipient_user_id").references(() => user.id, { onDelete: "set null" }),
  recipientRotationId: uuid("recipient_rotation_id"),
  recipientUserIds: text("recipient_user_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  executedAt: timestamp("executed_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.incidentId], foreignColumns: [workspaceMonitorIncidents.workspaceId, workspaceMonitorIncidents.id], name: "workspace_monitor_escalation_run_incident_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.recipientUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_incident_escalation_run_recipient_member_fk" }),
  uniqueIndex("workspace_monitor_escalation_run_once_unique").on(table.workspaceId, table.incidentId, table.stepId),
  index("workspace_monitor_escalation_runs_recent_idx").on(table.workspaceId, table.executedAt),
  index("workspace_monitor_incident_escalation_runs_rotation_idx").on(table.workspaceId, table.recipientRotationId).where(sql`${table.recipientRotationId} IS NOT NULL`),
  index("workspace_monitor_incident_escalation_runs_member_idx").on(table.workspaceId, table.recipientUserId).where(sql`${table.recipientUserId} IS NOT NULL`),
]);

export const workspaceMonitorIncidentEvents = pgTable("workspace_monitor_incident_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  incidentId: uuid("incident_id").notNull().references(() => workspaceMonitorIncidents.id, { onDelete: "cascade" }),
  eventType: text("event_type", { enum: ["opened", "occurrence", "acknowledged", "resolved", "reopened", "severity_changed", "assigned", "escalated", "acknowledgement_overdue"] }).notNull(),
  actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
  summary: text("summary").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.workspaceId, table.incidentId], foreignColumns: [workspaceMonitorIncidents.workspaceId, workspaceMonitorIncidents.id], name: "workspace_monitor_incident_event_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.actorUserId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_monitor_incident_events_actor_member_fk" }),
  index("workspace_monitor_incident_events_timeline_idx").on(table.workspaceId, table.incidentId, table.createdAt),
]);

export const workspaceAutomationRuns = pgTable("workspace_automation_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  signalId: uuid("signal_id").references(() => workspaceAutomationSignals.id, { onDelete: "set null" }),
  agentRunId: bigint("agent_run_id", { mode: "number" }).notNull().references(() => workspaceAgentRuns.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
  requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
  requestedByUserIdSnapshot: text("requested_by_user_id_snapshot"),
  requestedByNameSnapshot: text("requested_by_name_snapshot"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_runs_idempotency_unique").on(table.workspaceId, table.automationId, table.idempotencyKey),
  uniqueIndex("workspace_automation_runs_workspace_id_unique").on(table.workspaceId, table.id),
  uniqueIndex("workspace_automation_runs_agent_run_unique").on(table.agentRunId),
  index("workspace_automation_runs_recent_idx").on(table.workspaceId, table.automationId, table.createdAt),
  index("workspace_automation_runs_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  index("workspace_automation_runs_signal_trace_idx").on(table.workspaceId, table.signalId, table.automationId),
  index("workspace_automation_runs_requester_snapshot_idx").on(table.workspaceId, table.requestedByUserIdSnapshot, sql`${table.createdAt} DESC`).where(sql`${table.requestedByUserIdSnapshot} IS NOT NULL`),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_runs_automation_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.agentRunId], foreignColumns: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.id], name: "workspace_automation_runs_agent_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.signalId], foreignColumns: [workspaceAutomationSignals.workspaceId, workspaceAutomationSignals.id], name: "workspace_automation_runs_signal_workspace_fk" }),
  foreignKey({ columns: [table.workspaceId, table.requestedBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "workspace_automation_runs_requested_by_member_fk" }),
]);


export const workspaceAutomationSteps = pgTable("workspace_automation_steps", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationRunId: bigint("automation_run_id", { mode: "number" }).notNull(),
  automationId: uuid("automation_id").notNull(),
  automationVersion: integer("automation_version").notNull(),
  definitionDigest: text("definition_digest").notNull(),
  correlationId: uuid("correlation_id").notNull(),
  causationId: uuid("causation_id"),
  stepId: text("step_id").notNull(),
  stepOrder: integer("step_order").notNull(),
  actionId: text("action_id").notNull(),
  actionVersion: integer("action_version").notNull(),
  actionClass: text("action_class", { enum: ["read", "workspace_write", "external_write", "restricted"] }).notNull(),
  inputHash: text("input_hash").notNull(),
  inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull(),
  approvalRequired: boolean("approval_required").notNull().default(false),
  status: text("status", { enum: ["pending", "awaiting_approval", "running", "succeeded", "failed", "blocked", "cancelled"] }).notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  claimToken: uuid("claim_token"),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  output: jsonb("output").$type<Record<string, unknown>>().notNull().default({}),
  errorCode: text("error_code"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_steps_workspace_run_step_unique").on(table.workspaceId, table.automationRunId, table.stepId),
  index("workspace_automation_steps_workspace_status_idx").on(table.workspaceId, table.status, table.createdAt),
  index("workspace_automation_steps_workspace_lease_idx").on(table.workspaceId, table.leaseExpiresAt).where(sql`${table.status} = 'running'`),
  index("workspace_automation_steps_correlation_idx").on(table.workspaceId, table.correlationId, table.createdAt),
  index("workspace_automation_steps_queue_idx").on(table.status, table.leaseExpiresAt, table.createdAt, table.workspaceId).where(sql`${table.status} IN ('pending', 'running')`),
  foreignKey({ columns: [table.workspaceId, table.automationRunId], foreignColumns: [workspaceAutomationRuns.workspaceId, workspaceAutomationRuns.id], name: "workspace_automation_steps_run_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_steps_automation_workspace_fk" }).onDelete("cascade"),
]);

export const workspaceAutomationStepApprovals = pgTable("workspace_automation_step_approvals", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationRunId: bigint("automation_run_id", { mode: "number" }).notNull(),
  stepId: text("step_id").notNull(),
  automationId: uuid("automation_id").notNull(),
  automationVersion: integer("automation_version").notNull(),
  definitionDigest: text("definition_digest").notNull(),
  actionId: text("action_id").notNull(),
  actionVersion: integer("action_version").notNull(),
  inputHash: text("input_hash").notNull(),
  correlationId: uuid("correlation_id").notNull(),
  causationId: uuid("causation_id"),
  decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
  actorUserId: text("actor_user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  comment: text("comment").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_step_approvals_binding_unique").on(table.workspaceId, table.automationRunId, table.stepId),
  index("workspace_automation_step_approvals_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  index("workspace_automation_step_approvals_correlation_idx").on(table.workspaceId, table.correlationId, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.automationRunId, table.stepId], foreignColumns: [workspaceAutomationSteps.workspaceId, workspaceAutomationSteps.automationRunId, workspaceAutomationSteps.stepId], name: "workspace_automation_step_approvals_step_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_step_approvals_automation_workspace_fk" }).onDelete("cascade"),
]);


export const workspaceAutomationStepCheckpoints = pgTable("workspace_automation_step_checkpoints", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationRunId: bigint("automation_run_id", { mode: "number" }).notNull(),
  stepId: text("step_id").notNull(),
  inputHash: text("input_hash").notNull(),
  correlationId: uuid("correlation_id").notNull(),
  causationId: uuid("causation_id"),
  outcome: text("outcome", { enum: ["succeeded", "failed"] }).notNull(),
  output: jsonb("output").$type<Record<string, unknown>>().notNull().default({}),
  errorCode: text("error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_step_checkpoints_replay_unique").on(table.workspaceId, table.automationRunId, table.stepId),
  index("workspace_automation_step_checkpoints_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  index("workspace_automation_step_checkpoints_correlation_idx").on(table.workspaceId, table.correlationId, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.automationRunId, table.stepId], foreignColumns: [workspaceAutomationSteps.workspaceId, workspaceAutomationSteps.automationRunId, workspaceAutomationSteps.stepId], name: "workspace_automation_step_checkpoints_step_workspace_fk" }).onDelete("cascade"),
]);



export const workspaceAutomationStepEffects = pgTable("workspace_automation_step_effects", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationRunId: bigint("automation_run_id", { mode: "number" }).notNull(),
  stepId: text("step_id").notNull(),
  actionId: text("action_id").notNull(),
  actionVersion: integer("action_version").notNull(),
  inputHash: text("input_hash").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  claimToken: uuid("claim_token").notNull(),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }).notNull(),
  output: jsonb("output").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("workspace_automation_step_effects_step_unique").on(table.workspaceId, table.automationRunId, table.stepId),
  uniqueIndex("workspace_automation_step_effects_key_unique").on(table.workspaceId, table.idempotencyKey),
  index("workspace_automation_step_effects_workspace_recent_idx").on(table.workspaceId, table.createdAt),
  foreignKey({ columns: [table.workspaceId, table.automationRunId, table.stepId], foreignColumns: [workspaceAutomationSteps.workspaceId, workspaceAutomationSteps.automationRunId, workspaceAutomationSteps.stepId], name: "workspace_automation_step_effects_step_workspace_fk" }).onDelete("cascade"),
]);


export const workspaceAutomationScheduleCursors = pgTable("workspace_automation_schedule_cursors", {
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  lastEvaluatedAt: timestamp("last_evaluated_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.workspaceId, table.automationId] }),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "workspace_automation_schedule_cursor_workspace_fk" }).onDelete("cascade"),
]);


export const automationWebhookEndpoints = pgTable("automation_webhook_endpoints", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  endpointId: text("endpoint_id").notNull().unique(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  automationId: uuid("automation_id").notNull().references(() => workspaceAutomations.id, { onDelete: "cascade" }),
  encryptedSecret: bytea("encrypted_secret").notNull(),
  keyVersion: text("key_version").notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("automation_webhook_endpoint_workspace_automation_unique").on(table.workspaceId, table.automationId),
  index("automation_webhook_endpoint_workspace_idx").on(table.workspaceId, table.createdAt),
  uniqueIndex("automation_webhook_endpoints_workspace_endpoint_unique").on(table.workspaceId, table.endpointId),
  foreignKey({ columns: [table.workspaceId, table.automationId], foreignColumns: [workspaceAutomations.workspaceId, workspaceAutomations.id], name: "automation_webhook_endpoint_automation_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.createdBy], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId], name: "automation_webhook_endpoints_created_by_member_fk" }),
]);

export const automationWebhookDeliveries = pgTable("automation_webhook_deliveries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  workspaceId: bigint("workspace_id", { mode: "number" }).notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  endpointId: text("endpoint_id").notNull().references(() => automationWebhookEndpoints.endpointId, { onDelete: "cascade" }),
  deliveryKey: text("delivery_key").notNull(),
  signalId: uuid("signal_id").references(() => workspaceAutomationSignals.id, { onDelete: "set null" }),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("automation_webhook_delivery_replay_unique").on(table.endpointId, table.deliveryKey),
  index("automation_webhook_delivery_workspace_recent_idx").on(table.workspaceId, table.receivedAt),
  foreignKey({ columns: [table.workspaceId, table.endpointId], foreignColumns: [automationWebhookEndpoints.workspaceId, automationWebhookEndpoints.endpointId], name: "automation_webhook_deliveries_endpoint_workspace_fk" }).onDelete("cascade"),
  foreignKey({ columns: [table.workspaceId, table.signalId], foreignColumns: [workspaceAutomationSignals.workspaceId, workspaceAutomationSignals.id], name: "automation_webhook_deliveries_signal_workspace_fk" }).onDelete("set null"),
]);

export const automationWorkerRuns = pgTable("automation_worker_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  invokedBy: text("invoked_by", { enum: ["vercel_cron", "external_scheduler"] }).notNull(),
  status: text("status", { enum: ["running", "succeeded", "partial_failure", "failed"] }).notNull().default("running"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  durationMs: integer("duration_ms"),
  stageResults: jsonb("stage_results").$type<Array<{ name: string; status: string; durationMs: number; errorCode?: string }>>().notNull().default([]),
  failedStages: jsonb("failed_stages").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("automation_worker_runs_recent_idx").on(table.startedAt),
  index("automation_worker_runs_status_started_idx").on(table.status, table.startedAt),
  index("automation_worker_runs_completed_retention_idx")
    .on(table.startedAt, table.id)
    .where(sql`${table.status} <> 'running'`),
]);
