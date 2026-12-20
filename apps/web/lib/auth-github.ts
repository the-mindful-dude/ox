type GitHubProfile = {
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string | null;
};

type GitHubEmail = {
  email?: unknown;
  primary?: unknown;
  verified?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Resolve GitHub stable user ID and primary verified email.
 * GitHub /user can return a null email when the address is private. /user/emails
 * exposes the primary verified address when the OAuth grant has user:email
 * (or the GitHub App has Email addresses: Read-only).
 *
 * Never fall back to unverified or secondary addresses: Better Auth uses
 * email verification to safely link an existing user.
 */
export async function getGitHubUserInfo(accessToken: string | undefined, fetcher: typeof fetch = fetch) {
  if (!accessToken) return null;

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  const [profileResponse, emailsResponse] = await Promise.all([
    fetcher("https://api.github.com/user", { headers, cache: "no-store" }),
    fetcher("https://api.github.com/user/emails", { headers, cache: "no-store" }),
  ]);

  if (!profileResponse.ok || !emailsResponse.ok) {
    throw new Error("GitHub identity verification failed. Confirm the user:email scope or GitHub App email read permission.");
  }

  const [profileValue, emailsValue] = await Promise.all([
    profileResponse.json() as Promise<unknown>,
    emailsResponse.json() as Promise<unknown>,
  ]);

  if (!isRecord(profileValue) || !Number.isSafeInteger(profileValue.id) || typeof profileValue.login !== "string" || !Array.isArray(emailsValue)) {
    throw new Error("GitHub returned an invalid identity response.");
  }

  const profile = profileValue as unknown as GitHubProfile;
  const primaryEmail = (emailsValue as GitHubEmail[]).find((entry) =>
    isRecord(entry)
    && entry.primary === true
    && entry.verified === true
    && typeof entry.email === "string"
    && entry.email.trim().length > 0
  );

  if (!primaryEmail || typeof primaryEmail.email !== "string") {
    throw new Error("GitHub did not return a primary verified email address.");
  }

  return {
    user: {
      name: typeof profile.name === "string" && profile.name.trim() ? profile.name : profile.login,
      email: primaryEmail.email,
      ...(typeof profile.avatar_url === "string" && profile.avatar_url.length > 0 ? { image: profile.avatar_url } : {}),
      emailVerified: true,
    },
    // Better Auth keeps this provider-specific raw profile type internal.
    // The validated GitHub /user response is the shape expected by its ID resolver.
    data: profile as never,
  };
}
