export type CredentialLifecycleState = "missing" | "revoked" | "expired" | "expiring_soon" | "active";

export type CredentialLifecycleInput = {
  revokedAt: Date | null;
  expiresAt: Date | null;
};

const EXPIRING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function getCredentialLifecycleState(
  credential: CredentialLifecycleInput | null,
  now: Date = new Date(),
): CredentialLifecycleState {
  if (!credential) return "missing";
  if (credential.revokedAt) return "revoked";
  if (!credential.expiresAt) return "active";

  const expiry = credential.expiresAt.getTime();
  const current = now.getTime();
  if (expiry <= current) return "expired";
  if (expiry <= current + EXPIRING_WINDOW_MS) return "expiring_soon";
  return "active";
}
