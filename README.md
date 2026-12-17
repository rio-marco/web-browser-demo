# Central Universal Website Screenshot Capture

The React app accepts public HTTP and HTTPS website URLs. The Node.js server queues jobs and sends them to the operator's regular, authenticated Chrome profile through a private loopback WebSocket bridge. Visitors do not install the extension or use their own browser session.

## Stack
- Frontend: React + Vite + TypeScript + Tailwind CSS + Lucide React
- Backend: Node.js + Express + TypeScript
- Chrome integration: operator-installed Manifest V3 extension + private WebSocket bridge + Chrome DevTools Protocol
- Optional fallback: Playwright (Chromium)
- Screenshots: actual PNG captures of the selected browser page

## What it does
1. Validates public HTTP/HTTPS website URLs and safely preserves paths, queries, and fragments.
2. Processes remote requests sequentially through a bounded central job queue and uses the operator's existing Chrome profile.
3. Reuses the most recently active matching tab or creates an inactive temporary tab, detects login state, prepares the page, and captures with CDP.
4. Returns each PNG only to its requesting browser using a per-job capability token. Image bytes stay in memory briefly and expire automatically.
5. Keeps capture history locally in each requesting browser. It stores URL/attempt metadata, never screenshot data.
6. Keeps the Playwright URL preparation workflow in the backend for internal/optional use:
   - Wait for webpage loading
   - Expand collapsible sections (safe/limited heuristics)
   - Load lazy images by scrolling through the page
   - Verify full-page capture readiness
7. Displays the real PNG in the preview UI (zoom/fit controls).

Central Chrome preparation expands native details, accessible/Bootstrap disclosure controls, and clearly labeled Show More / Read More buttons only when they can be classified safely. It scrolls within bounded limits for lazy content and images, waits for animations and layout stabilization, and restores the original scroll position. Action-like controls and controls inside forms are left unchanged.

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
6. Keep Chrome signed in to the websites you want to capture. The extension reconnects to the local backend automatically.

Only the central PC requires Chrome and this extension. Remote users need no extension, Developer mode, Playwright, or website login.

The extension needs the `tabs`, `scripting`, `debugger`, and `storage` permissions. Chrome shows a prominent debugger permission warning. It does not read or copy cookies, tokens, passwords, or profile data. After changing extension files, reload it from `chrome://extensions`.

## Configure
Copy `.env.example` to `.env` and set at least:
- `VITE_API_BASE_URL` – browser-reachable backend URL; for the stated LAN setup use `http://192.168.0.131:3001`.
- `HOST` and `PORT` – backend HTTP bind address/port (`0.0.0.0:3001` for the LAN setup).
- `ALLOWED_FRONTEND_ORIGINS` – comma-separated exact browser origins (include `http://192.168.0.131:5173`).
- `CAPTURE_ALLOWED_CLIENT_CIDRS` – trusted client network CIDRs (default includes `192.168.0.0/24` and loopback).
- `EXTENSION_BRIDGE_HOST` / `EXTENSION_BRIDGE_PORT` – loopback listener only; default `127.0.0.1:3002`.
- `EXTENSION_BRIDGE_TOKEN` – random secret of at least 32 characters, shared only with the central extension's options page. Generate with `openssl rand -hex 32`.
- `CAPTURE_JOB_TIMEOUT_MS` – whole queue + capture timeout (default 120 seconds); the extension applies smaller per-stage deadlines and returns stage-specific failures instead of extending this limit.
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
- Keep target websites signed in in the central Chrome profile and verify the extension is connected in the app status indicators.
- Remote computers on the trusted LAN open the frontend URL, paste a public website URL, and click **Capture Screenshot**.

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

## Website login detection
- Captures reuse the most recently active matching website tab in the central Chrome profile when possible. A temporary inactive tab is created only when no matching tab is open; only that temporary tab is closed afterward.
- Login detection uses final URLs, common sign-in paths, password/email forms, and reliable site-specific DOM indicators.
- `LOGIN_REQUIRED` stops capture when a login page or authentication form is detected. `UNKNOWN` allows capture only by the default capture policy and is shown in screenshot warnings.
- Chrome cookies and credentials are never copied or passed to the backend.
- Capture history is stored locally in the app browser and contains only the URL, hostname, last attempt time, status, and attempt count.
- The internal Playwright implementation uses its own persistent Chromium profile and cannot see the login in regular Chrome. It is not called by the central capture URL form.
- The app never asks for or stores website passwords.

## Security protections
- Only valid HTTP/HTTPS public URLs are accepted. Malformed URLs, embedded credentials, private IP literals, and blocked DNS targets are rejected.
- Capture APIs require an allowed frontend Origin and a client IP in `CAPTURE_ALLOWED_CLIENT_CIDRS`; request rate and body size are limited.
- Every queued job has a unique owner capability. Status, cancellation, and image delivery require that capability, preventing other browser sessions from retrieving the result.
- The extension bridge binds to loopback, authenticates the extension using a random token, and is not reachable over the LAN.
- Jobs are serialized against one browser, time out, can be cancelled, and expire. Screenshot bytes are memory-only and are not written to screenshot files or localStorage.
- Central capture diagnostics include request/job IDs, stage, tab ID when known, elapsed time, and status/error codes. They do not include page URLs, DOM text, screenshots, cookies, Gmail credentials, or the extension token.
- The LAN CIDR is the trust boundary: anyone on that configured network can submit capture URLs. Do not submit protected or sensitive pages that should not be shared with those users.

## Limitations and deployment
- The backend and the Chrome extension must run on the same central PC, and Chrome must remain open and signed in.
- The backend uses in-memory jobs; restarting it drops queued/in-progress jobs. Results expire after the configured retention period.
- Large or very long website pages may exceed Chrome CDP or configured screenshot-size limits.
- Background tabs are captured through Chrome DevTools Protocol without activating them. If Chrome refuses debugger attachment or throttles a background page, the capture fails rather than bringing that page to the foreground.
- This demo is intended for a trusted private network. For external internet access, use a secure HTTPS public endpoint or VPN/reverse proxy, enforce authentication at that boundary, and keep the extension bridge bound to loopback. Never expose port 3002 publicly.

## Manual Chrome verification

Automated tests validate backend URL policy, queue and ownership behavior, extension logic, client polling, and the optional Playwright fallback. Complete these Chrome-specific checks on the central PC after loading the unpacked extension:

1. Configure the backend `.env`, including a random extension bridge token.
2. Start the backend and frontend; load/reload the extension on the central PC and save the matching bridge URL/token in Extension options.
3. Open target websites in the central Chrome profile, sign in if needed, and verify both connection indicators say **Connected**.
4. Leave the capture app as the active central Chrome tab and open the requested site in another tab. Submit its URL from the app and confirm that the matching tab is reused, the app stays active, and no existing tab is closed.
5. Test a URL not open in Chrome. Confirm an inactive temporary tab is created for capture and only that temporary tab is closed afterward.
6. For Gmail, capture the Inbox, open an email manually in the central profile, then click **Refresh** in the capture app. Confirm the new screenshot and new history entry use the current message fragment while the old history screenshot remains available.
7. Select an older history entry and confirm its URL is restored and its previous screenshot is compared with a new capture without creating another history record.
8. Submit captures concurrently and confirm they run one at a time.
9. Navigate to a login-required website in the central profile and retry; the app should report login required without opening or submitting credentials.
10. Confirm malformed/private URLs are rejected and another browser session cannot retrieve a job's status/image without its owner token.
