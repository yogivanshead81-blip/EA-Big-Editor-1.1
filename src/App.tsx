import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Combine,
  Download,
  FilePlus,
  FolderOpen,
  Loader2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { AddFileModal } from './components/AddFileModal';
import { DownloadLocationModal, DownloadTarget } from './components/DownloadLocationModal';
import { EntryInspector } from './components/EntryInspector';
import { HeaderInfoModal } from './components/HeaderInfoModal';
import { MergePartsModal } from './components/MergePartsModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { useOnlineStatus } from './hooks/usePWAInstall';
import {
  BigArchive,
  BigEntry,
  RepackOptions,
  RepackPartData,
  RepackProgress,
  cleanupStaleOpfsMergeFiles,
  createExtensionZipFromEntryBytes,
  createZipFromArchiveBlob,
  detectEntryKind,
  formatBytes,
  formatHexOffset,
  getBaseName,
  packBigArchiveBlobAsync,
  parseBigArchiveFromFile,
  readBigEntryData,
  splitBlobIntoRepackPartsAsync,
} from './lib/bigArchive';
import {
  PersistedViewerState,
  clearSessionSnapshot,
  consumeMergeModalOpenFlag,
  loadSourceFileFromSession,
  restoreSessionSnapshot,
  saveSessionSnapshot,
  saveSourceFileToSession,
  setMergeModalOpenFlag,
} from './lib/sessionRecovery';

type FilterMode = 'all' | 'changed' | 'text';
type MobilePane = 'list' | 'inspector';

const ENTRIES_PER_PAGE = 50;

interface ReadyRepackDownload {
  blob: Blob;
  url: string;
  fileName: string;
  size: number;
}

interface ReadyRepackPart extends RepackPartData {
  url: string;
  downloaded?: boolean;
}

function toSafeBlobPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  return bytes.slice();
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  const revokeDelayMs = blob.size >= 10 * 1024 * 1024 ? 60000 : 5000;
  setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Terjadi kesalahan memori atau rendering.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#0B1120] text-slate-100 p-6">
          <div className="w-full max-w-md rounded-2xl border border-rose-800/70 bg-[#111827] p-6 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-xl bg-rose-950/60 border border-rose-800/70 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6 text-rose-400" />
            </div>
            <h1 className="text-lg font-bold text-white">Terjadi Gangguan Saat Memproses Berkas</h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              {this.state.message || 'Memori perangkat penuh atau format berkas terlalu besar untuk diproses sekaligus.'}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Pulihkan Aplikasi</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppContent() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listScrollTopRef = useRef<number>(0);
  const windowScrollYRef = useRef<number>(0);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const selectTimerRef = useRef<number | null>(null);
  const loadingIndicatorTimerRef = useRef<number | null>(null);
  const isOnline = useOnlineStatus();
  const [isDownloadingBundle, setIsDownloadingBundle] = useState(false);

  const [archive, setArchive] = useState<BigArchive | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeEntryData, setActiveEntryData] = useState<Uint8Array | null>(null);
  const [isReadingEntry, setIsReadingEntry] = useState(false);
  const [visitedIds, setVisitedIds] = useState<Set<string>>(() => new Set());
  const [loadingEntryId, setLoadingEntryId] = useState<string | null>(null);
  const [isInspectorBusy, setIsInspectorBusy] = useState(false);

  const reattachInputRef = useRef<HTMLInputElement>(null);
  const restoredActiveEntryRef = useRef<{ id: string; data: Uint8Array } | null>(null);
  const viewerStateRef = useRef<PersistedViewerState>({
    activeTab: 'text',
    selectedImageIdx: 0,
    paletteOverride: 'auto',
    scaleMultiplier: 1,
    fitMode: 'stretch',
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [mobilePane, setMobilePane] = useState<MobilePane>('list');
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isPacking, setIsPacking] = useState(false);
  const [packingProgress, setPackingProgress] = useState<RepackProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [restoredViewerState, setRestoredViewerState] = useState<PersistedViewerState | undefined>(undefined);
  const [needsSourceReattach, setNeedsSourceReattach] = useState(false);

  const [modalMode, setModalMode] = useState<'info' | 'repack' | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [reopenedMergeAfterReload, setReopenedMergeAfterReload] = useState(false);
  const [offlineBannerDismissed, setOfflineBannerDismissed] = useState(false);
  const [repackDownload, setRepackDownload] = useState<ReadyRepackDownload | null>(null);
  const [repackParts, setRepackParts] = useState<ReadyRepackPart[] | null>(null);
  const [downloadTarget, setDownloadTarget] = useState<DownloadTarget | null>(null);
  const repackDownloadUrlRef = useRef<string | null>(null);
  const repackPartUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (consumeMergeModalOpenFlag()) {
      setReopenedMergeAfterReload(true);
      setShowMergeModal(true);
    }
  }, []);

  useEffect(() => {
    setMergeModalOpenFlag(showMergeModal);
  }, [showMergeModal]);

  useEffect(() => {
    if (isOnline) {
      setOfflineBannerDismissed(false);
    }
  }, [isOnline]);

  const clearRepackDownload = useCallback(() => {
    if (repackDownloadUrlRef.current) {
      URL.revokeObjectURL(repackDownloadUrlRef.current);
      repackDownloadUrlRef.current = null;
    }
    if (repackPartUrlsRef.current.length > 0) {
      for (const u of repackPartUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      repackPartUrlsRef.current = [];
    }
    setRepackDownload(null);
    setRepackParts(null);
  }, []);

  const openRepackDownloadDialog = useCallback(() => {
    if (!repackDownload) return;
    setDownloadTarget({
      blob: repackDownload.blob,
      url: repackDownload.url,
      fileName: repackDownload.fileName,
      size: repackDownload.size,
      description: 'Arsip .big hasil kemas ulang',
    });
  }, [repackDownload]);

  const openRepackPartDialog = useCallback((part: ReadyRepackPart) => {
    setRepackParts((prev) =>
      prev
        ? prev.map((p) => (p.partIndex === part.partIndex ? { ...p, downloaded: true } : p))
        : prev
    );
    setDownloadTarget({
      blob: part.blob,
      url: part.url,
      fileName: part.fileName,
      size: part.size,
      description: `Potongan Part ${part.partIndex}/${part.totalParts}`,
    });
  }, []);

  useEffect(() => {
    return () => {
      if (selectTimerRef.current !== null) window.clearTimeout(selectTimerRef.current);
      if (loadingIndicatorTimerRef.current !== null) window.clearTimeout(loadingIndicatorTimerRef.current);
      if (repackDownloadUrlRef.current) {
        URL.revokeObjectURL(repackDownloadUrlRef.current);
        repackDownloadUrlRef.current = null;
      }
      if (repackPartUrlsRef.current.length > 0) {
        for (const u of repackPartUrlsRef.current) {
          URL.revokeObjectURL(u);
        }
        repackPartUrlsRef.current = [];
      }
    };
  }, []);

  const handleDownloadOfflineBundle = async () => {
    setErrorMsg(null);
    setIsDownloadingBundle(true);
    try {
      const res = await fetch('./ea-big-editor-offline.zip', { cache: 'no-store' });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || ct.includes('text/html')) {
        throw new Error('Berkas paket .zip belum tersedia pada host ini.');
      }
      const blob = await res.blob();
      triggerBlobDownload(blob, 'EA-BIG-Editor-Offline-dist-Kode.zip');
      setStatusNotice('Paket offline (dist + kode sumber) berhasil diunduh sebagai ZIP.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Gagal mengunduh paket offline dist & kode sumber (.zip).'
      );
    } finally {
      setIsDownloadingBundle(false);
    }
  };

  // Auto-restore active workspace ONLY if current tab was unexpectedly reloaded/discarded by mobile browser
  useEffect(() => {
    let cancelled = false;
    restoreSessionSnapshot().then((restored) => {
      if (cancelled || !restored) return;
      if (restored.activeEntryId && restored.activeEntryData) {
        restoredActiveEntryRef.current = {
          id: restored.activeEntryId,
          data: restored.activeEntryData,
        };
      }
      viewerStateRef.current = restored.viewerState;
      setRestoredViewerState(restored.viewerState);
      setArchive(restored.archive);
      setSelectedId(restored.selectedId);
      setActiveEntryData(restored.activeEntryData);
      setVisitedIds(new Set(restored.visitedIds));
      setMobilePane(restored.mobilePane);
      setSearchQuery(restored.searchQuery);
      setFilterMode(restored.filterMode);
      if (restored.selectedId) {
        const q = restored.searchQuery.trim().toLowerCase();
        const filteredRestored = restored.archive.entries.filter((entry) => {
          if (q && !entry.name.toLowerCase().includes(q)) return false;
          if (restored.filterMode === 'changed' && entry.status === 'unchanged') return false;
          if (restored.filterMode === 'text' && detectEntryKind(entry.data, entry.name) !== 'text') return false;
          return true;
        });
        const selIdx = filteredRestored.findIndex((e) => e.id === restored.selectedId);
        setCurrentPage(selIdx >= 0 ? Math.floor(selIdx / ENTRIES_PER_PAGE) + 1 : 1);
      } else {
        setCurrentPage(1);
      }
      setNeedsSourceReattach(restored.missingSourceFile);
      setStatusNotice(
        'Sesi editor dipulihkan otomatis setelah browser menyegarkan tab di latar belakang.'
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const flushSessionNow = useCallback(() => {
    if (!archive) return;
    void saveSessionSnapshot(archive, {
      selectedId,
      activeEntryData,
      visitedIds,
      mobilePane,
      searchQuery,
      filterMode,
      viewerState: viewerStateRef.current,
    });
  }, [archive, selectedId, activeEntryData, visitedIds, mobilePane, searchQuery, filterMode]);

  useEffect(() => {
    if (!archive) return;
    const timer = window.setTimeout(() => {
      flushSessionNow();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [archive, flushSessionNow]);

  useEffect(() => {
    if (!archive) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushSessionNow();
      }
    };
    const handlePageHide = () => {
      flushSessionNow();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [archive, flushSessionNow]);

  const handleViewerStateChange = useCallback((next: PersistedViewerState) => {
    viewerStateRef.current = next;
  }, []);

  const loadBigFile = async (file: File) => {
    setErrorMsg(null);
    setStatusNotice(null);
    setDownloadTarget(null);
    clearRepackDownload();
    void cleanupStaleOpfsMergeFiles();
    setIsLoading(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    try {
      const parsed = await parseBigArchiveFromFile(file);
      listScrollTopRef.current = 0;
      windowScrollYRef.current = 0;
      restoredActiveEntryRef.current = null;
      setRestoredViewerState(undefined);
      setNeedsSourceReattach(false);
      setArchive(parsed);
      setActiveEntryData(null);
      setSelectedId(parsed.entries[0]?.id ?? null);
      setVisitedIds(new Set());
      setLoadingEntryId(null);
      setCurrentPage(1);
      setSearchQuery('');
      setFilterMode('all');
      setMobilePane('list');
      // Immediately cache sourceFile in IndexedDB (streams natively without JS RAM) so Android tab discards never lose it
      void saveSourceFileToSession(parsed.sourceFile);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal membaca file arsip .big.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleReattachSourceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !archive) return;
    setErrorMsg(null);
    setArchive((prev) => (prev ? { ...prev, sourceFile: file } : prev));
    setNeedsSourceReattach(false);
    void saveSourceFileToSession(file);
    setStatusNotice(`File sumber "${file.name}" ditautkan kembali tanpa menghapus perubahan Anda.`);
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void loadBigFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void loadBigFile(file);
    }
  };

  const handleCreateEmptyArchive = () => {
    setErrorMsg(null);
    setStatusNotice(null);
    setDownloadTarget(null);
    clearRepackDownload();
    listScrollTopRef.current = 0;
    windowScrollYRef.current = 0;
    restoredActiveEntryRef.current = null;
    setRestoredViewerState(undefined);
    setNeedsSourceReattach(false);
    setArchive({
      fileName: 'ArsipBaru.big',
      magic: 'BIGF',
      declaredSize: 16,
      actualFileSize: 16,
      headerEnd: 16,
      sizeLittleEndian: true,
      tocLittleEndian: false,
      warnings: [],
      entries: [],
    });
    setSelectedId(null);
    setActiveEntryData(null);
    setVisitedIds(new Set());
    setLoadingEntryId(null);
    setCurrentPage(1);
    setSearchQuery('');
    setFilterMode('all');
    setMobilePane('list');
  };

  const handleCloseArchive = () => {
    setDownloadTarget(null);
    clearRepackDownload();
    restoredActiveEntryRef.current = null;
    setRestoredViewerState(undefined);
    setNeedsSourceReattach(false);
    setArchive(null);
    setSelectedId(null);
    setActiveEntryData(null);
    setVisitedIds(new Set());
    setLoadingEntryId(null);
    setSearchQuery('');
    setFilterMode('all');
    setCurrentPage(1);
    setErrorMsg(null);
    setStatusNotice(null);
    setModalMode(null);
    setShowAddModal(false);
    setShowMergeModal(false);
    setReopenedMergeAfterReload(false);
    setMergeModalOpenFlag(false);
    listScrollTopRef.current = 0;
    windowScrollYRef.current = 0;
    void cleanupStaleOpfsMergeFiles();
    void clearSessionSnapshot();
  };

  const selectedEntry = useMemo(() => {
    if (!archive || !selectedId) return null;
    return archive.entries.find((e) => e.id === selectedId) ?? null;
  }, [archive, selectedId]);

  useEffect(() => {
    let cancelled = false;
    if (!archive || !selectedEntry) {
      setActiveEntryData(null);
      setIsReadingEntry(false);
      return;
    }
    if (selectedEntry.data !== null) {
      setActiveEntryData(selectedEntry.data);
      setIsReadingEntry(false);
      return;
    }
    if (restoredActiveEntryRef.current?.id === selectedEntry.id) {
      setActiveEntryData(restoredActiveEntryRef.current.data);
      setIsReadingEntry(false);
      return;
    }
    if (archive.actualFileSize > 16 && !archive.sourceFile && selectedEntry.originalSize > 0) {
      setActiveEntryData(null);
      setIsReadingEntry(true);
      loadSourceFileFromSession(archive.fileName, archive.actualFileSize)
        .then(async (recovered) => {
          if (cancelled) return;
          if (!recovered) {
            setIsReadingEntry(false);
            setNeedsSourceReattach(true);
            setErrorMsg(
              'Berkas sumber .big terlepas setelah browser dimuat ulang. Klik "Tautkan Ulang .big" untuk melanjutkan.'
            );
            return;
          }
          const hydrated: BigArchive = { ...archive, sourceFile: recovered };
          setArchive((prev) => (prev ? { ...prev, sourceFile: recovered } : prev));
          setNeedsSourceReattach(false);
          const bytes = await readBigEntryData(hydrated, selectedEntry);
          if (!cancelled) setActiveEntryData(bytes);
        })
        .catch((err) => {
          if (!cancelled) {
            setErrorMsg(err instanceof Error ? err.message : 'Gagal membaca isi berkas dari arsip.');
          }
        })
        .finally(() => {
          if (!cancelled) setIsReadingEntry(false);
        });
      return () => {
        cancelled = true;
      };
    }
    setActiveEntryData(null);
    setIsReadingEntry(true);
    readBigEntryData(archive, selectedEntry)
      .then((bytes) => {
        if (!cancelled) setActiveEntryData(bytes);
      })
      .catch(async (err) => {
        if (cancelled) return;
        const recovered = await loadSourceFileFromSession(archive.fileName, archive.actualFileSize);
        if (recovered && !cancelled) {
          setArchive((prev) => (prev ? { ...prev, sourceFile: recovered } : prev));
          try {
            const retryBytes = await readBigEntryData({ ...archive, sourceFile: recovered }, selectedEntry);
            if (!cancelled) setActiveEntryData(retryBytes);
            return;
          } catch {
            // Fall through to error message
          }
        }
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Gagal membaca isi berkas dari arsip.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsReadingEntry(false);
      });

    return () => {
      cancelled = true;
    };
  }, [archive, selectedEntry]);

  const filteredEntries = useMemo(() => {
    if (!archive) return [];
    const q = searchQuery.trim().toLowerCase();
    return archive.entries.filter((entry) => {
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      if (filterMode === 'changed' && entry.status === 'unchanged') return false;
      if (filterMode === 'text' && detectEntryKind(entry.data, entry.name) !== 'text') return false;
      return true;
    });
  }, [archive, searchQuery, filterMode]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / ENTRIES_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * ENTRIES_PER_PAGE;

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const visibleEntries = useMemo(() => {
    return filteredEntries.slice(pageStartIndex, pageStartIndex + ENTRIES_PER_PAGE);
  }, [filteredEntries, pageStartIndex]);

  const stats = useMemo(() => {
    if (!archive) return { total: 0, active: 0, changed: 0, totalBytes: 0 };
    let active = 0;
    let changed = 0;
    let totalBytes = 0;
    for (let i = 0; i < archive.entries.length; i++) {
      const e = archive.entries[i];
      if (e.status !== 'deleted') {
        active++;
        totalBytes += e.data ? e.data.length : e.size;
      }
      if (e.status !== 'unchanged') {
        changed++;
      }
    }
    return {
      total: archive.entries.length,
      active,
      changed,
      totalBytes,
    };
  }, [archive]);

  const prevMobilePaneRef = useRef<MobilePane>(mobilePane);

  // Restore exact scroll position & keep last selected file visible when returning from inspector to list
  useEffect(() => {
    const wasInspector = prevMobilePaneRef.current === 'inspector';
    prevMobilePaneRef.current = mobilePane;
    if (mobilePane !== 'list' || !wasInspector) return;

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const container = listScrollRef.current;
        if (container && listScrollTopRef.current > 0) {
          container.scrollTop = listScrollTopRef.current;
        }
        if (windowScrollYRef.current > 0) {
          window.scrollTo({ top: windowScrollYRef.current, behavior: 'auto' });
        }
        if (selectedId) {
          const row = rowRefs.current.get(selectedId);
          if (row && container) {
            const rowRect = row.getBoundingClientRect();
            const contRect = container.getBoundingClientRect();
            const outOfContainer =
              rowRect.top < contRect.top + 32 || rowRect.bottom > contRect.bottom - 12;
            const outOfViewport = rowRect.top < 56 || rowRect.bottom > window.innerHeight;
            if (outOfContainer || outOfViewport || listScrollTopRef.current === 0) {
              row.scrollIntoView({ block: 'center', behavior: 'auto' });
            }
          } else if (row) {
            row.scrollIntoView({ block: 'center', behavior: 'auto' });
          }
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [mobilePane, selectedId]);

  const handleSelectEntry = (entry: BigEntry) => {
    if (selectTimerRef.current !== null) window.clearTimeout(selectTimerRef.current);
    if (loadingIndicatorTimerRef.current !== null) window.clearTimeout(loadingIndicatorTimerRef.current);

    listScrollTopRef.current = listScrollRef.current?.scrollTop ?? 0;
    windowScrollYRef.current = window.scrollY;
    setRestoredViewerState(undefined);

    setLoadingEntryId(entry.id);
    setVisitedIds((prev) => {
      if (prev.has(entry.id)) return prev;
      const next = new Set(prev);
      next.add(entry.id);
      return next;
    });
    setSelectedId(entry.id);

    selectTimerRef.current = window.setTimeout(() => {
      setMobilePane('inspector');
    }, 40);

    loadingIndicatorTimerRef.current = window.setTimeout(() => {
      setLoadingEntryId((curr) => (curr === entry.id ? null : curr));
    }, 280);
  };

  const handleReturnToList = () => {
    setMobilePane('list');
  };

  const handleUpdateEntryData = (entryId: string, nextData: Uint8Array) => {
    if (selectedId === entryId) {
      setActiveEntryData(nextData);
    }
    setArchive((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        entries: prev.entries.map((entry) => {
          if (entry.id !== entryId) return entry;
          const nextStatus = entry.status === 'added' ? 'added' : 'modified';
          return { ...entry, data: nextData, size: nextData.length, status: nextStatus };
        }),
      };
    });
  };

  const handleRenameEntry = (entryId: string, nextName: string) => {
    setArchive((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        entries: prev.entries.map((entry) => {
          if (entry.id !== entryId) return entry;
          const nextStatus =
            entry.status === 'added'
              ? 'added'
              : nextName === entry.originalName && entry.data === entry.originalData
              ? 'unchanged'
              : 'modified';
          return { ...entry, name: nextName, status: nextStatus };
        }),
      };
    });
  };

  const handleToggleDelete = (entryId: string) => {
    setArchive((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        entries: prev.entries.map((entry) => {
          if (entry.id !== entryId) return entry;
          if (entry.status === 'deleted') {
            const restoredStatus =
              entry.name !== entry.originalName || entry.data !== entry.originalData
                ? 'modified'
                : 'unchanged';
            return { ...entry, status: restoredStatus };
          }
          return { ...entry, status: 'deleted' };
        }),
      };
    });
  };

  const handleRevertEntry = (entryId: string) => {
    setArchive((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        entries: prev.entries.map((entry) => {
          if (entry.id !== entryId) return entry;
          return {
            ...entry,
            name: entry.originalName,
            data: entry.originalData,
            size: entry.originalSize,
            status: 'unchanged',
          };
        }),
      };
    });
  };

  const handleAddEntries = (items: { name: string; data: Uint8Array }[]) => {
    if (!archive || items.length === 0) return;
    const newEntries: BigEntry[] = items.map((item, idx) => ({
      id: `added-${Date.now()}-${idx}-${item.name}`,
      name: item.name,
      originalName: item.name,
      offset: 0,
      originalOffset: 0,
      size: item.data.length,
      originalSize: item.data.length,
      data: item.data,
      originalData: item.data,
      status: 'added',
    }));
    setArchive((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        entries: [...prev.entries, ...newEntries],
      };
    });
    const addedId = newEntries[0].id;
    setVisitedIds((prev) => {
      const next = new Set(prev);
      next.add(addedId);
      return next;
    });
    setSelectedId(addedId);
    setSearchQuery('');
    setFilterMode('all');
    const newTotal = (archive?.entries.length ?? 0) + newEntries.length;
    setCurrentPage(Math.max(1, Math.ceil(newTotal / ENTRIES_PER_PAGE)));
    setMobilePane('inspector');
  };

  const handleDownloadSingleEntry = async (entry: BigEntry) => {
    if (!archive) return;
    setErrorMsg(null);
    const cleanName = entry.name.replace(/\\/g, '/').split('/').pop() || 'berkas.bin';
    try {
      const readyArchive =
        entry.data !== null ? archive : (await ensureReadableArchiveSource(archive)) ?? archive;
      const bytes = await readBigEntryData(readyArchive, entry);
      const blob = new Blob([toSafeBlobPart(bytes)], { type: 'application/octet-stream' });
      setStatusNotice(`Ekspor cepat siap: ${cleanName} (${formatBytes(blob.size)}).`);
      setDownloadTarget({
        blob,
        fileName: cleanName,
        size: blob.size,
        description: `Ekspor cepat dari ${archive.fileName}`,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : `Gagal mengekspor berkas ${cleanName}.`
      );
    }
  };

  const ensureReadableArchiveSource = async (arch: BigArchive): Promise<BigArchive | null> => {
    const needsSource = arch.entries.some(
      (e) => e.status !== 'deleted' && e.data === null && e.originalSize > 0
    );
    if (!needsSource) return arch;

    if (arch.sourceFile) {
      try {
        await arch.sourceFile
          .slice(0, Math.min(16, arch.sourceFile.size))
          .arrayBuffer();
        return arch;
      } catch {
        // Android content:// FD may have expired; fall through to IndexedDB cached copy
      }
    }

    const recovered = await loadSourceFileFromSession(arch.fileName, arch.actualFileSize);
    if (recovered) {
      setArchive((prev) => (prev ? { ...prev, sourceFile: recovered } : prev));
      setNeedsSourceReattach(false);
      return { ...arch, sourceFile: recovered };
    }
    return null;
  };

  const handleExtractAllZip = async () => {
    if (!archive || stats.active === 0) return;
    setErrorMsg(null);
    setIsPacking(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    try {
      const readyArchive = await ensureReadableArchiveSource(archive);
      if (!readyArchive) {
        setNeedsSourceReattach(true);
        setErrorMsg(
          'File sumber .big perlu ditautkan kembali sebelum mengekstrak seluruh arsip. Klik "Tautkan Ulang .big" di atas.'
        );
        return;
      }
      const zipBlob = await createZipFromArchiveBlob(readyArchive);
      const base = readyArchive.fileName.replace(/\.big$/i, '');
      triggerBlobDownload(zipBlob, `${base}_ekstrak.zip`);
      setStatusNotice(`Berhasil mengekstrak ${stats.active} berkas ke ${base}_ekstrak.zip.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal membuat file ZIP ekstrak.');
    } finally {
      setIsPacking(false);
    }
  };

  const handleExtractEntryOrdOrpZip = async (entry: BigEntry, entryBytes: Uint8Array) => {
    const shortEntryName = getBaseName(entry.name);
    setErrorMsg(null);
    setIsPacking(true);
    setPackingProgress({
      step: 'preparing',
      label: `Memindai isi ${shortEntryName} (.ord & .orp)...`,
      percent: 15,
      processedEntries: 0,
      totalEntries: 1,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    try {
      const result = await createExtensionZipFromEntryBytes(
        entry.name,
        entryBytes,
        ['ord', 'orp'],
        (progress) => {
          setPackingProgress({
            step: 'building',
            label: `Mengekstrak ${shortEntryName} · Temu ${progress.matchedEntries.toLocaleString('id-ID')} (.ord/.orp)`,
            percent: progress.percent,
            processedEntries: progress.processedEntries,
            totalEntries: progress.totalEntries,
          });
        }
      );
      if (result.count === 0) {
        setStatusNotice(`Tidak ditemukan berkas .ord atau .orp di dalam ${shortEntryName}.`);
        return;
      }
      const base = shortEntryName.replace(/\.(big|viv)$/i, '') || 'arsip';
      const zipName = `${base}.zip`;
      setStatusNotice(
        `Berhasil mengekstrak ${result.count.toLocaleString('id-ID')} berkas .ord & .orp dari ${shortEntryName} ke ${zipName} (${formatBytes(result.blob.size)}).`
      );
      setDownloadTarget({
        blob: result.blob,
        fileName: zipName,
        size: result.blob.size,
        description: `${result.count.toLocaleString('id-ID')} berkas .ord & .orp dari ${shortEntryName}`,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Gagal mengekstrak berkas .ord & .orp dari ${shortEntryName}.`
      );
    } finally {
      setIsPacking(false);
      setPackingProgress(null);
    }
  };

  const handleRepack = async (outputName: string, options: RepackOptions) => {
    if (!archive) return;
    setErrorMsg(null);
    setIsPacking(true);
    setPackingProgress({
      step: 'preparing',
      label: `Memverifikasi sumber data (${archive.entries.length.toLocaleString('id-ID')} entri)...`,
      percent: 4,
      processedEntries: 0,
      totalEntries: archive.entries.filter((e) => e.status !== 'deleted').length,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    try {
      const readyArchive = await ensureReadableArchiveSource(archive);
      if (!readyArchive) {
        setModalMode(null);
        setNeedsSourceReattach(true);
        setErrorMsg(
          'File sumber .big perlu ditautkan kembali sebelum mengemas ulang arsip. Klik "Tautkan Ulang .big" di atas.'
        );
        return;
      }
      const packedBlob = await packBigArchiveBlobAsync(readyArchive, options, (progress) => {
        setPackingProgress(progress);
      });
      clearRepackDownload();

      if (options.splitPartSizeBytes && options.splitPartSizeBytes > 0) {
        const splitParts = await splitBlobIntoRepackPartsAsync(
          packedBlob,
          outputName,
          options.splitPartSizeBytes,
          (progress) => setPackingProgress(progress)
        );
        const readyList: ReadyRepackPart[] = splitParts.map((part) => {
          const url = URL.createObjectURL(part.blob);
          repackPartUrlsRef.current.push(url);
          return { ...part, url, downloaded: false };
        });
        setRepackParts(readyList);
        setModalMode(null);
        setStatusNotice(
          `Arsip berhasil dikemas ulang menjadi ${readyList.length} potongan part (${formatBytes(packedBlob.size)} total). Unduh berurutan lalu gabungkan dengan fitur "Gabungkan Part".`
        );
      } else {
        const blobUrl = URL.createObjectURL(packedBlob);
        repackDownloadUrlRef.current = blobUrl;
        const readyTarget: ReadyRepackDownload = {
          blob: packedBlob,
          url: blobUrl,
          fileName: outputName,
          size: packedBlob.size,
        };
        setRepackDownload(readyTarget);

        setModalMode(null);
        setStatusNotice(
          `Arsip berhasil dikemas ulang menjadi ${outputName} (${formatBytes(packedBlob.size)}).`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengemas ulang arsip .big.');
    } finally {
      setIsPacking(false);
      setPackingProgress(null);
    }
  };

  const showFloatingLoader =
    isLoading || isPacking || isReadingEntry || loadingEntryId !== null || isInspectorBusy;
  const floatingLoaderLabel = isLoading
    ? 'Memuat arsip .big...'
    : isPacking
    ? packingProgress?.label || 'Mengemas berkas...'
    : 'Memuat...';

  return (
    <div
      className="min-h-screen flex flex-col bg-[#0B1120] text-slate-100"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Hidden global file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".big,.BIG,*/*"
        className="hidden"
        onChange={handleFileInputChange}
      />
      <input
        ref={reattachInputRef}
        type="file"
        accept=".big,.BIG,*/*"
        className="hidden"
        onChange={handleReattachSourceFile}
      />

      {/* Top Bar — Strict 3-Zone Contract */}
      <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 border-b border-slate-800 bg-[#0B1120]/95 backdrop-blur-md flex items-center justify-between gap-8">
        {/* Zone 1: Single-line brand wordmark */}
        <span className="text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          EA BIG Editor
        </span>

        {/* Zone 2: Clean single-line navigation links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          <button
            type="button"
            disabled={!archive}
            onClick={handleReturnToList}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              archive ? 'hover:text-white text-slate-200' : 'opacity-40 cursor-not-allowed'
            }`}
          >
            Daftar Berkas
          </button>
          <button
            type="button"
            disabled={!archive || !selectedEntry}
            onClick={() => setMobilePane('inspector')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              archive && selectedEntry
                ? 'hover:text-white text-slate-200'
                : 'opacity-40 cursor-not-allowed'
            }`}
          >
            Inspektor &amp; Edit
          </button>
          <button
            type="button"
            disabled={!archive}
            onClick={() => archive && setModalMode('info')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              archive ? 'hover:text-white text-slate-200' : 'opacity-40 cursor-not-allowed'
            }`}
          >
            Struktur Header
          </button>
        </nav>

        {/* Zone 3: Single primary CTA */}
        <div className="shrink-0">
          {archive ? (
            <button
              type="button"
              disabled={stats.active === 0 || isPacking}
              onClick={() => setModalMode('repack')}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs sm:text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
            >
              {isPacking ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <Download className="w-4 h-4 shrink-0" />
              )}
              <span>{isPacking ? 'Memuat...' : 'Kemas Ulang .big'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isLoading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs sm:text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
              ) : (
                <FolderOpen className="w-4 h-4 shrink-0" />
              )}
              <span>{isLoading ? 'Memuat...' : 'Muat File .big'}</span>
            </button>
          )}
        </div>
      </header>

      {/* Non-blocking Top Offline Status Banner (never overlaps bottom pagination) */}
      {!isOnline && !offlineBannerDismissed && (
        <div className="px-4 sm:px-6 py-2 border-b border-amber-800/50 bg-amber-950/35 text-amber-200 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="truncate">
              Kamu berjalan secara offline — Semua proses berlangsung lokal di perangkat
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineBannerDismissed(true)}
            className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded hover:bg-white/10 shrink-0"
            aria-label="Tutup notifikasi offline"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Error or Status Notification Banner */}
      {(errorMsg || statusNotice || needsSourceReattach || (repackParts && repackParts.length > 0)) && (
        <div
          className={`px-4 sm:px-6 py-3 border-b text-xs space-y-2.5 ${
            errorMsg
              ? 'bg-rose-950/60 border-rose-800/70 text-rose-200'
              : needsSourceReattach
              ? 'bg-amber-950/50 border-amber-800/70 text-amber-200'
              : 'bg-emerald-950/50 border-emerald-800/70 text-emerald-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="font-medium">
                {errorMsg ||
                  statusNotice ||
                  'Sebagian data berkas asli perlu ditautkan ulang dengan file .big agar pengemasan ulang lengkap.'}
              </p>
              {!errorMsg && !needsSourceReattach && repackDownload && (
                <p className="text-[11px] text-emerald-300/85 leading-relaxed">
                  Ketuk tombol hijau <strong className="text-white">Unduh {repackDownload.fileName}</strong> untuk memilih lokasi dan menyimpan ke perangkat (/storage/emulated/0/Download).
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!errorMsg && !needsSourceReattach && repackDownload && (
                <button
                  type="button"
                  onClick={openRepackDownloadDialog}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-1.5 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 shadow-sm whitespace-nowrap"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    Unduh {repackDownload.fileName} ({formatBytes(repackDownload.size)})
                  </span>
                </button>
              )}
              {needsSourceReattach && archive && (
                <button
                  type="button"
                  onClick={() => reattachInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1 rounded-md bg-amber-600 text-xs font-medium text-white hover:bg-amber-500 whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Tautkan Ulang .big</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStatusNotice(null);
                }}
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded hover:bg-white/10"
                aria-label="Tutup pesan"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!errorMsg && !needsSourceReattach && repackParts && repackParts.length > 0 && (
            <div className="pt-2 border-t border-emerald-800/60 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-emerald-200">
                  Daftar Potongan Part ({repackParts.length} bagian):
                </span>
                <button
                  type="button"
                  onClick={() => setShowMergeModal(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-500/60 bg-cyan-950/50 text-xs font-medium text-cyan-200 hover:bg-cyan-900/50 whitespace-nowrap"
                >
                  <Combine className="w-3.5 h-3.5 shrink-0" />
                  <span>Gabungkan Part (.part1, ...)</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {repackParts.map((part) => (
                  <button
                    key={part.partIndex}
                    type="button"
                    onClick={() => openRepackPartDialog(part)}
                    className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      part.downloaded
                        ? 'border border-emerald-500/70 bg-emerald-900/50 text-emerald-100'
                        : 'bg-emerald-600 text-white hover:bg-emerald-500'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Part {part.partIndex}/{part.totalParts} ({formatBytes(part.size)})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      {!archive ? (
        /* STRICT EMPTY STATE — Zero sample or preloaded data */
        <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div
            className={`w-full max-w-2xl rounded-2xl border p-8 sm:p-12 text-center transition-colors ${
              isDragging
                ? 'border-blue-500 bg-blue-950/20'
                : 'border-slate-800 bg-[#111827]'
            }`}
          >
            <div className="mx-auto w-14 h-14 rounded-xl bg-[#0B1120] border border-slate-800 flex items-center justify-center mb-6">
              {isLoading ? (
                <Loader2 className="w-7 h-7 text-blue-400 animate-spin" />
              ) : (
                <Archive className="w-7 h-7 text-blue-400" />
              )}
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
              Belum Ada Arsip .big Dimuat
            </h1>

            <p className="mt-3 text-sm sm:text-base text-slate-400 max-w-lg mx-auto leading-relaxed">
              Muat file arsip EA (<span className="font-mono text-slate-300">.big</span>) dari penyimpanan perangkat Anda untuk melihat daftar berkas, mengedit isi teks maupun byte hex, lalu mengemasnya ulang menjadi file <span className="font-mono text-slate-300">.big</span> baru secara offline.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={isLoading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-lg bg-blue-600 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {isLoading ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <Upload className="w-4 h-4 shrink-0" />
                )}
                <span>{isLoading ? 'Memuat Arsip...' : 'Pilih File .big'}</span>
              </button>

              <button
                type="button"
                disabled={isLoading}
                onClick={handleCreateEmptyArchive}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-slate-800 border border-slate-700 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <FilePlus className="w-4 h-4 shrink-0" />
                <span>Buat Arsip .big Baru</span>
              </button>

              <PWAInstallButton />
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowMergeModal(true)}
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-cyan-700/80 bg-cyan-950/35 text-xs font-medium text-cyan-200 hover:bg-cyan-900/45 transition-colors whitespace-nowrap"
              >
                <Combine className="w-3.5 h-3.5 shrink-0" />
                <span>Gabungkan Part (.part1, .part2, ...)</span>
              </button>

              <button
                type="button"
                disabled={isDownloadingBundle}
                onClick={() => void handleDownloadOfflineBundle()}
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-emerald-700/80 bg-emerald-950/40 text-xs font-medium text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {isDownloadingBundle ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {isDownloadingBundle
                    ? 'Menyiapkan .zip...'
                    : 'Unduh dist + Kode (.zip)'}
                </span>
              </button>
            </div>

            <p className="mt-6 text-xs text-slate-500">
              Atau seret dan lepas file .big langsung ke area ini · Mendukung format BIGF, BIG4, dan BIG2
            </p>
          </div>
        </main>
      ) : (
        /* POPULATED STATE — Real parsed archive data */
        <main className="flex-1 flex flex-col min-h-0 max-w-[1440px] w-full mx-auto">
          {/* Workspace Metadata & Action Toolbar */}
          <div className="px-4 sm:px-6 py-3 border-b border-slate-800 bg-[#0D131F] flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-300 tabular-nums">
                <span className="font-semibold text-white truncate max-w-[240px]">
                  {archive.fileName}
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="font-mono text-slate-300">{archive.magic}</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span>{stats.active} berkas</span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span>{formatBytes(stats.totalBytes)}</span>
                {visitedIds.size > 0 && (
                  <>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-emerald-400">
                      {visitedIds.size} ditinjau
                    </span>
                  </>
                )}
                {stats.changed > 0 && (
                  <>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-amber-400 font-medium">
                      {stats.changed} perubahan belum dikemas
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {repackDownload && (
                <button
                  type="button"
                  onClick={openRepackDownloadDialog}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 shadow-sm whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Unduh {repackDownload.fileName} ({formatBytes(repackDownload.size)})
                  </span>
                </button>
              )}

              <PWAInstallButton variant="subtle" />

              <button
                type="button"
                disabled={isDownloadingBundle}
                onClick={() => void handleDownloadOfflineBundle()}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border border-emerald-800/70 bg-emerald-950/35 text-xs font-medium text-emerald-300 hover:bg-emerald-900/45 disabled:opacity-50 whitespace-nowrap"
              >
                {isDownloadingBundle ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Download className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>Unduh dist + Kode (.zip)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
              >
                <FilePlus className="w-3.5 h-3.5" />
                <span>Tambah Berkas</span>
              </button>

              <button
                type="button"
                disabled={stats.active === 0 || isPacking}
                onClick={() => void handleExtractAllZip()}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekstrak Semua (.zip)</span>
              </button>

              <button
                type="button"
                onClick={() => setModalMode('info')}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Info Header</span>
              </button>

              <button
                type="button"
                onClick={() => setShowMergeModal(true)}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border border-cyan-700/70 bg-cyan-950/25 text-xs font-medium text-cyan-200 hover:bg-cyan-900/40 whitespace-nowrap"
              >
                <Combine className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Gabung Part</span>
              </button>

              <button
                type="button"
                disabled={isLoading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Buka File Lain</span>
              </button>

              <button
                type="button"
                onClick={handleCloseArchive}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Tutup Arsip</span>
              </button>
            </div>
          </div>

          {/* Mobile Pane Switcher */}
          <div className="lg:hidden sticky top-14 z-20 px-4 py-2 border-b border-slate-800 bg-[#0B1120]/95 backdrop-blur-sm flex items-center justify-between gap-2">
            {mobilePane === 'inspector' ? (
              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleReturnToList}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 text-xs font-medium text-white hover:bg-slate-700 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4 shrink-0" />
                  <span>Kembali ke Daftar Berkas</span>
                </button>
                {(isInspectorBusy || isReadingEntry || loadingEntryId !== null) && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-300 whitespace-nowrap">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Memuat...</span>
                  </span>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between w-full gap-2">
                <span className="text-xs text-slate-400">
                  Ketuk salah satu berkas untuk melihat atau mengedit isinya
                </span>
                {loadingEntryId !== null && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-300 whitespace-nowrap shrink-0">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Memuat...</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 2-Column Split Workbench */}
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
            {/* Left Pane: Archive Entry Table */}
            <section
              className={`lg:col-span-5 xl:col-span-5 border-r border-slate-800 flex flex-col min-h-0 ${
                mobilePane === 'list' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              {/* Search & Filter */}
              <div className="p-3 border-b border-slate-800 bg-[#0F1624] space-y-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setCurrentPage(1);
                      listScrollTopRef.current = 0;
                    }}
                    placeholder="Cari nama atau ekstensi (.msh, .big, .ini)..."
                    className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-xs bg-[#0B1120] border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-lg border border-slate-800">
                    {(
                      [
                        { id: 'all', label: 'Semua' },
                        { id: 'changed', label: 'Diubah' },
                        { id: 'text', label: 'Teks' },
                      ] as { id: FilterMode; label: string }[]
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          setFilterMode(f.id);
                          setCurrentPage(1);
                          listScrollTopRef.current = 0;
                        }}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                          filterMode === f.id
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {filteredEntries.length === 0
                      ? '0 berkas'
                      : `${pageStartIndex + 1}–${pageStartIndex + visibleEntries.length} dari ${filteredEntries.length.toLocaleString('id-ID')}`}
                  </span>
                </div>
              </div>

              {/* File List (bounded scroll container on mobile & desktop so scrollTop persists) */}
              <div
                ref={listScrollRef}
                onScroll={(e) => {
                  listScrollTopRef.current = e.currentTarget.scrollTop;
                }}
                className="flex-1 overflow-auto overscroll-contain max-h-[62dvh] lg:max-h-[calc(100vh-245px)]"
              >
                {archive.entries.length === 0 ? (
                  <div className="p-8 text-center">
                    <p className="text-sm text-slate-300 font-medium">Arsip ini belum memiliki berkas</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Klik &ldquo;Tambah Berkas&rdquo; untuk memasukkan file ke dalam arsip ini.
                    </p>
                  </div>
                ) : filteredEntries.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Tidak ada berkas yang cocok dengan filter pencarian.
                  </div>
                ) : (
                  <>
                    <table className="w-full text-left border-collapse">
                      <thead className="sticky top-0 z-10 bg-[#0D131F] border-b border-slate-800 text-[11px] font-medium text-slate-400">
                        <tr>
                          <th className="py-2 pl-4 pr-2">Path Berkas</th>
                          <th className="py-2 px-2 text-right whitespace-nowrap">Ukuran</th>
                          <th className="py-2 pl-2 pr-4 text-right whitespace-nowrap">Offset</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 text-xs">
                        {visibleEntries.map((entry) => {
                          const isSelected = entry.id === selectedId;
                          const isVisited = visitedIds.has(entry.id);
                          const isRowLoading =
                            loadingEntryId === entry.id || (isSelected && isInspectorBusy);
                          const isDeleted = entry.status === 'deleted';

                          let rowColorClass =
                            'border-l-4 border-l-transparent hover:bg-slate-800/50 text-slate-300';
                          if (isSelected) {
                            rowColorClass =
                              'bg-blue-600/25 border-l-4 border-l-blue-400 text-white';
                          } else if (isVisited) {
                            rowColorClass =
                              'bg-emerald-950/45 border-l-4 border-l-emerald-400 text-slate-100 hover:bg-emerald-900/40';
                          }

                          return (
                            <tr
                              key={entry.id}
                              ref={(el) => {
                                if (el) rowRefs.current.set(entry.id, el);
                                else rowRefs.current.delete(entry.id);
                              }}
                              onClick={() => handleSelectEntry(entry)}
                              className={`cursor-pointer transition-colors ${rowColorClass} ${
                                isDeleted ? 'opacity-50 line-through' : ''
                              }`}
                            >
                              <td className="py-2.5 pl-3 pr-2 max-w-[220px] sm:max-w-[280px]">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono truncate flex-1" title={entry.name}>
                                    {entry.name}
                                  </span>
                                  {isRowLoading && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-300 whitespace-nowrap shrink-0">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      <span>Memuat...</span>
                                    </span>
                                  )}
                                </div>
                                {(entry.status !== 'unchanged' || isSelected || isVisited) && (
                                  <div className="flex flex-wrap items-center gap-x-2 text-[11px] mt-0.5">
                                    {entry.status !== 'unchanged' && (
                                      <span
                                        className={
                                          entry.status === 'deleted'
                                            ? 'text-rose-400'
                                            : entry.status === 'added'
                                            ? 'text-emerald-400'
                                            : 'text-amber-400'
                                        }
                                      >
                                        {entry.status === 'added'
                                          ? 'Baru'
                                          : entry.status === 'modified'
                                          ? 'Diubah'
                                          : 'Dihapus'}
                                      </span>
                                    )}
                                    {isSelected ? (
                                      <span className="text-blue-300 font-medium">
                                        Terakhir dipilih
                                      </span>
                                    ) : isVisited ? (
                                      <span className="text-emerald-400">
                                        Sudah dibuka
                                      </span>
                                    ) : null}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-slate-400">
                                {formatBytes(entry.data ? entry.data.length : entry.size)}
                              </td>
                              <td className="py-2.5 pl-2 pr-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-500">
                                {entry.status === 'added' ? 'Baru' : formatHexOffset(entry.offset)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    {filteredEntries.length > ENTRIES_PER_PAGE && (
                      <div className="sticky bottom-0 z-10 px-3 py-2.5 border-t border-slate-800 bg-[#0D131F]/95 backdrop-blur-sm flex items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={safePage <= 1}
                          onClick={() => {
                            const next = Math.max(1, safePage - 1);
                            setCurrentPage(next);
                            listScrollTopRef.current = 0;
                            listScrollRef.current?.scrollTo({ top: 0 });
                          }}
                          className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>Sebelumnya</span>
                        </button>

                        <span className="text-xs font-mono text-slate-300 tabular-nums text-center">
                          Hal {safePage} / {totalPages.toLocaleString('id-ID')}
                        </span>

                        <button
                          type="button"
                          disabled={safePage >= totalPages}
                          onClick={() => {
                            const next = Math.min(totalPages, safePage + 1);
                            setCurrentPage(next);
                            listScrollTopRef.current = 0;
                            listScrollRef.current?.scrollTo({ top: 0 });
                          }}
                          className="inline-flex items-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          <span>Berikutnya</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            {/* Right Pane: Entry Inspector & Editor */}
            <section
              className={`lg:col-span-7 xl:col-span-7 flex flex-col min-h-[480px] lg:min-h-0 ${
                mobilePane === 'inspector' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              <EntryInspector
                entry={selectedEntry}
                entryData={activeEntryData}
                isEntryLoading={isReadingEntry}
                initialViewerState={restoredViewerState}
                onViewerStateChange={handleViewerStateChange}
                onBeforeOpenPicker={flushSessionNow}
                onUpdateData={handleUpdateEntryData}
                onRenameEntry={handleRenameEntry}
                onToggleDelete={handleToggleDelete}
                onRevertEntry={handleRevertEntry}
                onDownloadEntry={(entry) => void handleDownloadSingleEntry(entry)}
                onExtractEntryOrdOrp={(entry, data) => void handleExtractEntryOrdOrpZip(entry, data)}
                onBusyChange={setIsInspectorBusy}
              />
            </section>
          </div>
        </main>
      )}

      {/* Non-blocking Floating Loading Pop-up (top-right so bottom pagination stays unobstructed) */}
      {showFloatingLoader && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-16 right-4 z-[60] max-w-xs rounded-xl border border-blue-500/50 bg-[#0F172A]/95 backdrop-blur-md px-4 py-2.5 text-xs font-medium text-blue-100 shadow-xl space-y-1.5"
        >
          <div className="flex items-center gap-2.5">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
            <span className="truncate">{floatingLoaderLabel}</span>
          </div>
          {isPacking && packingProgress && (
            <svg
              className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden"
              viewBox="0 0 100 4"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                x="0"
                y="0"
                width={Math.max(2, packingProgress.percent)}
                height="4"
                className="fill-blue-400 transition-all duration-150"
              />
            </svg>
          )}
        </div>
      )}

      {/* Modals */}
      {archive && modalMode && (
        <HeaderInfoModal
          archive={archive}
          isOpen={true}
          mode={modalMode}
          isPacking={isPacking}
          packingProgress={packingProgress}
          onClose={() => !isPacking && setModalMode(null)}
          onRepack={(outputName, options) => void handleRepack(outputName, options)}
        />
      )}

      <AddFileModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAddEntries={handleAddEntries}
      />

      <MergePartsModal
        isOpen={showMergeModal}
        reopenedAfterReload={reopenedMergeAfterReload}
        onBeforeOpenPicker={() => {
          setMergeModalOpenFlag(true);
          flushSessionNow();
        }}
        onClose={() => {
          setShowMergeModal(false);
          setReopenedMergeAfterReload(false);
          setMergeModalOpenFlag(false);
        }}
        onMergedReady={(target, notice, warning) => {
          setShowMergeModal(false);
          setReopenedMergeAfterReload(false);
          setMergeModalOpenFlag(false);
          setErrorMsg(null);
          setStatusNotice(warning ? `${notice} ${warning}` : notice);
          setDownloadTarget(target);
        }}
      />

      <DownloadLocationModal
        target={downloadTarget}
        onClose={() => setDownloadTarget(null)}
        onComplete={(msg) => setStatusNotice(msg)}
        onError={(msg) => setErrorMsg(msg)}
      />
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppContent />
    </AppErrorBoundary>
  );
}
