import { APP_VERSION } from "./version";

/**
 * Update checks read the newest published release from the public Tempo
 * repository. Only the request for that one page leaves the machine; no
 * workspace data, identifiers or usage are sent.
 *
 * Tempo installs by moving the new app from its DMG, so the download button
 * opens the release asset. One-click install needs a signed and notarized
 * build plus an update signing key; see README → Updates.
 */
export const RELEASES_API = "https://api.github.com/repos/atsurao/Tempo/releases/latest";
export const RELEASES_PAGE = "https://github.com/atsurao/Tempo/releases";

export type UpdatePlatform = "mac" | "windows" | "linux" | "other";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubRelease {
  tag_name?: string;
  html_url?: string;
  body?: string | null;
  published_at?: string | null;
  assets?: ReleaseAsset[];
}

export interface AvailableUpdate {
  version: string;
  downloadUrl: string;
  pageUrl: string;
  notes: string;
  publishedAt: string | null;
  /** True when the release has no installer for this platform. */
  pageOnly: boolean;
}

export type UpdateCheck =
  | { kind: "available"; update: AvailableUpdate }
  | { kind: "current"; version: string }
  | { kind: "unpublished" }
  | { kind: "unsupported" }
  | { kind: "error"; message: string };

/** "v1.2.3" and "1.2.3-beta.1" both become "1.2.3"; junk becomes null. */
export function normalizeVersion(value: string): string | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!match) return null;
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

export function compareVersions(a: string, b: string): number {
  const left = (normalizeVersion(a) ?? a).split(".").map(Number);
  const right = (normalizeVersion(b) ?? b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    const one = Number.isFinite(left[i]) ? left[i] : 0;
    const two = Number.isFinite(right[i]) ? right[i] : 0;
    if (one !== two) return one - two;
  }
  return 0;
}

export function platformOf(userAgent: string): UpdatePlatform {
  if (/iphone|ipad|ipod/i.test(userAgent)) return "other";
  if (/macintosh|mac os x/i.test(userAgent)) return "mac";
  if (/windows/i.test(userAgent)) return "windows";
  if (/linux|x11/i.test(userAgent)) return "linux";
  return "other";
}

/**
 * The installer a person on this platform should download. Apple Silicon is
 * preferred because that is the build this app makes; any DMG is better than
 * a release page with nothing to click.
 */
/** The step the person finishes themselves after the download. */
export function installHint(platform: UpdatePlatform): string {
  switch (platform) {
    case "mac":
      return "Download opens the DMG in your browser. Drag Tempo to Applications to finish.";
    case "windows":
      return "Download opens the setup program in your browser. Run it to update Tempo.";
    case "linux":
      return "Download opens the package in your browser. Install it with your package manager.";
    default:
      return "Download opens the installer in your browser.";
  }
}

export function assetUrlFor(
  assets: readonly ReleaseAsset[],
  platform: UpdatePlatform,
): string | null {
  const usable = assets.filter(
    (asset) =>
      typeof asset?.name === "string" &&
      typeof asset?.browser_download_url === "string" &&
      /^https:\/\//i.test(asset.browser_download_url),
  );
  const named = (extension: string) =>
    usable.filter((asset) => asset.name.toLowerCase().endsWith(extension));

  if (platform === "mac") {
    const dmg = named(".dmg");
    const picked =
      dmg.find((asset) => /aarch64|arm64/i.test(asset.name)) ??
      dmg.find((asset) => /universal/i.test(asset.name)) ??
      dmg[0];
    return picked?.browser_download_url ?? null;
  }
  if (platform === "windows") {
    return (
      named(".exe")[0]?.browser_download_url ??
      named(".msi")[0]?.browser_download_url ??
      null
    );
  }
  if (platform === "linux") {
    return (
      named(".appimage")[0]?.browser_download_url ??
      named(".deb")[0]?.browser_download_url ??
      null
    );
  }
  return null;
}

export function updateFromRelease(
  value: unknown,
  currentVersion: string,
  platform: UpdatePlatform,
): UpdateCheck | null {
  if (!value || typeof value !== "object") return null;
  const release = value as GitHubRelease;
  if (typeof release.tag_name !== "string") return null;
  const version = normalizeVersion(release.tag_name);
  if (!version) return null;

  const pageUrl =
    typeof release.html_url === "string" && /^https:\/\//i.test(release.html_url)
      ? release.html_url
      : RELEASES_PAGE;

  if (compareVersions(version, currentVersion) <= 0) {
    return { kind: "current", version: normalizeVersion(currentVersion) ?? currentVersion };
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assetUrlFor(assets, platform);
  const notes = typeof release.body === "string" ? release.body.trim().slice(0, 4000) : "";

  return {
    kind: "available",
    update: {
      version,
      downloadUrl: asset ?? pageUrl,
      pageUrl,
      notes,
      publishedAt: typeof release.published_at === "string" ? release.published_at : null,
      pageOnly: !asset,
    },
  };
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface CheckOptions {
  currentVersion?: string;
  platform?: UpdatePlatform;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

/** Ask GitHub for the newest release. Never throws; every end is a result. */
export async function checkForUpdates(options: CheckOptions = {}): Promise<UpdateCheck> {
  const currentVersion = options.currentVersion ?? APP_VERSION;
  const platform =
    options.platform ??
    platformOf(typeof navigator === "undefined" ? "" : navigator.userAgent);
  if (platform === "other") return { kind: "unsupported" };

  const doFetch = options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!doFetch) {
    return { kind: "error", message: "This build cannot make network requests." };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const forwardAbort = () => controller.abort();
  options.signal?.addEventListener("abort", forwardAbort);

  try {
    const response = await doFetch(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status === 404) return { kind: "unpublished" };
    if (response.status === 403 || response.status === 429) {
      return {
        kind: "error",
        message: "GitHub is limiting checks right now. Try again later.",
      };
    }
    if (!response.ok) {
      return { kind: "error", message: `GitHub answered ${response.status}. Try again later.` };
    }
    const result = updateFromRelease(await response.json(), currentVersion, platform);
    return (
      result ?? {
        kind: "error",
        message: "GitHub sent a release that Tempo could not read.",
      }
    );
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return {
      kind: "error",
      message: aborted
        ? "The check took too long. Try again."
        : "Could not reach GitHub. Check the network and try again.",
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}
