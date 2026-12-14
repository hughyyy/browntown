/**
 * A deliberately small IndexedDB cache for things the server has no route to
 * read back: waveform peaks (`FR-20`) and the last transcript state a
 * `transcription.updated` frame delivered (`FR-22`). Every helper degrades to
 * "no cache" when IndexedDB is unavailable or blocked, never throws at a
 * call site.
 */
import type { TranscriptState } from "./types";

const DB_NAME = "browntown-chat";
const DB_VERSION = 1;

export type CacheStore = "waveforms" | "transcripts";

export interface WaveformRecord {
  attachmentId: number;
  peaks: number[];
}

export interface TranscriptRecord extends TranscriptState {
  attachmentId: number;
}

let opening: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (opening !== null) return opening;
  opening = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("waveforms")) {
        db.createObjectStore("waveforms", { keyPath: "attachmentId" });
      }
      if (!db.objectStoreNames.contains("transcripts")) {
        db.createObjectStore("transcripts", { keyPath: "attachmentId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return opening;
}

function run<T>(
  store: CacheStore,
  mode: IDBTransactionMode,
  action: (objectStore: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  return openDatabase().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (db === null) {
          resolve(undefined);
          return;
        }
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, mode);
        } catch {
          resolve(undefined);
          return;
        }
        const request = action(transaction.objectStore(store));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(undefined);
      }),
  );
}

export async function readRecord<T>(store: CacheStore, key: number): Promise<T | undefined> {
  return run<T>(store, "readonly", (objectStore) => objectStore.get(key) as IDBRequest<T>);
}

export async function writeRecord(
  store: CacheStore,
  value: WaveformRecord | TranscriptRecord,
): Promise<void> {
  await run<IDBValidKey>(store, "readwrite", (objectStore) => objectStore.put(value));
}

export async function readAllTranscripts(): Promise<TranscriptRecord[]> {
  const rows = await run<TranscriptRecord[]>("transcripts", "readonly", (objectStore) =>
    objectStore.getAll() as IDBRequest<TranscriptRecord[]>,
  );
  return rows ?? [];
}
