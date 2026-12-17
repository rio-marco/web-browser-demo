import type { AddressInfo } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config/env.js';
import {
  type ExtensionCaptureResult,
  receiveExtensionAcknowledgement,
  receiveExtensionProgress,
  receiveExtensionResult,
  setExtensionConnection,
} from './centralCaptureQueue.js';

function parseJobResult(message: Record<string, unknown>): ExtensionCaptureResult | undefined {
  if (typeof message.jobId !== 'string') return undefined;
  const captureRequestId = typeof message.captureRequestId === 'string'
    && /^[A-Za-z0-9_-]{1,80}$/.test(message.captureRequestId)
    ? message.captureRequestId
    : undefined;
  const result = message.result && typeof message.result === 'object'
    ? message.result as Record<string, unknown>
    : undefined;
  const error = message.error && typeof message.error === 'object'
    ? message.error as Record<string, unknown>
    : undefined;
  if (result) {
    return {
      jobId: message.jobId,
      captureRequestId,
      result: {
        dataUrl: typeof result.dataUrl === 'string' ? result.dataUrl : '',
        width: typeof result.width === 'number' ? result.width : 0,
        height: typeof result.height === 'number' ? result.height : 0,
        finalUrl: typeof result.finalUrl === 'string' ? result.finalUrl : '',
        capturedAt: typeof result.capturedAt === 'string' ? result.capturedAt : '',
        warnings: Array.isArray(result.warnings) ? result.warnings.map(String) : [],
      },
    };
  }
  if (error) {
    return {
      jobId: message.jobId,
      captureRequestId,
      error: {
        code: typeof error.code === 'string' ? error.code : undefined,
        message: typeof error.message === 'string' ? error.message : undefined,
      },
    };
  }
  return { jobId: message.jobId, captureRequestId, error: { code: 'INVALID_RESPONSE' } };
}

function isValidToken(candidate: unknown): candidate is string {
  if (typeof candidate !== 'string' || candidate.length !== config.extensionBridgeToken.length) return false;
  const expected = Buffer.from(config.extensionBridgeToken);
  const provided = Buffer.from(candidate);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export async function startExtensionBridge() {
  if (config.extensionBridgeToken.length < 32) {
    throw new Error('EXTENSION_BRIDGE_TOKEN must be configured with at least 32 characters before the server can start.');
  }
  if (config.extensionBridgeHost !== '127.0.0.1' && config.extensionBridgeHost !== '::1' && config.extensionBridgeHost !== 'localhost') {
    throw new Error('The Chrome extension bridge must bind to loopback and must not be exposed to the network.');
  }

  console.info('[central-capture]', {
    captureRequestId: undefined,
    queueJobId: undefined,
    stage: 'bridge.listen',
    elapsedMs: 0,
    status: 'started',
  });
  const wss = new WebSocketServer({
    host: config.extensionBridgeHost,
    port: config.extensionBridgePort,
    maxPayload: Math.ceil(config.maxScreenshotBytes * 2),
    perMessageDeflate: false,
  });
  let activeSocket: WebSocket | undefined;

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    wss.once('error', onError);
    wss.once('listening', () => {
      wss.off('error', onError);
      resolve();
    });
  });
  console.info('[central-capture]', {
    captureRequestId: undefined,
    queueJobId: undefined,
    stage: 'bridge.listen',
    elapsedMs: 0,
    status: 'completed',
  });
  wss.on('error', () => console.error('[central-capture]', {
    captureRequestId: undefined,
    queueJobId: undefined,
    stage: 'bridge.listen',
    elapsedMs: 0,
    status: 'failed',
    errorCode: 'BRIDGE_LISTENER_ERROR',
  }));

  wss.on('connection', (socket) => {
    let authenticated = false;
    const connectedAt = Date.now();
    console.info('[central-capture]', {
      captureRequestId: undefined,
      queueJobId: undefined,
      stage: 'bridge.connection',
      elapsedMs: 0,
      status: 'started',
    });
    const authTimeout = setTimeout(() => {
      console.error('[central-capture]', {
        captureRequestId: undefined,
        queueJobId: undefined,
        stage: 'bridge.authentication',
        elapsedMs: Date.now() - connectedAt,
        status: 'failed',
        errorCode: 'BRIDGE_AUTH_TIMEOUT',
      });
      socket.close(4001, 'Authentication required');
    }, 5000);

    socket.on('message', (raw) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        socket.close(4002, 'Invalid message');
        return;
      }

      if (!authenticated) {
        if (message.type !== 'AUTH' || !isValidToken(message.token)) {
          console.error('[central-capture]', {
            captureRequestId: undefined,
            queueJobId: undefined,
            stage: 'bridge.authentication',
            elapsedMs: Date.now() - connectedAt,
            status: 'failed',
            errorCode: 'BRIDGE_AUTH_FAILED',
          });
          socket.close(4003, 'Unauthorized');
          return;
        }
        authenticated = true;
        clearTimeout(authTimeout);
        if (activeSocket && activeSocket !== socket) activeSocket.close(4004, 'Replaced by a new bridge connection');
        activeSocket = socket;
        setExtensionConnection((outgoing) => {
          if (socket.readyState !== WebSocket.OPEN) throw new Error('Extension bridge is not open.');
          socket.send(JSON.stringify(outgoing));
        });
        console.info('[central-capture]', {
          captureRequestId: undefined,
          queueJobId: undefined,
          stage: 'bridge.authentication',
          elapsedMs: Date.now() - connectedAt,
          status: 'completed',
        });
        socket.send(JSON.stringify({ type: 'BRIDGE_READY' }));
        return;
      }

      if (message.type === 'JOB_RECEIVED' && typeof message.jobId === 'string') {
        receiveExtensionAcknowledgement(
          message.jobId,
          typeof message.captureRequestId === 'string' ? message.captureRequestId : undefined,
        );
        return;
      }
      if (message.type === 'PING') {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'PONG' }));
        return;
      }
      if (message.type === 'JOB_PROGRESS' && typeof message.jobId === 'string' && typeof message.progress === 'string') {
        receiveExtensionProgress(message.jobId, message.progress, {
          captureRequestId: typeof message.captureRequestId === 'string' ? message.captureRequestId : undefined,
          stage: typeof message.stage === 'string' ? message.stage : undefined,
          status: message.status === 'started' || message.status === 'completed' || message.status === 'failed'
            ? message.status
            : undefined,
          tabId: Number.isInteger(message.tabId) ? Number(message.tabId) : undefined,
          elapsedMs: Number.isFinite(message.elapsedMs) ? Number(message.elapsedMs) : undefined,
          errorCode: typeof message.errorCode === 'string' ? message.errorCode : undefined,
        });
        return;
      }
      if (message.type === 'JOB_RESULT' && typeof message.jobId === 'string') {
        const result = parseJobResult(message);
        if (result) receiveExtensionResult(result);
      }
    });

    socket.on('close', () => {
      clearTimeout(authTimeout);
      if (authenticated) {
        console.warn('[central-capture]', {
          captureRequestId: undefined,
          queueJobId: undefined,
          stage: 'bridge.connection',
          elapsedMs: Date.now() - connectedAt,
          status: 'failed',
          errorCode: 'CENTRAL_EXTENSION_DISCONNECTED',
        });
      }
      if (activeSocket === socket) {
        activeSocket = undefined;
        setExtensionConnection(undefined);
      }
    });
    socket.on('error', () => {
      console.error('[central-capture]', {
        captureRequestId: undefined,
        queueJobId: undefined,
        stage: 'bridge.connection',
        elapsedMs: Date.now() - connectedAt,
        status: 'failed',
        errorCode: 'BRIDGE_SOCKET_ERROR',
      });
      if (activeSocket === socket) {
        activeSocket = undefined;
        setExtensionConnection(undefined);
      }
    });
  });

  const address = wss.address() as AddressInfo;
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => {
      setExtensionConnection(undefined);
      wss.close(() => resolve());
      for (const client of wss.clients) client.close(1001, 'Server shutting down');
    }),
  };
}
