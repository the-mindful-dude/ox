import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGitHubUserInfo } from "./auth-github";

describe("GitHub OAuth identity resolution", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the stable GitHub ID and primary verified email", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 12345, login: "octocat", name: "Octo Cat", avatar_url: "https://avatars.githubusercontent.com/u/12345" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => [
        { email: "secondary@example.test", primary: false, verified: true },
        { email: "primary@example.test", primary: true, verified: true },
        { email: "unverified@example.test", primary: false, verified: false },
      ] });

    const result = await getGitHubUserInfo("oauth-access-token");

    expect(result).toEqual({
      user: { name: "Octo Cat", email: "primary@example.test", image: "https://avatars.githubusercontent.com/u/12345", emailVerified: true },
      data: { id: 12345, login: "octocat", name: "Octo Cat", avatar_url: "https://avatars.githubusercontent.com/u/12345" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://api.github.com/user", "https://api.github.com/user/emails"]);
    for (const [, options] of fetchMock.mock.calls) expect(options.headers.Authorization).toBe("Bearer oauth-access-token");
  });

  it("omits the optional image when GitHub has no avatar URL", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 12345, login: "octocat", avatar_url: null }) })
      .mockResolvedValueOnce({ ok: true, json: async () => [
        { email: "primary@example.test", primary: true, verified: true },
      ] });
    const result = await getGitHubUserInfo("oauth-access-token");
    expect(result?.user).not.toHaveProperty("image");
  });

  it("does not fall back to an unverified or non-primary email", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 12345, login: "octocat" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => [
        { email: "secondary@example.test", primary: false, verified: true },
        { email: "primary@example.test", primary: true, verified: false },
      ] });
    await expect(getGitHubUserInfo("oauth-access-token")).rejects.toThrow("primary verified email");
  });

  it("fails closed when GitHub does not grant email access", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 12345, login: "octocat" }) })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ message: "Forbidden" }) });
    await expect(getGitHubUserInfo("oauth-access-token")).rejects.toThrow("user:email scope or GitHub App email read permission");
  });

  it("does not make provider requests without an access token", async () => {
    await expect(getGitHubUserInfo(undefined)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
