export function resolveServiceOwnerRecipients(ownerUserIds: string[], fallbackAdminUserIds: string[]) {
  const owners = [...new Set(ownerUserIds.filter((id) => typeof id === "string" && id.length > 0))].sort();
  if (owners.length) return owners;
  return [...new Set(fallbackAdminUserIds.filter((id) => typeof id === "string" && id.length > 0))].sort();
}
