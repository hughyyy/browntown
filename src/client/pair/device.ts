/**
 * A short human label for the current device (`FR-41`: the new device shows
 * "this device", the owner sees the server's own parse). Best effort: an
 * unrecognised user agent falls back to the browser family or "This device".
 */
export function parseDeviceLabel(userAgent: string): string {
  const ua = userAgent ?? "";

  const browser =
    /Edg\//.test(ua)
      ? "Edge"
      : /OPR\//.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /CriOS\//.test(ua)
            ? "Chrome"
            : /Chrome\//.test(ua)
              ? "Chrome"
              : /Safari\//.test(ua)
                ? "Safari"
                : "";

  const platform =
    /iPhone/.test(ua)
      ? "iPhone"
      : /iPad/.test(ua)
        ? "iPad"
        : /Android/.test(ua)
          ? "Android"
          : /Windows/.test(ua)
            ? "Windows"
            : /Macintosh|Mac OS X/.test(ua)
              ? "macOS"
              : /CrOS/.test(ua)
                ? "ChromeOS"
                : /Linux/.test(ua)
                  ? "Linux"
                  : "";

  if (browser !== "" && platform !== "") return `${browser} on ${platform}`;
  return browser || platform || "This device";
}
