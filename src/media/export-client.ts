import type { MediaTaskState } from './types';
import type { MediaTaskSummary, MediaWorkerResponse, MediaWorkerStart } from '../workers/media-worker-protocol';

interface ExportCallbacks {
  onState: (state: MediaTaskState) => void;
  onSummary: (summary: MediaTaskSummary) => void;
  onError: (error: { code: string; message: string }) => void;
}

/** Streams Worker chunks into a Blob without using MediaSource or probing MSE support. */
export class MediaExportSession {
  private callbacks: ExportCallbacks = { onState: () => undefined, onSummary: () => undefined, onError: () => undefined };
  private worker: Worker | null = null;
  private taskId: string | null = null;
  private chunks: ArrayBuffer[] = [];
  private fileName = '';
  private mimeType = '';
  private objectUrl: string | null = null;
  private revokeTimer: ReturnType<typeof setTimeout> | null = null;

  public start(request: MediaWorkerStart, callbacks: ExportCallbacks): void {
    this.dispose();
    this.taskId = request.taskId;
    this.callbacks = callbacks;
    this.callbacks.onState('checking');
    if (typeof Worker === 'undefined') {
      this.callbacks.onState('unsupported');
      this.callbacks.onError({ code: 'worker-unavailable', message: 'This browser cannot start a media export Worker.' });
      return;
    }
    this.worker = new Worker(new URL('../workers/media-worker.ts', import.meta.url));
    this.worker.onmessage = (event: MessageEvent<MediaWorkerResponse>) => {
      if (event.data.taskId !== this.taskId) return;
      const message = event.data;
      if (message.type === 'state') {
        this.callbacks.onState(message.state);
      } else if (message.type === 'export-start') {
        this.fileName = message.fileName;
        this.mimeType = message.mimeType;
      } else if (message.type === 'export-chunk') {
        this.chunks.push(message.data);
      } else if (message.type === 'complete') {
        const actualBytes = this.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
        if (!message.summary.output || message.summary.output.byteLength !== actualBytes) {
          this.callbacks.onState('failed');
          this.callbacks.onError({ code: 'export-size-mismatch', message: 'The exported chunks do not match the declared file size.' });
          this.dispose();
          return;
        }
        const blob = new Blob(this.chunks, { type: this.mimeType });
        const url = URL.createObjectURL(blob);
        this.objectUrl = url;
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = this.fileName;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        this.revokeTimer = setTimeout(() => {
          if (this.objectUrl === url) {
            URL.revokeObjectURL(url);
            this.objectUrl = null;
          }
        }, 1000);
        this.callbacks.onSummary(message.summary);
        this.callbacks.onState('ready');
        this.worker?.terminate();
        this.worker = null;
        this.chunks = [];
      } else if (message.type === 'error') {
        this.callbacks.onState(message.error.code === 'file-content-unavailable' ? 'needs-files' : 'failed');
        this.callbacks.onError(message.error);
        this.dispose();
      }
    };
    this.worker.onerror = (event) => {
      this.callbacks.onState('failed');
      this.callbacks.onError({ code: 'media-worker-failed', message: event.message || 'Media export worker failed.' });
      this.dispose();
    };
    this.worker.postMessage(request);
  }

  public dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.taskId = null;
    this.chunks = [];
    if (this.revokeTimer) clearTimeout(this.revokeTimer);
    this.revokeTimer = null;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }
}
