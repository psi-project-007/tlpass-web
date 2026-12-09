// Values from the tlpass-dev stack outputs. They are not secret.
export const config = {
  apiUrl: (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, ''),
  userPoolId: import.meta.env.VITE_USER_POOL_ID ?? '',
  userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID ?? '',
  // "offline" talks to tlpass-api's cmd/local with a fake login, for development without AWS.
  offline: import.meta.env.VITE_AUTH === 'offline',
};
