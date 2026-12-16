import type { BrowserContext, Page } from 'playwright';

export type StepStatus = 'pending' | 'running' | 'completed' | 'warning' | 'failed';
export type StepId = 'load' | 'expand' | 'images' | 'prepare';

export interface StepState {
  id: StepId;
  label: string;
  status: StepStatus;
  message?: string;
}

export interface ProgressEvent {
  step?: StepId;
  status?: StepStatus;
  message?: string;
  finalUrl?: string;
  authRequired?: boolean;
  loginUrl?: string;
  captureReady?: boolean;
  error?: string;
  done?: boolean;
}

export interface ScreenshotMeta {
  captureId: string;
  screenshotUrl: string;
  width: number;
  height: number;
  capturedAt: string;
  finalUrl: string;
  sourceUrl: string;
  warnings: string[];
  filePath: string;
}

export interface CaptureSession {
  id: string;
  sourceUrl: string;
  finalUrl?: string;
  status: 'idle' | 'preparing' | 'ready' | 'capturing' | 'refreshing' | 'completed' | 'failed' | 'auth_required';
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
  context?: BrowserContext;
  page?: Page;
  userDataDir?: string;
  authRequired: boolean;
  loginAvailable: boolean;
  warnings: string[];
  error?: string;
  steps: StepState[];
  screenshot?: ScreenshotMeta;
  listeners: Set<(event: ProgressEvent) => void>;
  busy: boolean;
}

export interface CaptureStatusResponse {
  captureId: string;
  status: CaptureSession['status'];
  sourceUrl: string;
  finalUrl?: string;
  authRequired: boolean;
  loginAvailable: boolean;
  warnings: string[];
  error?: string;
  screenshot?: Omit<ScreenshotMeta, 'filePath'>;
  steps: StepState[];
}
