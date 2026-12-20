import type { PushSubscription, RequestOptions } from 'web-push';
import { sendNotification } from 'web-push';

export type VapidDetails = NonNullable<RequestOptions['vapidDetails']>;
export type PushPayload = { conversationId: string; messageId: string } & (
  | { mention: boolean; kind?: never }
  | { kind: 'missed-call'; mention?: never }
);

export const pushConfig = () => {
  const [subject, publicKey, privateKey] = [
    process.env.WEB_PUSH_SUBJECT,
    process.env.WEB_PUSH_PUBLIC_KEY,
    process.env.WEB_PUSH_PRIVATE_KEY,
  ].map((value) => value?.trim());
  return subject && publicKey && privateKey ? { subject, publicKey, privateKey } : null;
};

// Subscriptions are supplied by clients. Restrict outbound requests to known browser push services.
export const isPushEndpoint = (value: string) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      (['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(
        url.hostname,
      ) ||
        url.hostname.endsWith('.push.apple.com') ||
        url.hostname.endsWith('.notify.windows.com'))
    );
  } catch {
    return false;
  }
};

export const sendPush = (
  subscription: PushSubscription,
  payload: PushPayload,
  config: VapidDetails,
  ttl: number,
) =>
  sendNotification(
    { endpoint: subscription.endpoint, keys: subscription.keys },
    JSON.stringify(payload),
    { vapidDetails: config, TTL: ttl, topic: payload.messageId, timeout: 3500 },
  );
