import webpush from "web-push";
import { isPreview } from "../../scripts/preview-safety.cjs";

if (!isPreview() && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT ?? "mailto:admin@fixernation.org",
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
}

export async function sendPushNotification(...args: Parameters<typeof webpush.sendNotification>) {
  if (isPreview()) throw new Error("[preview] External push delivery is disabled.");
  return webpush.sendNotification(...args);
}
