import { defineConfig } from '@playwright/test';

// Runs against the offline build: tlpass-api's cmd/local and a fake login.
// Set TLPASS_E2E_URL to run the same tests against a deployed portal instead (real Cognito needs TOTP codes).
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  use: {
    baseURL: process.env.TLPASS_E2E_URL ?? 'http://localhost:5173',
    permissions: ['clipboard-read', 'clipboard-write'],
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  webServer: process.env.TLPASS_E2E_URL
    ? undefined
    : [
        { command: 'go run ./cmd/local', cwd: process.env.TLPASS_API_DIR ?? '../tlpass-api', port: 8787, reuseExistingServer: true, timeout: 120_000 },
        { command: 'npm run dev:offline -- --port 5173 --strictPort', port: 5173, reuseExistingServer: true },
      ],
});
