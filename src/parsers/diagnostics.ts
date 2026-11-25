import type { AnalysisDiagnostic, DiagnosticSeverity } from '../analyzers/types';

export const DEFAULT_DIAGNOSTIC_LIMIT = 200;

/** Bounds persisted diagnostics so hostile captures cannot create unbounded result state. */
export class DiagnosticCollector {
  readonly items: AnalysisDiagnostic[] = [];
  private omitted = 0;

  public constructor(private readonly limit = DEFAULT_DIAGNOSTIC_LIMIT) {}

  public add(diagnostic: AnalysisDiagnostic): void {
    if (this.items.length < this.limit) {
      this.items.push(diagnostic);
    } else {
      this.omitted += 1;
    }
  }

  public info(sourceId: string, code: string, message: string, packetIndex?: number, byteOffset?: number): void {
    this.add({ severity: 'info', code, sourceId, message, packetIndex, byteOffset });
  }

  public warning(sourceId: string, code: string, message: string, packetIndex?: number, byteOffset?: number): void {
    this.add({ severity: 'warning', code, sourceId, message, packetIndex, byteOffset });
  }

  public error(sourceId: string, code: string, message: string, packetIndex?: number, byteOffset?: number): void {
    this.add({ severity: 'error', code, sourceId, message, packetIndex, byteOffset });
  }

  public finish(): AnalysisDiagnostic[] {
    if (this.omitted > 0) {
      const last = this.items[this.items.length - 1];
      if (last) {
        this.items[this.items.length - 1] = {
          severity: 'warning' satisfies DiagnosticSeverity,
          code: 'diagnostics.overflow',
          sourceId: last.sourceId,
          message: `${this.omitted} additional diagnostics were omitted.`,
        };
      }
    }
    return this.items;
  }
}
