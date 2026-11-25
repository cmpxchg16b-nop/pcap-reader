import type { AnalysisProgressListener } from './progress';
import type { DataSource, VoIPAnalyzeResult } from './types';

export interface VoIPAnalyzer {
  analyze(dataSources: DataSource[], onProgress?: AnalysisProgressListener): Promise<VoIPAnalyzeResult>;
}
