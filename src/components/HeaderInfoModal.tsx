import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, Loader2, X } from 'lucide-react';
import {
  ArchiveAlignment,
  BigArchive,
  BigMagic,
  RepackOptions,
  RepackProgress,
  canPreserveOriginalLayout,
  detectArchiveAlignment,
  formatBytes,
  formatHexOffset,
} from '../lib/bigArchive';

interface HeaderInfoModalProps {
  archive: BigArchive;
  isOpen: boolean;
  mode: 'info' | 'repack';
  isPacking?: boolean;
  packingProgress?: RepackProgress | null;
  onClose: () => void;
  onRepack: (outputName: string, options: RepackOptions) => void;
}

const ALIGNMENT_OPTIONS: { value: ArchiveAlignment; label: string }[] = [
  { value: 1, label: '1 Byte (Padat tanpa padding)' },
  { value: 4, label: '4 Byte' },
  { value: 16, label: '16 Byte' },
  { value: 32, label: '32 Byte' },
  { value: 64, label: '64 Byte' },
  { value: 128, label: '128 Byte' },
  { value: 256, label: '256 Byte' },
  { value: 512, label: '512 Byte' },
  { value: 2048, label: '2048 Byte (Sektor DVD/UMD)' },
];

export const HeaderInfoModal: React.FC<HeaderInfoModalProps> = ({
  archive,
  isOpen,
  mode,
  isPacking = false,
  packingProgress = null,
  onClose,
  onRepack,
}) => {
  const defaultOutName = archive.fileName.toLowerCase().endsWith('.big')
    ? archive.fileName.replace(/\.big$/i, '_repack.big')
    : `${archive.fileName}_repack.big`;

  const detectedAlignment = useMemo(
    () => detectArchiveAlignment(archive.entries, archive.headerEnd),
    [archive.entries, archive.headerEnd]
  );

  const rawHeaderEnd = useMemo(() => {
    const encoder = new TextEncoder();
    let toc = 0;
    for (let i = 0; i < archive.entries.length; i++) {
      const e = archive.entries[i];
      if (e.status === 'deleted') continue;
      toc += 8 + encoder.encode(e.name).length + 1;
    }
    return 16 + toc;
  }, [archive.entries]);

  const layoutPreservable = useMemo(
    () => canPreserveOriginalLayout(archive, rawHeaderEnd),
    [archive, rawHeaderEnd]
  );

  const [outputName, setOutputName] = useState(defaultOutName);
  const [magic, setMagic] = useState<BigMagic>(archive.magic);
  const [alignment, setAlignment] = useState<ArchiveAlignment>(detectedAlignment);
  const [sizeLittleEndian, setSizeLittleEndian] = useState(archive.sizeLittleEndian);
  const [tocLittleEndian, setTocLittleEndian] = useState(archive.tocLittleEndian);
  const [preserveOriginalLayout, setPreserveOriginalLayout] = useState(layoutPreservable);
  const [repackMode, setRepackMode] = useState<'single' | 'split'>('single');
  const [partSizeMb, setPartSizeMb] = useState<32 | 64 | 128>(64);

  useEffect(() => {
    if (!isOpen) return;
    setOutputName(defaultOutName);
    setMagic(archive.magic);
    setAlignment(detectedAlignment);
    setSizeLittleEndian(archive.sizeLittleEndian);
    setTocLittleEndian(archive.tocLittleEndian);
    setPreserveOriginalLayout(layoutPreservable);
  }, [
    isOpen,
    defaultOutName,
    archive.magic,
    archive.sizeLittleEndian,
    archive.tocLittleEndian,
    detectedAlignment,
    layoutPreservable,
  ]);

  if (!isOpen) return null;

  const activeEntries = archive.entries.filter((e) => e.status !== 'deleted');
  const activePayloadBytes = activeEntries.reduce(
    (sum, e) => sum + (e.data ? e.data.length : e.size),
    0
  );

  const overflowEntries = activeEntries.filter((e) => {
    if (e.status !== 'modified' || e.originalSize <= 0) return false;
    const curLen = e.data ? e.data.length : e.size;
    return curLen > e.originalSize;
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = outputName.trim() || defaultOutName;
    const finalName = trimmed.toLowerCase().endsWith('.big') ? trimmed : `${trimmed}.big`;
    onRepack(finalName, {
      magic,
      alignment,
      sizeLittleEndian,
      tocLittleEndian,
      preserveOriginalLayout: preserveOriginalLayout && layoutPreservable,
      splitPartSizeBytes: repackMode === 'split' ? partSizeMb * 1024 * 1024 : undefined,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-lg max-h-[90dvh] flex flex-col rounded-xl bg-[#111827] border border-slate-700 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <h3 className="text-base font-semibold text-white">
            {mode === 'repack' ? 'Kemas Ulang Menjadi File .big' : 'Struktur Header Arsip BIG'}
          </h3>
          <button
            type="button"
            disabled={isPacking}
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40"
            aria-label="Tutup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-5 overflow-y-auto">
          {/* Parsed Metadata Summary */}
          <div className="rounded-lg border border-slate-800 bg-[#0B1120] p-4 grid grid-cols-2 gap-y-2.5 gap-x-4 text-xs">
            <div>
              <span className="text-slate-500 block">Magic Header Asli</span>
              <span className="font-mono text-slate-200 font-medium">{archive.magic}</span>
            </div>
            <div>
              <span className="text-slate-500 block">Jumlah Berkas Aktif</span>
              <span className="font-mono text-slate-200 font-medium tabular-nums">
                {activeEntries.length.toLocaleString('id-ID')} entri
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Ukuran Data Aktual</span>
              <span className="font-mono text-slate-200 font-medium tabular-nums">
                {formatBytes(activePayloadBytes)}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Alignment &amp; Header End</span>
              <span className="font-mono text-slate-200 font-medium tabular-nums">
                {detectedAlignment} B · {formatHexOffset(archive.headerEnd)}
              </span>
            </div>
          </div>

          {archive.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-800/60 bg-amber-950/30 p-3 text-xs text-amber-300 space-y-1">
              <p className="font-semibold">Catatan Struktur Arsip:</p>
              {archive.warnings.slice(0, 5).map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
              {archive.warnings.length > 5 && (
                <p className="text-amber-400/80">+{archive.warnings.length - 5} catatan lainnya.</p>
              )}
            </div>
          )}

          {overflowEntries.length > 0 && (
            <div className="rounded-lg border border-amber-700/70 bg-amber-950/40 p-3 text-xs text-amber-200 space-y-1.5">
              <p className="font-semibold flex items-center gap-1.5 text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Ukuran Entri Melebihi Slot Asli</span>
              </p>
              {overflowEntries.slice(0, 3).map((entry) => {
                const curLen = entry.data ? entry.data.length : entry.size;
                const delta = curLen - entry.originalSize;
                return (
                  <p key={entry.id} className="font-mono text-[11px] break-all">
                    {entry.name}: Compressed size exceeds original slot by +
                    {delta.toLocaleString('id-ID')} bytes ({curLen.toLocaleString('id-ID')} B vs{' '}
                    {entry.originalSize.toLocaleString('id-ID')} B) — may cause console memory/offset
                    issues.
                  </p>
                );
              })}
              {overflowEntries.length > 3 && (
                <p className="text-[11px] text-amber-300/80">
                  +{overflowEntries.length - 3} entri lainnya juga melebihi slot asli.
                </p>
              )}
            </div>
          )}

          {/* Repack Settings */}
          <div className="space-y-4">
            <div>
              <label htmlFor="repack-filename" className="block text-xs font-medium text-slate-300 mb-1.5">
                Nama File Output (.big)
              </label>
              <input
                id="repack-filename"
                type="text"
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="repack-magic" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Format Header Magic
                </label>
                <select
                  id="repack-magic"
                  value={magic}
                  onChange={(e) => setMagic(e.target.value as BigMagic)}
                  className="w-full px-3 py-2 text-xs bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
                >
                  <option value="BIGF">BIGF (Standar PC EA)</option>
                  <option value="BIG4">BIG4 (PSP / BFME II / FIFA)</option>
                  <option value="BIG2">BIG2 (Varian Klasik)</option>
                </select>
              </div>

              <div>
                <label htmlFor="repack-align" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Alignment Offset Data
                </label>
                <select
                  id="repack-align"
                  value={alignment}
                  onChange={(e) => setAlignment(Number(e.target.value) as ArchiveAlignment)}
                  className="w-full px-3 py-2 text-xs bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
                >
                  {ALIGNMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                      {opt.value === detectedAlignment ? ' (Sesuai Asli)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2.5 text-xs text-slate-300">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sizeLittleEndian}
                    onChange={(e) => setSizeLittleEndian(e.target.checked)}
                    className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                  />
                  <span>Archive Size Little-Endian</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tocLittleEndian}
                    onChange={(e) => setTocLittleEndian(e.target.checked)}
                    className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                  />
                  <span>Tabel Entri Little-Endian</span>
                </label>
              </div>

              <label
                className={`flex items-start gap-2 ${
                  layoutPreservable ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  checked={preserveOriginalLayout && layoutPreservable}
                  disabled={!layoutPreservable}
                  onChange={(e) => setPreserveOriginalLayout(e.target.checked)}
                  className="rounded border-slate-700 bg-[#0B1120] text-blue-600 mt-0.5"
                />
                <span>
                  Pertahankan tata letak offset asli (0-byte shift untuk entri yang tidak melebihi slot)
                  {!layoutPreservable && (
                    <span className="block text-[11px] text-slate-500">
                      Nonaktif karena ada entri ditambah, dihapus, atau melebihi slot asli — akan dihitung ulang dengan alignment {alignment} B.
                    </span>
                  )}
                </span>
              </label>
            </div>

            {/* Download Mode: Single File vs Split Per Part */}
            <div className="rounded-lg border border-slate-800 bg-[#0B1120] p-3.5 space-y-3">
              <span className="block text-xs font-medium text-slate-200">
                Mode Hasil Pengemasan
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <button
                  type="button"
                  disabled={isPacking}
                  onClick={() => setRepackMode('single')}
                  className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${
                    repackMode === 'single'
                      ? 'border-blue-500 bg-blue-950/40 text-white'
                      : 'border-slate-700 bg-[#111827] text-slate-300 hover:bg-slate-800/70'
                  }`}
                >
                  <span className="font-semibold block">File Utuh (.big)</span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Simpan langsung sebagai satu file arsip lengkap.
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isPacking}
                  onClick={() => setRepackMode('split')}
                  className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${
                    repackMode === 'split'
                      ? 'border-cyan-500 bg-cyan-950/35 text-white'
                      : 'border-slate-700 bg-[#111827] text-slate-300 hover:bg-slate-800/70'
                  }`}
                >
                  <span className="font-semibold block">Terpecah Per Part (.part1, ...)</span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Potongan kecil ({partSizeMb} MB/part), lebih aman untuk WebView/APK HP.
                  </span>
                </button>
              </div>

              {repackMode === 'split' && (
                <div className="pt-1 space-y-2 border-t border-slate-800/80 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="part-size-select" className="text-slate-300 font-medium">
                      Ukuran Maksimal Tiap Part:
                    </label>
                    <select
                      id="part-size-select"
                      disabled={isPacking}
                      value={partSizeMb}
                      onChange={(e) => setPartSizeMb(Number(e.target.value) as 32 | 64 | 128)}
                      className="px-2.5 py-1.5 text-xs bg-[#111827] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-500"
                    >
                      <option value={32}>32 MB per part</option>
                      <option value={64}>64 MB per part (Disarankan)</option>
                      <option value={128}>128 MB per part</option>
                    </select>
                  </div>
                  <p className="text-[11px] text-cyan-300/90 leading-relaxed">
                    Estimasi:{' '}
                    <strong className="text-white">
                      {Math.max(1, Math.ceil(Math.max(1, activePayloadBytes) / (partSizeMb * 1024 * 1024)))} part
                    </strong>{' '}
                    ({(outputName.trim() || defaultOutName).replace(/(\.big)?$/i, (m) => m || '.big')}.part1.bin, .part2.bin, ...). Setelah semua terunduh, gunakan fitur <strong className="text-white">Gabungkan Part</strong>.
                  </p>
                </div>
              )}
            </div>
          </div>

          {isPacking && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-blue-500/50 bg-blue-950/35 p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0 text-blue-100 font-medium">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
                  <span className="truncate">
                    {packingProgress?.label || 'Menyiapkan pengemasan ulang .big...'}
                  </span>
                </div>
                <span className="font-mono font-semibold text-blue-300 tabular-nums shrink-0">
                  {packingProgress?.percent ?? 0}%
                </span>
              </div>
              <svg
                className="w-full h-2 rounded-full bg-slate-800 overflow-hidden"
                viewBox="0 0 100 4"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <rect
                  x="0"
                  y="0"
                  width={Math.max(2, packingProgress?.percent ?? 0)}
                  height="4"
                  className="fill-blue-500 transition-all duration-150"
                />
              </svg>
              {packingProgress?.totalEntries !== undefined && (
                <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
                  <span>
                    {(packingProgress.processedEntries ?? 0).toLocaleString('id-ID')} /{' '}
                    {packingProgress.totalEntries.toLocaleString('id-ID')} berkas
                  </span>
                  {packingProgress.totalBytes !== undefined && (
                    <span>{formatBytes(packingProgress.totalBytes)}</span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800 shrink-0">
            <button
              type="button"
              disabled={isPacking}
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              Tutup
            </button>
            <button
              type="submit"
              disabled={activeEntries.length === 0 || isPacking}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60"
            >
              {isPacking ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>
                {isPacking
                  ? `Mengemas... ${packingProgress?.percent ?? 0}%`
                  : 'Kemas Ulang & Unduh (.big)'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
