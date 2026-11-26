import type { MediaDiagnostic, MediaPlaybackMode, MediaTaskState } from './types';
import type { MediaPlaybackWireCandidate, MediaTaskSummary, MediaWorkerResponse, MediaWorkerStart } from '../workers/media-worker-protocol';

interface MseCallbacks {
  onState: (state: MediaTaskState) => void;
  onSummary: (summary: MediaTaskSummary) => void;
  onError: (error: { code: string; message: string }) => void;
}

function exactBuffer(data: ArrayBuffer): ArrayBuffer { return data.slice(0); }

/** One generation owns its Worker, MediaSource and Object URL. No stale task can append into a new selection. */
export class MsePlaybackSession {
  private worker: Worker | null = null;
  private mediaSource: MediaSource | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private objectUrl: string | null = null;
  private taskId: string | null = null;
  private chain: Promise<void> = Promise.resolve();
  private durationMs = 0;
  private summary: MediaTaskSummary | null = null;
  private fragmentDiagnostics: MediaDiagnostic[] = [];
  private appendedFragments = 0;
  private skippedFragments = 0;
  private selectedCandidate: MediaPlaybackWireCandidate | null = null;
  private playbackMode: MediaPlaybackMode = 'video';
  private disposed = false;
  private generation = 0;

  public constructor(private readonly video: HTMLVideoElement, private readonly callbacks: MseCallbacks) {}

  public start(request: MediaWorkerStart): void {
    this.dispose(false);
    this.disposed = false;
    const generation = this.generation;
    this.taskId = request.taskId;
    this.playbackMode = request.playbackMode ?? 'video';
    this.summary = null;
    this.fragmentDiagnostics = [];
    this.appendedFragments = 0;
    this.skippedFragments = 0;
    this.selectedCandidate = null;
    this.durationMs = 0;
    this.chain = Promise.resolve();
    this.callbacks.onState('checking');
    if (typeof Worker === 'undefined' || typeof MediaSource === 'undefined') {
      this.callbacks.onState('unsupported');
      this.callbacks.onError({ code: 'mse-unavailable', message: 'This browser does not expose the required Worker and MediaSource APIs.' });
      return;
    }
    this.worker = new Worker(new URL('../workers/media-worker.ts', import.meta.url));
    this.worker.onmessage = (event: MessageEvent<MediaWorkerResponse>) => {
      if (event.data.taskId !== this.taskId || this.disposed) return;
      if (event.data.type === 'state') {
        if (event.data.state !== 'ready') this.callbacks.onState(event.data.state);
        return;
      }
      if (event.data.type === 'error') {
        const needsFiles = event.data.error.code === 'file-content-unavailable';
        this.callbacks.onState(needsFiles ? 'needs-files' : event.data.error.code.includes('unsupported') ? 'unsupported' : 'failed');
        this.callbacks.onError(event.data.error);
        this.dispose(false);
        return;
      }
      this.chain = this.chain.then(() => this.handle(event.data, generation)).catch((error: unknown) => {
        if (this.disposed || generation !== this.generation) return;
        const code = error instanceof Error && error.name === 'NotSupportedError' ? 'mse-not-supported' : 'mse-append-failed';
        this.callbacks.onState(code === 'mse-not-supported' ? 'unsupported' : 'failed');
        this.callbacks.onError({ code, message: error instanceof Error ? error.message : String(error) });
        this.dispose(false);
      });
    };
    this.worker.onerror = (event) => {
      if (this.disposed) return;
      this.callbacks.onState('failed');
      this.callbacks.onError({ code: 'media-worker-failed', message: event.message || 'Media worker failed.' });
      this.dispose(false);
    };
    this.worker.postMessage(request);
  }

  private async handle(message: MediaWorkerResponse, generation: number): Promise<void> {
    if (this.disposed || generation !== this.generation) return;
    if (message.type === 'playback-candidates') {
      this.callbacks.onState('checking');
      const supported = message.candidates.filter((item) => MediaSource.isTypeSupported(item.mimeType));
      if (supported.length === 0) {
        const mimeTypes = message.candidates.map((item) => item.mimeType).join(' | ') || 'none';
        throw new DOMException(`No MSE container/MIME candidate is supported: ${mimeTypes}`, 'NotSupportedError');
      }
      const failures: string[] = [];
      for (const candidate of supported) {
        this.selectedCandidate = candidate;
        this.durationMs = candidate.durationMs;
        this.appendedFragments = 0;
        this.skippedFragments = 0;
        try {
          const media = new MediaSource();
          this.mediaSource = media;
          this.objectUrl = URL.createObjectURL(media);
          this.video.src = this.objectUrl;
          await new Promise<void>((resolve) => media.addEventListener('sourceopen', () => resolve(), { once: true }));
          if (this.disposed || generation !== this.generation || !this.mediaSource) return;
          this.sourceBuffer = this.mediaSource.addSourceBuffer(candidate.mimeType);
          this.sourceBuffer.mode = 'segments';
          this.callbacks.onState('appending');
          if (candidate.initialization) await this.append(exactBuffer(candidate.initialization), generation);
          for (const fragment of candidate.fragments) await this.appendMediaFragment(fragment, generation);
          if (candidate.fragments.length > 0 && this.appendedFragments === 0) throw new Error('No media fragment could be appended.');
          return;
        } catch (error) {
          if (this.disposed || generation !== this.generation) return;
          const detail = error instanceof Error ? error.message : String(error);
          failures.push(`${candidate.mimeType}: ${detail}`);
          this.fragmentDiagnostics.push({ severity: 'warning', code: 'mse.candidate-rejected', message: `${candidate.mimeType} was rejected after the initial capability hint; the next candidate will be attempted. ${detail}` });
          this.releaseMedia();
        }
      }
      throw new Error(`All MSE candidates failed: ${failures.join(' | ')}`);
    }
    if (message.type === 'complete') {
      if (this.disposed || generation !== this.generation) return;
      if (this.selectedCandidate?.fragments.length && this.appendedFragments === 0) {
        throw new Error('No media fragment could be appended; playback is not marked ready.');
      }
      const playback = this.selectedCandidate ? {
        mode: this.playbackMode,
        container: this.selectedCandidate.container,
        mimeType: this.selectedCandidate.mimeType,
        durationMs: this.selectedCandidate.durationMs,
      } : undefined;
      const summary = { ...message.summary, playback, diagnostics: [...message.summary.diagnostics, ...this.fragmentDiagnostics] };
      this.summary = summary;
      this.callbacks.onSummary(summary);
      if (this.mediaSource && this.mediaSource.readyState === 'open') {
        if (this.durationMs > 0) this.mediaSource.duration = this.durationMs / 1000;
        this.mediaSource.endOfStream();
      }
      this.callbacks.onState('ready');
      this.worker?.terminate();
      this.worker = null;
    }
  }

  private async appendMediaFragment(fragment: { sequence: number; trackId: number; data: ArrayBuffer }, generation: number): Promise<void> {
    try {
      await this.append(exactBuffer(fragment.data), generation);
      this.appendedFragments += 1;
    } catch (error) {
      this.skippedFragments += 1;
      this.fragmentDiagnostics.push({
        severity: 'warning',
        code: 'mse.fragment-skipped',
        message: `MSE fragment ${fragment.sequence} for track ${fragment.trackId} was skipped; later fragments will still be attempted. ${error instanceof Error ? error.message : String(error)}`,
        trackId: String(fragment.trackId),
      });
    }
  }

  private async append(data: ArrayBuffer, generation: number): Promise<void> {
    const buffer = this.sourceBuffer;
    if (!buffer || this.disposed || generation !== this.generation) return;
    if (buffer.updating) await this.waitForUpdate(buffer);
    if (this.disposed || generation !== this.generation) return;
    buffer.appendBuffer(data);
    await this.waitForUpdate(buffer);
  }
  private waitForUpdate(buffer: SourceBuffer): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        buffer.removeEventListener('updateend', updated);
        buffer.removeEventListener('error', failed);
        buffer.removeEventListener('abort', failed);
      };
      const updated = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error('SourceBuffer append failed or was aborted.')); };
      buffer.addEventListener('updateend', updated);
      buffer.addEventListener('error', failed);
      buffer.addEventListener('abort', failed);
    });
  }

  public async play(): Promise<void> {
    try {
      await this.video.play();
      this.callbacks.onState('playing');
    } catch (error) {
      this.callbacks.onState('ready');
      this.callbacks.onError({ code: 'autoplay-rejected', message: error instanceof Error ? error.message : 'Playback requires a user gesture.' });
    }
  }

  private releaseMedia(): void {
    this.sourceBuffer = null;
    this.mediaSource = null;
    this.selectedCandidate = null;
    this.video.pause();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.video.removeAttribute('src');
    this.video.load();
  }

  public dispose(notify = true): void {
    if (notify && !this.disposed) this.callbacks.onState('cancelled');
    this.disposed = true;
    this.generation += 1;
    this.taskId = null;
    this.worker?.terminate();
    this.worker = null;
    this.releaseMedia();
  }
}
