import { describe, expect, it } from "vitest";
import { resolveServiceOwnerRecipients } from "./service-owner-escalation";

describe("service-owner escalation recipients", () => {
  it("notifies every distinct linked service owner in deterministic order", () => {
    expect(resolveServiceOwnerRecipients(["owner-b", "owner-a", "owner-b"], ["admin-a"])).toEqual(["owner-a", "owner-b"]);
  });

  it("falls back to distinct workspace admins when no linked service has an owner", () => {
    expect(resolveServiceOwnerRecipients([null as unknown as string, ""], ["admin-b", "admin-a", "admin-b"])).toEqual(["admin-a", "admin-b"]);
  });

  it("returns an empty recipient set when neither owners nor admins exist", () => {
    expect(resolveServiceOwnerRecipients([], [])).toEqual([]);
  });
});
