// Reads a User-Agent string into coarse families. The raw string is never
// stored. Bot detection errs on the side of excluding: a missed bot skews
// numbers, a wrongly excluded person is simply not counted.

export type DeviceCategory = "desktop" | "mobile" | "tablet";

const BOT =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|facebookexternalhit|embedly|preview|fetch|python-requests|go-http-client|scrapy|wget|curl|libwww|httpclient|okhttp|axios|node-fetch|java\/|masscan|zgrab|nikto|sqlmap|phantomjs|playwright|puppeteer|selenium|vercel-screenshot|vercel-favicon/i;

export function isBotUserAgent(ua: unknown): boolean {
  if (typeof ua !== "string" || ua.trim().length < 8) return true; // empty or tiny UA is not a browser
  return BOT.test(ua);
}

export function deviceCategory(ua: string): DeviceCategory {
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) return "tablet";
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) return "mobile";
  return "desktop";
}

export function browserFamily(ua: string): string {
  if (/edg(e|a|ios)?\//i.test(ua)) return "Edge";
  if (/opr\/|opera/i.test(ua)) return "Opera";
  if (/samsungbrowser/i.test(ua)) return "Samsung Internet";
  if (/firefox|fxios/i.test(ua)) return "Firefox";
  if (/chrome|crios|chromium/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  return "Other";
}

export function osFamily(ua: string): string {
  if (/windows/i.test(ua)) return "Windows";
  if (/iphone|ipad|ipod|ios/i.test(ua)) return "iOS";
  if (/android/i.test(ua)) return "Android";
  if (/mac os x|macintosh/i.test(ua)) return "macOS";
  if (/cros/i.test(ua)) return "ChromeOS";
  if (/linux|x11/i.test(ua)) return "Linux";
  return "Other";
}
