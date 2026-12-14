/**
 * The one-line device label the session list shows (`SessionInfo.device`).
 *
 * Deliberately tiny: no dependency, no claim to be a real user-agent database.
 * Browser and platform are matched by the tokens browsers actually send, with
 * the order that matters — Edge and iOS Chrome both claim to be Chrome/Safari.
 */
const MAX_LABEL_LENGTH = 60;

function detectBrowser(userAgent: string): string | null {
  if (/\bEdg[EiOS]?\//.test(userAgent)) return "Edge";
  if (/\bOPR\/|\bOpera\b/.test(userAgent)) return "Opera";
  if (/\bFirefox\/|\bFxiOS\//.test(userAgent)) return "Firefox";
  if (/\bCriOS\//.test(userAgent)) return "Chrome";
  if (/\bChrome\//.test(userAgent)) return "Chrome";
  if (/\bSafari\//.test(userAgent)) return "Safari";
  if (/\bcurl\//.test(userAgent)) return "curl";
  if (/\bnode\b/i.test(userAgent)) return "Node";
  return null;
}

function detectPlatform(userAgent: string): string | null {
  if (/iPhone|iPod/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return "Android";
  if (/CrOS/.test(userAgent)) return "ChromeOS";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "macOS";
  if (/Linux/.test(userAgent)) return "Linux";
  return null;
}

export function describeDevice(userAgent: string | null): string | null {
  if (userAgent === null) return null;
  const trimmed = userAgent.trim();
  if (trimmed === "") return null;
  const browser = detectBrowser(trimmed);
  const platform = detectPlatform(trimmed);
  if (browser !== null && platform !== null) return `${browser} on ${platform}`;
  if (browser !== null) return browser;
  if (platform !== null) return platform;
  return trimmed.slice(0, MAX_LABEL_LENGTH);
}
