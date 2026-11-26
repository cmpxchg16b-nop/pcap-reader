import { withAnalysisResultDefaults } from './analyzers/types';
import type { VoIPAnalyzeResult } from './analyzers/types';

const DATABASE_NAME = 'pcap-reader.analysis-results';
const DATABASE_VERSION = 1;
const RESULT_STORE = 'results';
let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RESULT_STORE)) request.result.createObjectStore(RESULT_STORE);
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open the analysis result database.'));
    request.onblocked = () => reject(new Error('Opening the analysis result database was blocked by another tab.'));
  }).catch((error) => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

export async function saveAnalysisResult(projectId: string, result: VoIPAnalyzeResult): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(RESULT_STORE, 'readwrite');
    transaction.objectStore(RESULT_STORE).put(result, projectId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not save the analysis result.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving the analysis result was aborted.'));
  });
}

export async function loadAnalysisResult(projectId: string): Promise<VoIPAnalyzeResult | null> {
  const database = await openDatabase();
  return new Promise<VoIPAnalyzeResult | null>((resolve, reject) => {
    const transaction = database.transaction(RESULT_STORE, 'readonly');
    const request = transaction.objectStore(RESULT_STORE).get(projectId);
    request.onsuccess = () => {
      const saved = request.result as VoIPAnalyzeResult | undefined;
      resolve(saved ? withAnalysisResultDefaults(saved) : null);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not read the saved analysis result.'));
  });
}

export async function deleteAnalysisResult(projectId: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(RESULT_STORE, 'readwrite');
    transaction.objectStore(RESULT_STORE).delete(projectId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not delete the analysis result.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Deleting the analysis result was aborted.'));
  });
}
