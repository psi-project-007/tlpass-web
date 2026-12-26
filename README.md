# tlpass-web

> **Pre-alpha: do not store real passwords.** Nothing here has been audited yet, and the app and its data format can still change.

The TLPass web portal, built with React, Vite and TypeScript. It's where you sign up, unlock your vault and manage your passwords in the browser.

All encryption happens in your browser through [`@psi-project-007/tlpass-crypto`](https://github.com/psi-project-007/tlpass-crypto). The portal sends the server only the Auth Hash and encrypted data, never your master password or a key that can decrypt.

## How it fits

| Repository | Role |
| --- | --- |
| tlpass-crypto | The cryptography, published as `@psi-project-007/tlpass-crypto` |
| **tlpass-web** (this one) | The web portal |
| tlpass-api | The API (Go Lambda handlers), which stores only encrypted data |
| tlpass-infra | The AWS infrastructure (CDK in Go) |

## Demo scope

The client demo (DEC-024) covers signup with the breach check, two-step login with an authenticator app, the recovery key, login, lock, unlock and auto-lock, and entries: add, list, search, view, copy, edit, Trash and the password generator. Email verification, recovery flows, sessions, import and sync come next.

The dev portal is served from S3 through CloudFront in `tlpass-dev` (DEC-026). On every merge to `main`, the deploy workflow reads the `tlpass-dev` stack outputs for the build settings, uploads `dist` to the bucket and clears the CloudFront cache. The portal URL is the stack output `AppUrl`.

## Develop

Installing needs a GitHub token with `read:packages` for `@psi-project-007/tlpass-crypto` (see its README).

```sh
npm ci
npm run dev:offline   # fake login and tlpass-api's local server (run `go run ./cmd/local` in tlpass-api)
npm test              # unit tests
npm run e2e           # the demo path and the signup tests in Chromium, starting both servers itself
```

The signup tests (`e2e/signup.spec.ts`) also run against the dev stack: start `npm run dev` with the dev values, then `TLPASS_E2E_URL=http://localhost:5173 npx playwright test signup.spec.ts`. They stub the breach check unless `TLPASS_E2E_LIVE_HIBP=1`.

CI runs the browser tests in two lanes: tests tagged `@waits`, which mostly sleep through real timers, and the rest. Tag a new test `@waits` when it waits about 30 seconds or more of real time. The `test` check (`e2e` after a dev deploy) fails unless every test ran in one lane and passed; a skipped test fails it too.

To run against the dev stack instead, put the three values above in `.env.development.local` as `VITE_API_URL`, `VITE_USER_POOL_ID` and `VITE_USER_POOL_CLIENT_ID`, then `npm run dev`.

## Licence

[AGPL-3.0](LICENSE).

## Security

Please don't report vulnerabilities in public issues. Follow the [security policy](https://github.com/psi-project-007/.github/blob/main/SECURITY.md).
