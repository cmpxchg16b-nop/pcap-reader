import type { DataSource, VoIPAnalyzeResult } from './types';

export interface VoIPAnalyzer {
  analyze(dataSources: DataSource[]): Promise<VoIPAnalyzeResult>;
}
