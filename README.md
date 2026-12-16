# Website Screenshot Capture (Local Demo)

A functional local demo that captures full-page PNG screenshots from an existing Chrome tab, with a separate Playwright fallback.

## Stack
- Frontend: React + Vite + TypeScript + Tailwind CSS + Lucide React
- Backend: Node.js + Express + TypeScript
- Chrome integration: unpacked Manifest V3 extension + Chrome DevTools Protocol
- Optional fallback: Playwright (Chromium)
- Screenshots: actual PNG captures of the selected browser page

## What it does
1. Finds the submitted URL in an existing tab in the current Chrome window; it never creates or navigates a tab.
2. Captures that existing tab using the Chrome DevTools Protocol, including safe expansion, lazy-image loading, layout stabilization, and a full-page clip.
3. Refreshes by capturing the latest content in the same tab without reloading or navigating it.
4. Detects Gmail sign-in state from the actual Gmail tab. When Gmail is signed out, it asks the user to sign in there and does not open a login page.
5. Keeps a local capture history of submitted URLs, attempt time/count, and outcome in browser localStorage. It does not store screenshots or page/authentication data, and removes credential/token URL components before saving.
6. Keeps the Playwright URL preparation workflow in the backend for internal/optional use:
   - Wait for webpage loading
   - Expand collapsible sections (safe/limited heuristics)
   - Load lazy images by scrolling through the page
   - Verify full-page capture readiness
6. Displays the real PNG in the preview UI (zoom/fit controls).

## Project structure
```text
website-screenshot-demo/
  client/                 # React UI
  server/                 # Express API + Playwright automation
  extension/              # Chrome Manifest V3 extension
  screenshots/            # Generated PNGs (runtime)
  .env.example
  package.json            # workspace scripts
```

## Setup
```bash
npm install
npx playwright install chromium
```

> `npm install` also attempts to install Playwright Chromium. On Linux you may need system deps (`npx playwright install --with-deps chromium`) with sudo.

## Install the Chrome extension

1. In Chrome, open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this exact directory:

   ```text
   /home/bitrix131/Ronak/web-browser-demo/extension
   ```

4. Start the app and open it in the same Chrome profile at `http://localhost:5173` (or `http://192.168.0.131:5173`), then reload the app page.
5. Open the URL to capture in a tab in that Chrome window. Paste the same URL into the app and click **Capture Screenshot**.

The extension needs the `tabs`, `scripting`, `debugger` and HTTP/HTTPS host permissions to match open tabs, inspect page state and capture through CDP. Chrome will show a prominent debugger permission warning. The extension does not read or copy browser cookies and does not ask for passwords. It operates only when the user requests capture or refresh from the app. After changing extension files, reload it from `chrome://extensions` and reload the app page.

## Configure
Copy `.env.example` to `.env` (optional). Key settings:
- `HOST` (default `0.0.0.0`, binds HTTP front-end and API for LAN access)
- `PORT` (default 3001)
- `CLIENT_ORIGIN` (default http://localhost:5173)
- `HEADLESS` (`true`/`false`) – controls only the Playwright fallback; **Open login browser** opens a visible fallback browser when sign-in is needed
- `NAVIGATION_TIMEOUT_MS`, `IMAGE_LOAD_TIMEOUT_MS`, `SCREENSHOT_TIMEOUT_MS`
- `MAX_PAGE_HEIGHT_PX`, `MAX_CONCURRENT_SESSIONS`, `SESSION_EXPIRATION_MS`
- `SCREENSHOT_DIR`

## Run (development)
```bash
npm run dev
```
- Frontend: http://localhost:5173 or http://192.168.0.131:5173
- Backend: http://localhost:3001 or http://192.168.0.131:3001
- Both dev servers bind to all interfaces via `HOST=0.0.0.0`; change `HOST` in `.env` if needed.

## Build / quality
```bash
npm run typecheck
npm run lint
npm run test
npm run test:extension
npm run build
npm run test:e2e
```

`npm run test:e2e` exercises the internal Playwright implementation against a real local fixture page. The unpacked extension must still be manually loaded and exercised in Chrome (see manual verification below).

## Internal Playwright API

These endpoints remain available for backend use and tests. The React URL form does not call them.
- `POST /api/captures/prepare` – start preparation `{ url }`
- `GET /api/captures/:captureId/events` – SSE progress stream
- `GET /api/captures/:captureId/status` – session/status snapshot
- `POST /api/captures/:captureId/screenshot` – capture full-page PNG
- `POST /api/captures/:captureId/refresh` – reload same URL/session and recapture
- `GET /api/captures/:captureId/image` – serve generated PNG
- `POST /api/captures/:captureId/login` – open/login helper for authenticated sites
- `POST /api/captures/:captureId/resume` – resume preparation after login
- `DELETE /api/captures/:captureId` – cleanup session/files

## Gmail and authentication
- Gmail authentication is detected in the actual matching `mail.google.com` tab. An authenticated Gmail tab is captured in place. If it is signed out, sign in manually in that same Chrome tab and retry; the extension will not open another Google login page.
- Chrome cookies are never copied or passed to the backend. The extension reads the current page through Chrome's tab APIs and CDP.
- Capture history is stored locally in the app browser and contains only the URL, hostname, last attempt time, status, and attempt count.
- The internal Playwright implementation uses its own persistent Chromium profile and cannot see the login in regular Chrome. It is not called by the URL form and is never a substitute for Chrome capture.
- The app never asks for or stores website passwords.

## Security protections
- Only `http`/`https` URLs accepted.
- Blocks localhost/private/link-local/metadata/internal hosts and resolved private IPs (SSRF mitigation).
- DNS resolution checked before navigation; navigation requests are restricted to HTTP(S).
- Rate limiting on capture endpoints.
- Playwright session expiration + cleanup; fallback screenshot files are served only by capture ID. Chrome-mode PNG data is returned to the local app preview and is not stored by the backend.
- No credentials/cookies/session files exposed via API.
- Chrome capture acts only on an existing HTTP/HTTPS tab matching the submitted URL; the extension service worker accepts requests only from configured local app origins.

## Limitations
- Some sites block automation/bot traffic or require special access.
- Cross-origin iframes, virtualized/infinite-scroll content, canvas-heavy pages, and anti-bot protections may capture partially.
- Very long Chrome pages may exceed Chrome's CDP/image-size limits; the extension reports capture errors rather than substituting a viewport screenshot.
- The extension bridge is configured for `localhost:5173`, `127.0.0.1:5173`, and `192.168.0.131:5173`. Other app origins require updating both extension origin allowlists and the manifest content-script matches.
- This is a local demo, not a hardened multi-tenant production service.

## Manual Chrome verification

Automated checks validate the MV3 manifest, Gmail-state logic, client interaction, and Playwright fallback. Complete these Chrome-specific checks after loading the unpacked extension:

1. Keep the React app and Chrome extension installed in the same Chrome profile.
2. Open a normal multi-section webpage, paste its URL into the app, capture it, and verify the preview dimensions and full-page image.
3. Click **Refresh**, confirm the webpage does not reload or navigate, and verify a new screenshot is shown.
4. With Gmail signed in, paste the open Gmail URL and capture it. Sign out in that tab and retry; the app should ask for sign-in in that existing tab without opening another login page. Sign back in there and retry.
5. If Chrome reports that the debugger could not attach, close DevTools for the target tab and retry.
