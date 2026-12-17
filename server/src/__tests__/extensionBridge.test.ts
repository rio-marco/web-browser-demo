import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { config } from '../config/env.js';
import {
  clearCentralCaptureJobsForTests,
  createCentralCaptureJob,
  getCentralCaptureStatus,
  getCentralCaptureJob,
} from '../services/centralCaptureQueue.js';
import { startExtensionBridge } from '../services/extensionBridge.js';

const bridgeToken = 'a'.repeat(64);
const approvedUrl = 'https://mail.google.com/mail/u/0/#inbox/18c1abcdef123456';
let server: Awaited<ReturnType<typeof startExtensionBridge>> | undefined;
let originalPort: number;
let originalToken: string;

function waitForMessage(socket: WebSocket, type: string) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}.`)), 3000);
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (message.type !== type) return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
}

afterEach(async () => {
  clearCentralCaptureJobsForTests();
  if (server) await server.close();
  server = undefined;
  config.extensionBridgePort = originalPort;
  config.extensionBridgeToken = originalToken;
});

describe('private extension bridge', () => {
  it('authenticates the local extension, dispatches jobs, receives results, and tracks disconnects', async () => {
    originalPort = config.extensionBridgePort;
    originalToken = config.extensionBridgeToken;
    config.extensionBridgePort = 0;
    config.extensionBridgeToken = bridgeToken;
    server = await startExtensionBridge();

    const rejected = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const rejectedClose = new Promise<number>((resolve) => rejected.once('close', (code) => resolve(code)));
    await new Promise<void>((resolve) => rejected.once('open', resolve));
    rejected.send(JSON.stringify({ type: 'AUTH', token: 'wrong-token' }));
    expect(await rejectedClose).toBe(4003);

    const extension = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const readyMessage = waitForMessage(extension, 'BRIDGE_READY');
    await new Promise<void>((resolve) => extension.once('open', resolve));
    extension.send(JSON.stringify({ type: 'AUTH', token: bridgeToken }));
    await readyMessage;

    const job = createCentralCaptureJob(approvedUrl, 'CURRENT_PAGE');
    const captureMessage = await waitForMessage(extension, 'CAPTURE_JOB');
    expect(captureMessage).toMatchObject({
      jobId: job.jobId,
      captureRequestId: job.captureRequestId,
      url: approvedUrl,
      captureMode: 'CURRENT_PAGE',
    });
    extension.send(JSON.stringify({
      type: 'JOB_RECEIVED',
      jobId: job.jobId,
      captureRequestId: job.captureRequestId,
    }));
    extension.send(JSON.stringify({
      type: 'JOB_PROGRESS',
      jobId: job.jobId,
      captureRequestId: job.captureRequestId,
      progress: 'Capturing page',
      stage: 'screenshot.capture',
      status: 'started',
      tabId: 17,
      elapsedMs: 1200,
    }));

    extension.send(JSON.stringify({
      type: 'JOB_RESULT',
      jobId: job.jobId,
      captureRequestId: job.captureRequestId,
      result: {
        dataUrl: 'data:image/png;base64,cG5n',
        width: 900,
        height: 600,
        finalUrl: approvedUrl,
        capturedAt: new Date().toISOString(),
        warnings: [],
      },
    }));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(getCentralCaptureJob(job.jobId, job.ownerToken).status).toBe('COMPLETED');
    expect(extension.readyState).toBe(WebSocket.OPEN);

    const disconnected = new Promise<void>((resolve) => extension.once('close', () => resolve()));
    extension.close();
    await disconnected;
    expect(getCentralCaptureStatus().chromeConnected).toBe(false);

    const reconnected = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const reconnectedReady = waitForMessage(reconnected, 'BRIDGE_READY');
    await new Promise<void>((resolve) => reconnected.once('open', resolve));
    reconnected.send(JSON.stringify({ type: 'AUTH', token: bridgeToken }));
    await reconnectedReady;
    expect(getCentralCaptureStatus().chromeConnected).toBe(true);
    reconnected.close();
  });
});
