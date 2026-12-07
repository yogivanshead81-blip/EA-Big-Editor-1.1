import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Combine,
  FilePlus,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatBytes,
  mergeArchivePartFilesAsync,
  validateArchivePartFiles,
} from '../lib/bigArchive';
import { DownloadTarget } from './DownloadLocationModal';

interface MergePartsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onBeforeOpenPicker?: () => void;
  reopenedAfterReload?: boolean;
  onMergedReady: (target: DownloadTarget, notice: string, warning?: string | null) => void;
}

interface MergeErrorBoundaryProps {
  onClose: () => void;
  children: React.ReactNode;
}

interface MergeErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class MergeModalErrorBoundary extends Component<MergeErrorBoundaryProps, MergeErrorBoundaryState> {
  state: MergeErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): MergeErrorBoundaryState {
    return {
      hasError: true,
      message:
        error instanceof Error
          ? error.message
          : 'Terjadi kesalahan saat memproses daftar berkas part.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl bg-[#111827] border border-rose-800/70 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-950/60 border border-rose-800/70 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-400" />
              </div>
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-semibold text-white">
                  Gagal Memuat Panel Gabungkan Part
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {this.state.message ||
                    'Memori perangkat tidak mencukupi atau berkas part tidak dapat diakses oleh browser.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  this.props.onClose();
                }}
                className="min-h-[38px] px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-2 rounded-lg bg-cyan-600 text-xs font-semibold text-white hover:bg-cyan-500"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const MergePartsModalInner: React.FC<MergePartsModalProps> = ({
  isOpen,
  onClose,
  onBeforeOpenPicker,
  reopenedAfterReload = false,
  onMergedReady,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [outputNameOverride, setOutputNameOverride] = useState('');
  const [isMerging, setIsMerging] = useState(false);
  const [mergeProgress, setMergeProgress] = useState<{
    percent: number;
    label: string;
  } | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    }
  }, [isOpen]);

  const validation = useMemo(() => {
    try {
      return validateArchivePartFiles(selectedFiles);
    } catch (err) {
      return {
        valid: false,
        baseOutputName: 'arsip_repack.big',
        sortedParts: [],
        missingPartNumbers: [],
        duplicatePartNumbers: [],
        warnings: [],
        error:
          err instanceof Error
            ? err.message
            : 'Gagal memvalidasi daftar file part yang dipilih.',
        totalBytes: 0,
      };
    }
  }, [selectedFiles]);

  if (!isOpen) return null;

  const rawOutputName =
    outputNameOverride.trim() || validation.baseOutputName || 'arsip_repack.big';
  const normalizedPreviewName = rawOutputName.toLowerCase().endsWith('.big')
    ? rawOutputName
    : `${rawOutputName}.big`;

  const handleOpenPicker = () => {
    if (isMerging) return;
    try {
      onBeforeOpenPicker?.();
      inputRef.current?.click();
    } catch (err) {
      setMergeError(
        err instanceof Error
          ? err.message
          : 'Gagal membuka pemilih berkas perangkat.'
      );
    }
  };

  const handleFilesAdded = (e: React.ChangeEvent<HTMLInputElement>) => {
    try {
      const fileList = e.target.files;
      const incoming: File[] = [];
      if (fileList && fileList.length > 0) {
        for (let i = 0; i < fileList.length; i++) {
          const item = fileList.item(i);
          if (item) incoming.push(item);
        }
      }

      // Defer resetting input value so Android WebView does not clear File references prematurely
      window.setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.value = '';
        }
      }, 0);

      if (incoming.length === 0) return;
      setMergeError(null);
      setSelectedFiles((prev) => {
        const byKey = new Map<string, File>();
        for (const f of prev) {
          byKey.set(`${f.name}__${f.size}`, f);
        }
        for (const f of incoming) {
          byKey.set(`${f.name}__${f.size}`, f);
        }
        return Array.from(byKey.values());
      });
    } catch (err) {
      setMergeError(
        err instanceof Error
          ? err.message
          : 'Gagal membaca daftar file part dari pemilih berkas perangkat.'
      );
    }
  };

  const handleRemoveFile = (fileToRemove: File) => {
    if (isMerging) return;
    setMergeError(null);
    setSelectedFiles((prev) => prev.filter((f) => f !== fileToRemove));
  };

  const handleClear = () => {
    if (isMerging) return;
    setSelectedFiles([]);
    setOutputNameOverride('');
    setMergeError(null);
    setMergeProgress(null);
  };

  const handleCloseOrCancel = () => {
    if (isMerging) {
      abortControllerRef.current?.abort();
      return;
    }
    setSelectedFiles([]);
    setOutputNameOverride('');
    setMergeError(null);
    setMergeProgress(null);
    onClose();
  };

  const handleMergeSubmit = async () => {
    if (!validation.valid || validation.sortedParts.length === 0 || isMerging) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setMergeError(null);
    setIsMerging(true);
    setMergeProgress({
      percent: 3,
      label: `Menyiapkan pembacaan bertahap ${validation.sortedParts.length} part (${formatBytes(validation.totalBytes)})...`,
    });

    const finalName = normalizedPreviewName;

    try {
      const res = await mergeArchivePartFilesAsync(
        validation.sortedParts,
        finalName,
        (prog) => {
          if (!isMountedRef.current) return;
          setMergeProgress({ percent: prog.percent, label: prog.label });
        },
        controller.signal
      );

      if (!isMountedRef.current || controller.signal.aborted) {
        await res.cleanup?.();
        return;
      }

      const target: DownloadTarget = {
        blob: res.blob,
        fileName: res.fileName,
        size: res.totalSize,
        description: `Gabungan ${validation.sortedParts.length} part${res.magic ? ` · ${res.magic}` : ''}`,
        cleanup: res.cleanup,
      };
      const notice = `Berhasil menggabungkan ${validation.sortedParts.length} part menjadi ${res.fileName} (${formatBytes(res.totalSize)}).`;

      setSelectedFiles([]);
      setOutputNameOverride('');
      setMergeProgress(null);
      onMergedReady(target, notice, res.warning);
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg =
        err instanceof Error ? err.message : 'Gagal menggabungkan potongan berkas part.';
      if (msg === 'Penggabungan part dibatalkan.') {
        setMergeProgress(null);
        setMergeError('Penggabungan part dibatalkan.');
      } else {
        setMergeError(msg);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setIsMerging(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="merge-parts-title"
    >
      <div className="w-full max-w-lg max-h-[90dvh] flex flex-col rounded-xl bg-[#111827] border border-slate-700 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Combine className="w-4 h-4 text-cyan-400 shrink-0" />
            <h3 id="merge-parts-title" className="text-base font-semibold text-white truncate">
              Gabungkan Part (.part1, .part2, ...)
            </h3>
          </div>
          <button
            type="button"
            disabled={isMerging}
            onClick={handleCloseOrCancel}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40"
            aria-label="Tutup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {reopenedAfterReload && selectedFiles.length === 0 && (
            <div className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Halaman sempat dimuat ulang oleh sistem saat membuka pemilih berkas. Silakan pilih file part secara bertahap (1–2 part per pilih) agar lebih ringan di memori perangkat.
              </span>
            </div>
          )}

          <p className="text-xs text-slate-400 leading-relaxed">
            Pilih seluruh potongan part yang sudah Anda unduh (misalnya{' '}
            <span className="font-mono text-slate-300">bigbird_repack.big.part1.bin</span>,{' '}
            <span className="font-mono text-slate-300">.part2.bin</span>, dst.). Berkas akan dibaca bertahap per potongan kecil (2 MB) lalu digabung menjadi satu file <span className="font-mono text-slate-300">.big</span> secara lokal.
          </p>

          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".bin,.big,*/*"
            className="hidden"
            onChange={handleFilesAdded}
          />

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isMerging}
                onClick={handleOpenPicker}
                className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
              >
                <FilePlus className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>
                  {selectedFiles.length === 0 ? 'Pilih File Part (.part1, .part2, ...)' : 'Tambah File Part Lain'}
                </span>
              </button>

              {selectedFiles.length > 0 && (
                <button
                  type="button"
                  disabled={isMerging}
                  onClick={handleClear}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Kosongkan</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              Tips HP/WebView: Bisa pilih semua sekaligus atau tambah 1–2 part per langkah bila perangkat terbatas memorinya.
            </p>
          </div>

          {selectedFiles.length > 0 && (
            <div className="space-y-3">
              {/* Validation Status Banner */}
              {validation.error ? (
                <div className="rounded-lg border border-rose-700/70 bg-rose-950/45 p-3 text-xs text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{validation.error}</span>
                </div>
              ) : (
                <div className="rounded-lg border border-emerald-700/60 bg-emerald-950/40 p-3 text-xs text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium">
                      Urutan lengkap: {validation.sortedParts.length} part · Total {formatBytes(validation.totalBytes)}
                    </p>
                    {validation.warnings.map((w, idx) => (
                      <p key={idx} className="text-[11px] text-amber-300 mt-1">
                        {w}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {/* Sorted Part List */}
              <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-800 bg-[#0B1120] divide-y divide-slate-800/80">
                {(validation.sortedParts.length > 0
                  ? validation.sortedParts.map((p) => ({
                      key: `${p.file.name}__${p.file.size}`,
                      badge: `Part ${p.partNumber}`,
                      file: p.file,
                    }))
                  : selectedFiles.map((f, idx) => ({
                      key: `${f.name}__${f.size}__${idx}`,
                      badge: `#${idx + 1}`,
                      file: f,
                    }))
                ).map((item) => (
                  <div
                    key={item.key}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 shrink-0">
                        {item.badge}
                      </span>
                      <span className="font-mono text-slate-200 truncate" title={item.file.name}>
                        {item.file.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {formatBytes(item.file.size)}
                      </span>
                      <button
                        type="button"
                        disabled={isMerging}
                        onClick={() => handleRemoveFile(item.file)}
                        className="p-1 rounded text-slate-400 hover:text-rose-300 hover:bg-slate-800 disabled:opacity-40"
                        aria-label={`Hapus ${item.file.name}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {validation.valid && (
                <div>
                  <label htmlFor="merge-output-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Nama File Hasil Gabungan (.big)
                  </label>
                  <input
                    id="merge-output-name"
                    type="text"
                    disabled={isMerging}
                    value={outputNameOverride || validation.baseOutputName}
                    onChange={(e) => setOutputNameOverride(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-cyan-500"
                  />
                  <p className="mt-1 text-[11px] text-slate-500 font-mono truncate">
                    Keluaran: {normalizedPreviewName}
                  </p>
                </div>
              )}
            </div>
          )}

          {mergeError && (
            <div className="rounded-lg border border-rose-700/70 bg-rose-950/45 p-3 text-xs text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{mergeError}</span>
            </div>
          )}

          {isMerging && mergeProgress && (
            <div className="rounded-lg border border-cyan-500/50 bg-cyan-950/30 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-cyan-100">
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
                  <span className="truncate">{mergeProgress.label}</span>
                </span>
                <span className="font-mono font-semibold tabular-nums shrink-0">
                  {mergeProgress.percent}%
                </span>
              </div>
              <svg
                className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden"
                viewBox="0 0 100 4"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <rect
                  x="0"
                  y="0"
                  width={Math.max(3, mergeProgress.percent)}
                  height="4"
                  className="fill-cyan-400 transition-all duration-150"
                />
              </svg>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 px-5 py-3.5 border-t border-slate-800 bg-[#0D131F] shrink-0">
          <button
            type="button"
            onClick={handleCloseOrCancel}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            {isMerging ? 'Batalkan' : 'Batal'}
          </button>
          <button
            type="button"
            disabled={!validation.valid || validation.sortedParts.length === 0 || isMerging}
            onClick={() => void handleMergeSubmit()}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-cyan-600 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-40"
          >
            {isMerging ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Combine className="w-4 h-4" />
            )}
            <span>
              {isMerging ? 'Menggabungkan...' : 'Gabungkan & Simpan (.big)'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

export const MergePartsModal: React.FC<MergePartsModalProps> = (props) => {
  if (!props.isOpen) return null;
  return (
    <MergeModalErrorBoundary onClose={props.onClose}>
      <MergePartsModalInner {...props} />
    </MergeModalErrorBoundary>
  );
};
