import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// The Content Security Policy goes in a meta tag because GitHub Pages can't set headers (DEC-025).
// Vite's dev server injects inline scripts, so the policy is added only to the production build.
const CSP = [
  "default-src 'self'",
  // Cloudflare Turnstile, the human check on the login screen after a lock (TLP-005).
  "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' https://cognito-idp.eu-central-1.amazonaws.com https://*.execute-api.eu-central-1.amazonaws.com https://api.pwnedpasswords.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'tlpass-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

export default defineConfig({
  base: process.env.TLPASS_BASE ?? '/',
  plugins: [react(), csp()],
  // amazon-cognito-identity-js expects Node's global object.
  define: { global: 'globalThis' },
  build: { sourcemap: false, target: 'es2022' },
  test: { environment: 'node', include: ['src/**/*.test.ts', 'src/**/*.test.tsx'], setupFiles: ['src/test-setup.ts'] },
});
