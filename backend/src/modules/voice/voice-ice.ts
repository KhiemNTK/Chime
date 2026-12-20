import { createHmac } from 'node:crypto';

type IceServer = { urls: string[]; username?: string; credential?: string };

const urlsFrom = (value: string) =>
  value
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

export const configureVoiceIce = (env = process.env) => {
  const stun = urlsFrom(env.VOICE_STUN_URLS ?? 'stun:stun.l.google.com:19302');
  const turn = urlsFrom(env.VOICE_TURN_URLS ?? '');
  const secret = env.VOICE_TURN_SECRET;

  if (stun.some((url) => !url.startsWith('stun:'))) {
    throw new Error('VOICE_STUN_URLS must contain stun: URLs');
  }
  if (turn.some((url) => !/^turns?:/.test(url)) || Boolean(turn.length) !== Boolean(secret)) {
    throw new Error('Configure VOICE_TURN_URLS and VOICE_TURN_SECRET together');
  }

  return (userId: string) => {
    const servers: IceServer[] = stun.length ? [{ urls: stun }] : [];
    if (turn.length && secret) {
      const username = `${Math.floor(Date.now() / 1000) + 3600}:${userId}`;
      const credential = createHmac('sha1', secret).update(username).digest('base64');
      servers.push({ urls: turn, username, credential });
    }
    return servers;
  };
};
