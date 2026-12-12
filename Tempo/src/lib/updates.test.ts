import { describe, expect, it } from "vitest";
import {
  assetUrlFor,
  checkForUpdates,
  compareVersions,
  installHint,
  normalizeVersion,
  platformOf,
  updateFromRelease,
  type ReleaseAsset,
} from "./updates";

const assets: ReleaseAsset[] = [
  { name: "Tempo_0.8.0_x64.dmg", browser_download_url: "https://github.com/x/dmg-x64" },
  { name: "Tempo_0.8.0_aarch64.dmg", browser_download_url: "https://github.com/x/dmg-arm" },
  { name: "Tempo_0.8.0_x64-setup.exe", browser_download_url: "https://github.com/x/exe" },
  { name: "Tempo_0.8.0_amd64.AppImage", browser_download_url: "https://github.com/x/appimage" },
  { name: "Tempo_0.8.0_amd64.deb", browser_download_url: "https://github.com/x/deb" },
];

describe("versions", () => {
  it("normalises tags and rejects junk", () => {
    expect(normalizeVersion("v1.2.3")).toBe("1.2.3");
    expect(normalizeVersion("01.02.03")).toBe("1.2.3");
    expect(normalizeVersion("0.8.0-beta.1")).toBe("0.8.0");
    expect(normalizeVersion("latest")).toBeNull();
    expect(normalizeVersion("1.2")).toBeNull();
  });

  it("compares by number, not text", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.7.1", "0.8.0")).toBeLessThan(0);
  });
});

describe("platforms", () => {
  it("recognises the desktop systems", () => {
    expect(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(platformOf("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
    expect(platformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)")).toBe("other");
  });

  it("picks the installer for each system", () => {
    expect(assetUrlFor(assets, "mac")).toBe("https://github.com/x/dmg-arm");
    expect(assetUrlFor(assets, "windows")).toBe("https://github.com/x/exe");
    expect(assetUrlFor(assets, "linux")).toBe("https://github.com/x/appimage");
    expect(assetUrlFor(assets, "other")).toBeNull();
  });

  it("prefers any DMG when there is no Apple Silicon build", () => {
    expect(
      assetUrlFor(
        [{ name: "Tempo_1.0.0_x64.dmg", browser_download_url: "https://github.com/x/only" }],
        "mac",
      ),
    ).toBe("https://github.com/x/only");
  });

  it("refuses insecure links", () => {
    expect(
      assetUrlFor(
        [{ name: "Tempo.dmg", browser_download_url: "http://example.com/Tempo.dmg" }],
        "mac",
      ),
    ).toBeNull();
  });
});

describe("release results", () => {
  const release = {
    tag_name: "v0.8.0",
    html_url: "https://github.com/atsurao/Tempo/releases/tag/v0.8.0",
    body: "Math and update checks.",
    published_at: "2026-12-12T00:00:00Z",
    assets,
  };

  it("offers a newer release with its installer", () => {
    const result = updateFromRelease(release, "0.7.1", "mac");
    expect(result).toMatchObject({
      kind: "available",
      update: {
        version: "0.8.0",
        downloadUrl: "https://github.com/x/dmg-arm",
        pageOnly: false,
      },
    });
  });

  it("says the current install is newest", () => {
    expect(updateFromRelease(release, "0.8.0", "mac")).toEqual({
      kind: "current",
      version: "0.8.0",
    });
    expect(updateFromRelease(release, "0.9.0", "mac")).toEqual({
      kind: "current",
      version: "0.9.0",
    });
  });

  it("falls back to the release page without a matching asset", () => {
    const result = updateFromRelease({ ...release, assets: [] }, "0.7.1", "mac");
    expect(result).toMatchObject({
      kind: "available",
      update: {
        downloadUrl: "https://github.com/atsurao/Tempo/releases/tag/v0.8.0",
        pageOnly: true,
      },
    });
  });

  it("rejects a release it cannot read", () => {
    expect(updateFromRelease(null, "0.7.1", "mac")).toBeNull();
    expect(updateFromRelease({ tag_name: "nightly" }, "0.7.1", "mac")).toBeNull();
    expect(updateFromRelease("nope", "0.7.1", "mac")).toBeNull();
  });

  it("names the last step on each system", () => {
    expect(installHint("mac")).toContain("Applications");
    expect(installHint("windows")).toContain("Run it");
    expect(installHint("linux")).toContain("package manager");
    expect(installHint("other")).toContain("browser");
  });
});

describe("checkForUpdates", () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  const release = {
    tag_name: "v0.8.0",
    html_url: "https://github.com/atsurao/Tempo/releases/tag/v0.8.0",
    body: "Notes",
    assets,
  };

  it("reports no published release on 404", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.8.0",
      platform: "mac",
      fetchImpl: async () => new Response(null, { status: 404 }),
    });
    expect(result).toEqual({ kind: "unpublished" });
  });

  it("reports a rate limit on 403", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.8.0",
      platform: "mac",
      fetchImpl: async () => new Response(null, { status: 403 }),
    });
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("limiting") });
  });

  it("returns a newer release from the response", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.7.1",
      platform: "mac",
      fetchImpl: async () => json(release),
    });
    expect(result).toMatchObject({
      kind: "available",
      update: { version: "0.8.0", downloadUrl: "https://github.com/x/dmg-arm" },
    });
  });

  it("reports a release it cannot read", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.7.1",
      platform: "mac",
      fetchImpl: async () => json({ tag_name: "nightly" }),
    });
    expect(result).toMatchObject({ kind: "error" });
  });

  it("reports a network failure", async () => {
    const result = await checkForUpdates({
      currentVersion: "0.8.0",
      platform: "mac",
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
    });
    expect(result).toMatchObject({ kind: "error", message: expect.stringContaining("Could not reach") });
  });

  it("skips the network where updates do not apply", async () => {
    let called = false;
    const result = await checkForUpdates({
      platform: "other",
      fetchImpl: async () => {
        called = true;
        return json(release);
      },
    });
    expect(result).toEqual({ kind: "unsupported" });
    expect(called).toBe(false);
  });
});
