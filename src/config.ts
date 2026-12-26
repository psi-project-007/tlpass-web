// Values from the tlpass-dev stack outputs. They are not secret.
export const config = {
  apiUrl: (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, ''),
  userPoolId: import.meta.env.VITE_USER_POOL_ID ?? '',
  userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID ?? '',
  // "offline" talks to tlpass-api's cmd/local with a fake login, for development without AWS.
  offline: import.meta.env.VITE_AUTH === 'offline',
  // The Turnstile site key for the human check after a login lock (TLP-005). Without one the
  // portal uses Cloudflare's always-pass test key, as dev and the e2e tests do; a deployed
  // production build must set its own.
  turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY || '1x00000000000000000000AA',
};
