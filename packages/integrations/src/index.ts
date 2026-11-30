import type { SocialAccount, SocialPlatform, SourceReference } from "@ox/domain";

export interface ProviderContext {
  workspaceId: string;
  actorId: string;
  correlationId: string;
}

export interface SocialAccountProvider {
  readonly platform: SocialPlatform;
  listAccounts(context: ProviderContext): Promise<SocialAccount[]>;
  getCapabilities(account: SocialAccount, context: ProviderContext): Promise<SocialAccount["capabilities"]>;
  disconnect(accountId: string, context: ProviderContext): Promise<void>;
}

export interface SocialPublishingProvider {
  readonly platform: SocialPlatform;
  validateText(input: { account: SocialAccount; text: string }, context: ProviderContext): Promise<{ valid: boolean; errors: string[] }>;
  publishText(input: { account: SocialAccount; text: string; idempotencyKey: string }, context: ProviderContext): Promise<{
    providerPostId: string;
    canonicalUrl: string | null;
    publishedAt: string;
    mode: "live" | "mock";
  }>;
}

export interface ResearchSourceProvider {
  readonly id: string;
  search(input: { query: string; scope: Record<string, unknown>; limit: number }, context: ProviderContext): Promise<SourceReference[]>;
  fetch(input: { url: string }, context: ProviderContext): Promise<SourceReference | null>;
}

export interface ProviderRegistry {
  socialAccount(platform: SocialPlatform): SocialAccountProvider;
  publisher(platform: SocialPlatform): SocialPublishingProvider;
  researchSource(providerId: string): ResearchSourceProvider;
}
