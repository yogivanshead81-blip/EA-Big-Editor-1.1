import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FolderDown, Loader2, Share2, X } from 'lucide-react';
import { formatBytes } from '../lib/bigArchive';

export interface DownloadTarget {
  blob: Blob;
  url?: string | null;
  fileName: string;
  size: number;
  description?: string;
  cleanup?: () => Promise<void> | void;
}

interface DownloadLocationModalProps {
  target: DownloadTarget | null;
  onClose: () => void;
  onComplete?: (message: string) => void;
  onError?: (message: string) => void;
}

interface CapacitorFilesystemPlugin {
  writeFile?: (opts: {
    path: string;
    data: string;
    directory?: string;
    recursive?: boolean;
  }) => Promise<unknown>;
  appendFile?: (opts: {
    path: string;
    data: string;
    directory?: string;
  }) => Promise<unknown>;
}

interface FileSystemWritableLike {
  write: (data: Blob | Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

interface FileSystemFileHandleLike {
  name?: string;
  createWritable: () => Promise<FileSystemWritableLike>;
}

function getCapacitorFilesystem(): CapacitorFilesystemPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: { Filesystem?: CapacitorFilesystemPlugin };
    };
  }).Capacitor;
  if (!cap?.Plugins?.Filesystem?.writeFile) return null;
  return cap.Plugins.Filesystem;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function isAndroidWebView(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Android/i.test(ua) && (/\bwv\b/i.test(ua) || /Version\/\d+\.\d+/i.test(ua));
}

function canUseShowSaveFilePicker(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.self !== window.top) return false;
  if (isAndroidWebView()) return false;
  return (
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker ===
    'function'
  );
}

export const DownloadLocationModal: React.FC<DownloadLocationModalProps> = ({
  target,
  onClose,
  onComplete,
  onError,
}) => {
  const [phase, setPhase] = useState<'ready' | 'saving' | 'done' | 'error'>('ready');
  const [progressPercent, setProgressPercent] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [savedPathDisplay, setSavedPathDisplay] = useState('');
  const [ownedUrl, setOwnedUrl] = useState<string | null>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    abortRef.current = false;
    setPhase('ready');
    setProgressPercent(0);
    setStatusText('');
    if (target) {
      setSavedPathDisplay(`/storage/emulated/0/Download/${target.fileName}`);
      if (target.url) {
        setOwnedUrl(null);
      } else {
        try {
          const created = URL.createObjectURL(target.blob);
          setOwnedUrl(created);
          return () => {
            URL.revokeObjectURL(created);
          };
        } catch (err) {
          setOwnedUrl(null);
          setPhase('error');
          setStatusText(
            err instanceof Error
              ? `Gagal menyiapkan tautan unduhan: ${err.message}`
              : 'Memori browser/WebView tidak cukup untuk membuat tautan unduhan.'
          );
        }
      }
    } else {
      setOwnedUrl(null);
    }
    return undefined;
  }, [target]);

  if (!target) return null;

  const activeUrl = target.url || ownedUrl || '';
  const isBusy = phase === 'saving';
  const canWebShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const triggerAnchorSync = (urlToUse: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = urlToUse;
    link.download = fileName;
    link.rel = 'noopener';
    link.className = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const writeViaCapacitorChunks = async (fs: CapacitorFilesystemPlugin): Promise<string> => {
    const targetRelPath = `Download/${target.fileName}`;
    const chunkSize = 1024 * 1024; // 1 MB base64-safe chunk for native bridge
    const total = target.blob.size;
    let offset = 0;
    let first = true;

    while (offset < total) {
      if (abortRef.current) throw new Error('Dibatalkan.');
      const end = Math.min(total, offset + chunkSize);
      let rawBuf: ArrayBuffer | null = await target.blob.slice(offset, end).arrayBuffer();
      let buf: Uint8Array | null = new Uint8Array(rawBuf);
      let b64: string | null = uint8ToBase64(buf);
      buf = null;
      rawBuf = null;
      if (first || !fs.appendFile) {
        await fs.writeFile!({
          path: targetRelPath,
          data: b64,
          directory: 'EXTERNAL_STORAGE',
          recursive: true,
        });
        first = false;
      } else {
        await fs.appendFile({
          path: targetRelPath,
          data: b64,
          directory: 'EXTERNAL_STORAGE',
        });
      }
      b64 = null;
      offset = end;
      const pct = Math.min(100, Math.round((offset / Math.max(1, total)) * 100));
      setProgressPercent(pct);
      setStatusText(
        `Menyimpan ke penyimpanan perangkat... ${formatBytes(offset)} / ${formatBytes(total)} (${pct}%)`
      );
      await new Promise<void>((r) => setTimeout(r, 8));
    }

    if (total === 0) {
      await fs.writeFile!({
        path: targetRelPath,
        data: '',
        directory: 'EXTERNAL_STORAGE',
        recursive: true,
      });
    }
    return `/storage/emulated/0/${targetRelPath}`;
  };

  const writeViaFileSystemPicker = async (): Promise<'saved' | 'cancelled' | 'unsupported'> => {
    const showSaveFilePicker = (window as unknown as {
      showSaveFilePicker: (opts: {
        suggestedName: string;
        types?: { description: string; accept: Record<string, string[]> }[];
      }) => Promise<FileSystemFileHandleLike>;
    }).showSaveFilePicker;

    const ext = target.fileName.split('.').pop()?.toLowerCase() || '';
    const acceptMime = ext === 'zip' ? 'application/zip' : 'application/octet-stream';

    let handle: FileSystemFileHandleLike;
    try {
      handle = await showSaveFilePicker({
        suggestedName: target.fileName,
        types: ext
          ? [
              {
                description: `Berkas .${ext}`,
                accept: { [acceptMime]: [`.${ext}`] },
              },
            ]
          : undefined,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      return 'unsupported';
    }

    setPhase('saving');
    setProgressPercent(2);
    setStatusText(`Menyiapkan penulisan bertahap (${formatBytes(target.size)})...`);

    const writable = await handle.createWritable();
    try {
      const chunkSize = 2 * 1024 * 1024; // 2 MB chunks so 300MB+ files never freeze UI
      const total = target.blob.size;
      let offset = 0;

      while (offset < total) {
        if (abortRef.current) {
          await writable.abort?.();
          return 'cancelled';
        }
        const end = Math.min(total, offset + chunkSize);
        await writable.write(target.blob.slice(offset, end));
        offset = end;
        const pct = Math.min(100, Math.round((offset / Math.max(1, total)) * 100));
        setProgressPercent(pct);
        setStatusText(
          `Menyimpan berkas... ${formatBytes(offset)} / ${formatBytes(total)} (${pct}%)`
        );
        await new Promise<void>((r) => setTimeout(r, 8));
      }

      await writable.close();
      if (handle.name) {
        setSavedPathDisplay(handle.name);
      }
      return 'saved';
    } catch (err) {
      try {
        await writable.abort?.();
      } catch {
        // Ignore abort cleanup error
      }
      throw err;
    }
  };

  const handleDownloadNow = async () => {
    setStatusText('');

    const capFs = getCapacitorFilesystem();
    if (capFs) {
      setPhase('saving');
      setProgressPercent(2);
      setStatusText(`Menulis ${target.fileName} ke folder Download...`);
      try {
        const finalPath = await writeViaCapacitorChunks(capFs);
        setSavedPathDisplay(finalPath);
        setPhase('done');
        setProgressPercent(100);
        const msg = `Berhasil menyimpan ${target.fileName} (${formatBytes(target.size)}) ke ${finalPath}.`;
        setStatusText(msg);
        onComplete?.(msg);
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Gagal menulis berkas ke penyimpanan perangkat.';
        setPhase('error');
        setStatusText(errMsg);
        onError?.(errMsg);
      }
      return;
    }

    if (canUseShowSaveFilePicker()) {
      try {
        const result = await writeViaFileSystemPicker();
        if (result === 'cancelled') {
          setPhase('ready');
          return;
        }
        if (result === 'saved') {
          setPhase('done');
          setProgressPercent(100);
          const msg = `Berhasil menyimpan ${target.fileName} (${formatBytes(target.size)}).`;
          setStatusText(msg);
          onComplete?.(msg);
          return;
        }
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Gagal menyimpan melalui pemilih folder, mencoba unduhan standar...';
        setStatusText(errMsg);
      }
    }

    // Synchronous anchor trigger (critical: no preceding await so Android/Chrome user activation stays valid)
    const fallbackUrl = activeUrl || URL.createObjectURL(target.blob);
    if (!activeUrl) setOwnedUrl(fallbackUrl);

    try {
      triggerAnchorSync(fallbackUrl, target.fileName);
      setPhase('done');
      setProgressPercent(100);
      const msg = `Unduhan ${target.fileName} (${formatBytes(target.size)}) dimulai ke folder Download.`;
      setStatusText(msg);
      onComplete?.(msg);
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : 'Browser atau WebView memblokir unduhan Blob secara langsung.';
      setPhase('error');
      setStatusText(errMsg);
      onError?.(errMsg);
    }
  };

  const handleShareFallback = async () => {
    if (!canWebShare) return;
    setStatusText('');
    try {
      const mime = target.blob.type || 'application/octet-stream';
      const fileObj = new File([target.blob], target.fileName, { type: mime });
      const navWithCanShare = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (typeof navWithCanShare.canShare === 'function' && !navWithCanShare.canShare({ files: [fileObj] })) {
        setStatusText(
          'Sistem Android tidak mengizinkan berbagi langsung untuk berkas berukuran ini. Gunakan tombol Unduh Sekarang atau buka di Chrome.'
        );
        return;
      }
      await navigator.share({
        title: target.fileName,
        files: [fileObj],
      });
      setPhase('done');
      setStatusText(`Berkas ${target.fileName} dikirim melalui menu Simpan / Bagikan perangkat.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setStatusText(
        err instanceof Error
          ? `Gagal membuka menu Bagikan: ${err.message}`
          : 'Menu Bagikan tidak mendukung berkas ini di WebView.'
      );
    }
  };

  const handleCancelOrClose = () => {
    if (isBusy) {
      abortRef.current = true;
      return;
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-location-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-700/80 bg-[#1B1F27] shadow-2xl overflow-hidden">
        <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <FolderDown className="w-4 h-4 text-cyan-400" />
            </div>
            <h2
              id="download-location-title"
              className="text-base font-semibold text-white tracking-tight"
            >
              Pilih Lokasi Unduhan
            </h2>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={handleCancelOrClose}
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
            aria-label="Tutup dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-5 space-y-4">
          <div className="rounded-xl border border-slate-700/70 bg-[#12161E] px-3.5 py-3 space-y-1.5">
            <p className="text-xs font-mono text-slate-200 break-all leading-relaxed">
              {savedPathDisplay}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 tabular-nums">
              <span>Ukuran: {formatBytes(target.size)}</span>
              {target.description && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{target.description}</span>
                </>
              )}
            </div>
          </div>

          {phase === 'saving' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-cyan-300">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Menyimpan...</span>
                </span>
                <span className="font-mono tabular-nums">{progressPercent}%</span>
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
                  width={Math.max(3, progressPercent)}
                  height="4"
                  className="fill-cyan-400 transition-all duration-150"
                />
              </svg>
            </div>
          )}

          {statusText && phase !== 'saving' && (
            <div
              className={`rounded-xl border px-3 py-2.5 text-xs leading-relaxed flex items-start gap-2 ${
                phase === 'done'
                  ? 'border-emerald-700/60 bg-emerald-950/40 text-emerald-200'
                  : 'border-rose-700/60 bg-rose-950/40 text-rose-200'
              }`}
            >
              {phase === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              )}
              <span>{statusText}</span>
            </div>
          )}

          {/* Primary Buttons: Batal & Unduh Sekarang */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={handleCancelOrClose}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[#323842] hover:bg-[#3D4451] text-sm font-medium text-slate-100 transition-colors"
            >
              {phase === 'done' ? 'Tutup' : isBusy ? 'Batalkan' : 'Batal'}
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleDownloadNow()}
              className="min-h-[42px] px-4 py-2 rounded-full bg-[#33B5D6] hover:bg-[#49C5E4] text-sm font-semibold text-slate-950 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-1.5"
            >
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Download className="w-4 h-4 shrink-0" />
              )}
              <span>{phase === 'done' ? 'Unduh Lagi' : 'Unduh Sekarang'}</span>
            </button>
          </div>

          {/* WebView / Android Fallback Tools when done or on error */}
          {(phase === 'done' || phase === 'error') && (
            <div className="pt-2 border-t border-slate-800 space-y-2 text-[11px] text-slate-400">
              <p className="leading-relaxed">
                Jika APK/WebView tidak memulai unduhan otomatis untuk file besar, gunakan tautan langsung atau menu Bagikan di bawah:
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {activeUrl && (
                  <a
                    href={activeUrl}
                    download={target.fileName}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Tautan Langsung</span>
                  </a>
                )}
                {canWebShare && (
                  <button
                    type="button"
                    onClick={() => void handleShareFallback()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Simpan via Sistem</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
