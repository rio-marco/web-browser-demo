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
}

export interface CaptureStatus {
  captureId: string;
  status: 'idle' | 'preparing' | 'ready' | 'capturing' | 'refreshing' | 'completed' | 'failed' | 'auth_required';
  sourceUrl: string;
  finalUrl?: string;
  authRequired: boolean;
  loginAvailable: boolean;
  warnings: string[];
  error?: string;
  screenshot?: ScreenshotMeta;
  steps: StepState[];
}

export interface ChromeCaptureResult {
  tabId: number;
  dataUrl: string;
  width: number;
  height: number;
  sourceUrl: string;
  finalUrl: string;
  capturedAt: string;
  warnings: string[];
}

export type CentralCaptureJobStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
export type CentralCaptureMode = 'REQUESTED_URL' | 'CURRENT_PAGE';

export interface CentralCaptureStatus {
  backendConnected: boolean;
  chromeConnected: boolean;
  queueLength: number;
  processing: boolean;
}

export interface CentralCaptureJob {
  jobId: string;
  captureRequestId: string;
  status: CentralCaptureJobStatus;
  queuePosition: number;
  progress: string;
  error?: string;
  errorCode?: string;
  sourceUrl: string;
  finalUrl?: string;
  width?: number;
  height?: number;
  capturedAt?: string;
  warnings: string[];
  createdAt: string;
  ownerToken?: string;
}

export type CaptureHistoryStatus = 'pending' | 'success' | 'failed';

export interface SavedScreenshotMeta {
  captureId: string;
  width: number;
  height: number;
  capturedAt: string;
  finalUrl: string;
  sourceUrl: string;
  warnings: string[];
}

export interface CaptureHistoryEntry {
  id: string;
  url: string;
  hostname: string;
  lastAttemptedAt: string;
  status: CaptureHistoryStatus;
  captureCount: number;
  screenshotId?: string;
  screenshot?: SavedScreenshotMeta;
}
