export type CaptureErrorCode = 'unsupported-capture-format' | 'invalid-capture-header' | 'capture-read-failed';

/** Fatal file-level failure; packet-local damage uses diagnostics instead. */
export class CaptureParseError extends Error {
  public constructor(
    public readonly code: CaptureErrorCode,
    public readonly sourceId: string,
    public readonly sourceName: string,
    message: string,
  ) {
    super(message);
    this.name = 'CaptureParseError';
  }
}
