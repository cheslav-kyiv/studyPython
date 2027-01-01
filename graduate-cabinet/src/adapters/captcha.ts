export interface Captcha { siteKey: string; verify(token: string, ip: string): Promise<boolean> }

/** Cloudflare Turnstile. Недоступність сервісу = відмова (fail closed). */
export const turnstile = (siteKey: string, secret: string): Captcha => ({
  siteKey,
  async verify(token, ip) {
    try {
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({ secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(5000),
      });
      return ((await res.json()) as { success?: boolean }).success === true;
    } catch {
      return false;
    }
  },
});
