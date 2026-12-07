import { BigArchive, BigEntry, BigMagic, EntryStatus } from './bigArchive';
import { ShpPaletteOverride } from './eaTextures';

const DB_NAME = 'ea-big-editor-session-db';
const DB_VERSION = 1;
const STORE_NAME = 'session';
const SESSION_KEY = 'current';
const SOURCE_FILE_KEY = 'sourceFile';
const SESSION_FLAG_KEY = 'ea_big_session_active';
const MERGE_MODAL_FLAG_KEY = 'ea_big_merge_modal_open';

export interface PersistedViewerState {
  activeTab: 'text' | 'hex' | 'preview' | 'manage';
  selectedImageIdx: number;
  imageListScrollLeft?: number;
  paletteOverride: ShpPaletteOverride;
  scaleMultiplier: 1 | 2 | 4;
  fitMode: 'stretch' | 'contain';
}

interface StoredEntryRecord {
  id: string;
  name: string;
  originalName: string;
  offset: number;
  originalOffset: number;
  size: number;
  originalSize: number;
  status: EntryStatus;
  data?: Uint8Array | null;
}

export interface StoredSessionSnapshot {
  savedAt: number;
  archiveMeta: {
    fileName: string;
    magic: BigMagic;
    declaredSize: number;
    actualFileSize: number;
    headerEnd: number;
    sizeLittleEndian: boolean;
    tocLittleEndian: boolean;
    warnings: string[];
  };
  entries: StoredEntryRecord[];
  selectedId: string | null;
  activeEntryId: string | null;
  activeEntryData: Uint8Array | null;
  visitedIds: string[];
  mobilePane: 'list' | 'inspector';
  searchQuery: string;
  filterMode: 'all' | 'changed' | 'text';
  viewerState: PersistedViewerState;
}

export interface RestoredSession {
  archive: BigArchive;
  selectedId: string | null;
  activeEntryId: string | null;
  activeEntryData: Uint8Array | null;
  visitedIds: string[];
  mobilePane: 'list' | 'inspector';
  searchQuery: string;
  filterMode: 'all' | 'changed' | 'text';
  viewerState: PersistedViewerState;
  missingSourceFile: boolean;
}

export function isSessionActiveFlagSet(): boolean {
  try {
    return window.sessionStorage.getItem(SESSION_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSessionActiveFlag(active: boolean): void {
  try {
    if (active) {
      window.sessionStorage.setItem(SESSION_FLAG_KEY, '1');
    } else {
      window.sessionStorage.removeItem(SESSION_FLAG_KEY);
    }
  } catch {
    // Ignore storage access restrictions
  }
}

export function setMergeModalOpenFlag(open: boolean): void {
  try {
    if (open) {
      window.sessionStorage.setItem(MERGE_MODAL_FLAG_KEY, '1');
    } else {
      window.sessionStorage.removeItem(MERGE_MODAL_FLAG_KEY);
    }
  } catch {
    // Ignore storage access restrictions
  }
}

export function consumeMergeModalOpenFlag(): boolean {
  try {
    const wasOpen = window.sessionStorage.getItem(MERGE_MODAL_FLAG_KEY) === '1';
    window.sessionStorage.removeItem(MERGE_MODAL_FLAG_KEY);
    return wasOpen;
  } catch {
    return false;
  }
}

function openSessionDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(db: IDBDatabase, key: string, value: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function idbGet<T>(db: IDBDatabase, key: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbDelete(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

const MAX_SESSION_SOURCE_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

let lastSavedSourceFile: File | null = null;
let inFlightSourceFile: File | null = null;
let inFlightSourceSave: Promise<boolean> | null = null;
let sessionEpoch = 0;

export async function saveSourceFileToSession(file: File | undefined): Promise<boolean> {
  if (!file) return false;
  if (file === lastSavedSourceFile) return true;
  if (file.size > MAX_SESSION_SOURCE_FILE_BYTES) return false;
  if (inFlightSourceFile === file && inFlightSourceSave) {
    return inFlightSourceSave;
  }

  const epochAtStart = sessionEpoch;
  inFlightSourceFile = file;

  const task = (async () => {
    const db = await openSessionDb();
    if (!db) return false;
    try {
      if (epochAtStart !== sessionEpoch) return false;
      const ok = await idbPut(db, SOURCE_FILE_KEY, file);
      if (ok && epochAtStart === sessionEpoch) {
        lastSavedSourceFile = file;
      }
      return ok;
    } finally {
      db.close();
      if (inFlightSourceFile === file) {
        inFlightSourceFile = null;
        inFlightSourceSave = null;
      }
    }
  })();

  inFlightSourceSave = task;
  return task;
}

export async function loadSourceFileFromSession(
  expectedName?: string,
  expectedSize?: number
): Promise<File | null> {
  if (inFlightSourceSave) {
    try {
      await inFlightSourceSave;
    } catch {
      // Ignore error and check IDB anyway
    }
  }
  const db = await openSessionDb();
  if (!db) return null;
  try {
    const file = await idbGet<File>(db, SOURCE_FILE_KEY);
    if (!file) return null;
    if (expectedName && file.name !== expectedName) return null;
    if (expectedSize !== undefined && expectedSize > 16 && file.size !== expectedSize) return null;
    await file.slice(0, Math.min(16, file.size)).arrayBuffer();
    lastSavedSourceFile = file;
    return file;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function saveSessionSnapshot(
  archive: BigArchive,
  state: {
    selectedId: string | null;
    activeEntryData: Uint8Array | null;
    visitedIds: Set<string>;
    mobilePane: 'list' | 'inspector';
    searchQuery: string;
    filterMode: 'all' | 'changed' | 'text';
    viewerState: PersistedViewerState;
  }
): Promise<void> {
  const epochAtStart = sessionEpoch;
  setSessionActiveFlag(true);
  const db = await openSessionDb();
  if (!db) return;

  try {
    const storedEntries: StoredEntryRecord[] = archive.entries.map((e) => ({
      id: e.id,
      name: e.name,
      originalName: e.originalName,
      offset: e.offset,
      originalOffset: e.originalOffset,
      size: e.size,
      originalSize: e.originalSize,
      status: e.status,
      data: e.status === 'modified' || e.status === 'added' ? e.data : null,
    }));

    const activeDataToStore =
      state.activeEntryData && state.activeEntryData.length <= 24 * 1024 * 1024
        ? state.activeEntryData
        : null;

    const snapshot: StoredSessionSnapshot = {
      savedAt: Date.now(),
      archiveMeta: {
        fileName: archive.fileName,
        magic: archive.magic,
        declaredSize: archive.declaredSize,
        actualFileSize: archive.actualFileSize,
        headerEnd: archive.headerEnd,
        sizeLittleEndian: archive.sizeLittleEndian,
        tocLittleEndian: archive.tocLittleEndian,
        warnings: archive.warnings,
      },
      entries: storedEntries,
      selectedId: state.selectedId,
      activeEntryId: state.selectedId,
      activeEntryData: activeDataToStore,
      visitedIds: Array.from(state.visitedIds),
      mobilePane: state.mobilePane,
      searchQuery: state.searchQuery,
      filterMode: state.filterMode,
      viewerState: state.viewerState,
    };

    if (epochAtStart !== sessionEpoch) return;
    await idbPut(db, SESSION_KEY, snapshot);
  } finally {
    db.close();
  }

  if (epochAtStart === sessionEpoch && archive.sourceFile) {
    await saveSourceFileToSession(archive.sourceFile);
  }
}

export async function restoreSessionSnapshot(): Promise<RestoredSession | null> {
  if (!isSessionActiveFlagSet()) return null;
  const db = await openSessionDb();
  if (!db) return null;

  try {
    const snapshot = await idbGet<StoredSessionSnapshot>(db, SESSION_KEY);
    if (!snapshot) return null;

    let sourceFile = await idbGet<File>(db, SOURCE_FILE_KEY);
    if (sourceFile) {
      // Verify File handle is still readable on Android Chrome after tab discard
      try {
        await sourceFile.slice(0, Math.min(16, sourceFile.size)).arrayBuffer();
        lastSavedSourceFile = sourceFile;
      } catch {
        sourceFile = null;
      }
    }

    const entries: BigEntry[] = snapshot.entries.map((rec) => ({
      id: rec.id,
      name: rec.name,
      originalName: rec.originalName,
      offset: rec.offset,
      originalOffset: rec.originalOffset,
      size: rec.size,
      originalSize: rec.originalSize,
      data: rec.data ? new Uint8Array(rec.data) : null,
      originalData: null,
      status: rec.status,
    }));

    const activeEntryData = snapshot.activeEntryData
      ? new Uint8Array(snapshot.activeEntryData)
      : null;

    const archive: BigArchive = {
      ...snapshot.archiveMeta,
      entries,
      sourceFile: sourceFile ?? undefined,
    };

    return {
      archive,
      selectedId: snapshot.selectedId,
      activeEntryId: snapshot.activeEntryId,
      activeEntryData,
      visitedIds: snapshot.visitedIds,
      mobilePane: snapshot.mobilePane,
      searchQuery: snapshot.searchQuery,
      filterMode: snapshot.filterMode,
      viewerState: snapshot.viewerState,
      missingSourceFile: !sourceFile && snapshot.archiveMeta.actualFileSize > 16,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function clearSessionSnapshot(): Promise<void> {
  sessionEpoch++;
  setSessionActiveFlag(false);
  lastSavedSourceFile = null;
  inFlightSourceFile = null;
  inFlightSourceSave = null;
  const db = await openSessionDb();
  if (!db) return;
  try {
    await idbDelete(db, SESSION_KEY);
    await idbDelete(db, SOURCE_FILE_KEY);
  } finally {
    db.close();
  }
}
