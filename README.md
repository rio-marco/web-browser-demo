# Central Gmail Screenshot Capture

The React app accepts a fixed allowlist of Gmail message URLs. The Node.js server queues jobs and sends them to the operator's regular, authenticated Chrome profile through a private loopback WebSocket bridge. Visitors do not install the extension and do not use their own browser session for Gmail.

## Stack
- Frontend: React + Vite + TypeScript + Tailwind CSS + Lucide React
- Backend: Node.js + Express + TypeScript
- Chrome integration: operator-installed Manifest V3 extension + private WebSocket bridge + Chrome DevTools Protocol
- Optional fallback: Playwright (Chromium)
- Screenshots: actual PNG captures of the selected browser page

## What it does
1. Validates requests against exact, operator-configured Gmail message URLs.
2. Processes remote requests sequentially through a bounded central job queue and uses the operator's existing Gmail session.
3. Opens the message in an existing Gmail tab, verifies the requested message identifier, prepares images, and captures with CDP.
4. Returns each PNG only to its requesting browser using a per-job capability token. Image bytes stay in memory briefly and expire automatically.
5. Keeps capture history locally in each requesting browser. It stores URL/attempt metadata, never screenshot data.
6. Keeps the Playwright URL preparation workflow in the backend for internal/optional use:
   - Wait for webpage loading
   - Expand collapsible sections (safe/limited heuristics)
   - Load lazy images by scrolling through the page
   - Verify full-page capture readiness
7. Displays the real PNG in the preview UI (zoom/fit controls).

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

## Install the Chrome extension on the central PC only

1. In Chrome, open `chrome://extensions`.
2. Enable **Developer mode** to load the unpacked extension (this is only required for unpacked extensions).
3. Click **Load unpacked** and select this exact directory:

   ```text
   /home/bitrix131/Ronak/web-browser-demo/extension
   ```

4. Start the server and open `chrome://extensions` → the extension's **Details** → **Extension options**.
5. Set the bridge URL (normally `ws://127.0.0.1:3002`) and the same random token configured as `EXTENSION_BRIDGE_TOKEN` in the server `.env`.
6. Keep Chrome signed in to the intended Gmail account. The extension reconnects to the local backend automatically.

Only the central PC requires Chrome and this extension. Remote users need no extension, Developer mode, Playwright, or Gmail login.

The extension needs the `tabs`, `scripting`, `debugger`, and `storage` permissions. Chrome shows a prominent debugger permission warning. It does not read or copy cookies, tokens, passwords, or profile data. After changing extension files, reload it from `chrome://extensions`.

## Configure
Copy `.env.example` to `.env` and set at least:
- `VITE_API_BASE_URL` – browser-reachable backend URL; for the stated LAN setup use `http://192.168.0.131:3001`.
- `HOST` and `PORT` – backend HTTP bind address/port (`0.0.0.0:3001` for the LAN setup).
- `ALLOWED_FRONTEND_ORIGINS` – comma-separated exact browser origins (include `http://192.168.0.131:5173`).
- `CAPTURE_ALLOWED_CLIENT_CIDRS` – trusted client network CIDRs (default includes `192.168.0.0/24` and loopback).
- `APPROVED_GMAIL_URLS` – comma-separated, exact approved message URLs, e.g. `APPROVED_GMAIL_URLS="https://mail.google.com/mail/u/0/#inbox/<message-id>"`. Quote this value because `.env` treats `#` as a comment marker.
- `EXTENSION_BRIDGE_HOST` / `EXTENSION_BRIDGE_PORT` – loopback listener only; default `127.0.0.1:3002`.
- `EXTENSION_BRIDGE_TOKEN` – random secret of at least 32 characters, shared only with the central extension's options page. Generate with `openssl rand -hex 32`.
- `CAPTURE_JOB_TIMEOUT_MS` – whole queue + capture timeout (default 120 seconds).
- `CAPTURE_QUEUE_MAX_SIZE`, `CAPTURE_JOB_RETENTION_MS`, `CAPTURE_MAX_RETAINED_JOBS`, `CAPTURE_MAX_MEMORY_BYTES`, `MAX_SCREENSHOT_BYTES`.
- Legacy internal Playwright settings: `HEADLESS`, `NAVIGATION_TIMEOUT_MS`, `IMAGE_LOAD_TIMEOUT_MS`, `SCREENSHOT_TIMEOUT_MS`, `MAX_PAGE_HEIGHT_PX`, `MAX_CONCURRENT_SESSIONS`, `SESSION_EXPIRATION_MS`, and `SCREENSHOT_DIR`.
- `CLIENT_ORIGIN` remains a compatibility fallback when `ALLOWED_FRONTEND_ORIGINS` is unset.

## Run (development)
```bash
npm run dev
```
- Frontend: http://192.168.0.131:5173
- Backend: http://192.168.0.131:3001
- The extension bridge is only reachable on the central PC at `127.0.0.1:3002`; do not expose or forward this port.
- Open Gmail in the central Chrome profile and verify the extension is connected in the app status indicators.
- Remote computers on the trusted LAN open the frontend URL, paste an approved message URL, and click **Capture Screenshot**.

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

These Playwright endpoints remain available only to local server tools and tests; requests from other LAN clients are rejected. The remote URL form never calls them.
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
- Gmail authentication is detected in an existing tab in the central Chrome profile. If Gmail is signed out, the request fails with a clear error; the system never opens a login browser or requests credentials from visitors.
- The extension navigates only an existing Gmail tab and only to a URL independently revalidated against the server's approved list. Arbitrary hostnames, Gmail inbox/search URLs, and private IP destinations are rejected.
- Chrome cookies are never copied or passed to the backend. The extension reads the current Gmail page through Chrome tab APIs and CDP.
- Capture history is stored locally in the app browser and contains only the URL, hostname, last attempt time, status, and attempt count.
- The internal Playwright implementation uses its own persistent Chromium profile and cannot see the login in regular Chrome. It is not called by the central capture URL form.
- The app never asks for or stores website passwords.

## Security protections
- Gmail requests require HTTPS, the exact `mail.google.com` hostname, an approved message-route shape, and exact membership in `APPROVED_GMAIL_URLS`.
- Capture APIs require an allowed frontend Origin and a client IP in `CAPTURE_ALLOWED_CLIENT_CIDRS`; request rate and body size are limited.
- Every queued job has a unique owner capability. Status, cancellation, and image delivery require that capability, preventing other browser sessions from retrieving the result.
- The extension bridge binds to loopback, authenticates the extension using a random token, and is not reachable over the LAN.
- Jobs are serialized against one browser, time out, can be cancelled, and expire. Screenshot bytes are memory-only and are not written to screenshot files or localStorage.
- Do not log email content, cookies, Gmail credentials, or the extension token.
- The LAN CIDR is the trust boundary: anyone on that configured network can request captures of URLs in the explicit allowlist. Do not approve messages that should not be shared with those users.

## Limitations and deployment
- The backend and the Chrome extension must run on the same central PC, and Chrome must remain open and signed in.
- The backend uses in-memory jobs; restarting it drops queued/in-progress jobs. Results expire after the configured retention period.
- Large or very long Gmail pages may exceed Chrome CDP or configured screenshot-size limits.
- This demo is intended for a trusted private network. For external internet access, use a secure HTTPS public endpoint or VPN/reverse proxy, enforce authentication at that boundary, and keep the extension bridge bound to loopback. Never expose port 3002 publicly.

## Manual Chrome verification

Automated tests validate backend URL policy, queue and ownership behavior, extension logic, client polling, and the optional Playwright fallback. Complete these Chrome-specific checks on the central PC after loading the unpacked extension:

1. Configure the backend `.env`, including an approved test Gmail message URL and a random extension bridge token.
2. Start the backend and frontend; load/reload the extension on the central PC and save the matching bridge URL/token in Extension options.
3. Open Gmail in the central Chrome profile, open the exact approved message, and verify both connection indicators say **Connected**.
4. From a different computer on the configured LAN, open `http://192.168.0.131:5173`, submit the approved URL, and verify queue/progress and the returned screenshot.
5. Click **Refresh** and confirm it submits a new job to the central server. Submit concurrent requests and confirm they run one at a time.
6. Sign out of Gmail in the central profile and retry; the app should report the central authentication error without opening a login page.
7. Confirm a URL not in `APPROVED_GMAIL_URLS` is rejected and another browser session cannot retrieve a job's status/image without its owner token.
