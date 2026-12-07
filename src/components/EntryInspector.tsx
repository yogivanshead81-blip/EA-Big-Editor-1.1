import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Edit3,
  FileCode2,
  Folder,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  BigEntry,
  decodeText,
  decompressRefPack,
  detectEntryKind,
  encodeText,
  formatBytes,
  formatHexOffset,
  getBaseName,
  getExtension,
  isBigArchiveBytes,
  isRefPackCompressed,
} from '../lib/bigArchive';
import { PersistedViewerState } from '../lib/sessionRecovery';
import { GameImageViewerPanel } from './GameImageViewerPanel';
import { HexEditor } from './HexEditor';

interface EntryInspectorProps {
  entry: BigEntry | null;
  entryData: Uint8Array | null;
  isEntryLoading?: boolean;
  initialViewerState?: PersistedViewerState;
  onViewerStateChange?: (state: PersistedViewerState) => void;
  onBeforeOpenPicker?: () => void;
  onUpdateData: (entryId: string, nextData: Uint8Array) => void;
  onRenameEntry: (entryId: string, nextName: string) => void;
  onToggleDelete: (entryId: string) => void;
  onRevertEntry: (entryId: string) => void;
  onDownloadEntry: (entry: BigEntry) => void;
  onExtractEntryOrdOrp?: (entry: BigEntry, data: Uint8Array) => void;
  onBusyChange?: (busy: boolean) => void;
}

type InspectorTab = 'text' | 'hex' | 'preview' | 'manage';

export const EntryInspector: React.FC<EntryInspectorProps> = ({
  entry,
  entryData,
  isEntryLoading = false,
  initialViewerState,
  onViewerStateChange,
  onBeforeOpenPicker,
  onUpdateData,
  onRenameEntry,
  onToggleDelete,
  onRevertEntry,
  onDownloadEntry,
  onExtractEntryOrdOrp,
  onBusyChange,
}) => {
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const tabInitializedForIdRef = useRef<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>(initialViewerState?.activeTab ?? 'text');
  const [textDraft, setTextDraft] = useState('');
  const [textEncoding, setTextEncoding] = useState<'utf-8' | 'windows-1252'>('utf-8');
  const [textAppliedToast, setTextAppliedToast] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const prevEntryIdRef = useRef<string | null>(entry?.id ?? null);
  const viewerImageStateRef = useRef<{
    selectedImageIdx: number;
    imageListScrollLeft: number;
    paletteOverride: PersistedViewerState['paletteOverride'];
    scaleMultiplier: 1 | 2 | 4;
    fitMode: 'stretch' | 'contain';
  }>({
    selectedImageIdx: initialViewerState?.selectedImageIdx ?? 0,
    imageListScrollLeft: initialViewerState?.imageListScrollLeft ?? 0,
    paletteOverride: initialViewerState?.paletteOverride ?? 'auto',
    scaleMultiplier: initialViewerState?.scaleMultiplier ?? 1,
    fitMode: initialViewerState?.fitMode ?? 'stretch',
  });

  const handleImageViewerStateChange = useCallback(
    (next: {
      selectedImageIdx: number;
      imageListScrollLeft?: number;
      paletteOverride: PersistedViewerState['paletteOverride'];
      scaleMultiplier: 1 | 2 | 4;
      fitMode: 'stretch' | 'contain';
    }) => {
      viewerImageStateRef.current = {
        ...next,
        imageListScrollLeft: next.imageListScrollLeft ?? viewerImageStateRef.current.imageListScrollLeft,
      };
      onViewerStateChange?.({
        activeTab,
        ...viewerImageStateRef.current,
      });
    },
    [activeTab, onViewerStateChange]
  );

  useEffect(() => {
    onViewerStateChange?.({
      activeTab,
      ...viewerImageStateRef.current,
    });
  }, [activeTab, onViewerStateChange]);

  const kind = useMemo(() => {
    if (!entry) return 'binary';
    return detectEntryKind(entryData, entry.name);
  }, [entry, entryData]);

  const isSubBigArchive = useMemo(() => {
    if (!entry) return false;
    const ext = getExtension(entry.name);
    if (ext === 'big' || ext === 'viv') return true;
    if (!entryData || entryData.length < 16) return false;
    if (isBigArchiveBytes(entryData)) return true;
    if (isRefPackCompressed(entryData)) {
      const dec = decompressRefPack(entryData);
      return !!dec && isBigArchiveBytes(dec);
    }
    return false;
  }, [entry, entryData]);

  useEffect(() => {
    if (!entry) {
      tabInitializedForIdRef.current = null;
      prevEntryIdRef.current = null;
      return;
    }
    if (prevEntryIdRef.current !== null && prevEntryIdRef.current !== entry.id) {
      viewerImageStateRef.current = {
        ...viewerImageStateRef.current,
        selectedImageIdx: 0,
        imageListScrollLeft: 0,
      };
    }
    prevEntryIdRef.current = entry.id;
    setRenameDraft(entry.name);
    setTextAppliedToast(false);
  }, [entry?.id]);

  useEffect(() => {
    if (!entry || !entryData) return;
    if (tabInitializedForIdRef.current === entry.id) return;
    tabInitializedForIdRef.current = entry.id;

    if (initialViewerState?.activeTab) {
      setActiveTab(initialViewerState.activeTab);
      return;
    }

    const detected = detectEntryKind(entryData, entry.name);
    if (detected === 'text') {
      setActiveTab('text');
    } else if (detected === 'image' || detected === 'audio' || detected === 'refpack') {
      setActiveTab('preview');
    } else {
      setActiveTab('hex');
    }
  }, [entry?.id, entry?.name, entryData, initialViewerState?.activeTab]);

  const currentDecoded = useMemo(() => {
    if (!entry || !entryData || activeTab !== 'text' || entryData.length > 1024 * 1024) {
      return { text: '', encoding: 'utf-8' as const };
    }
    return decodeText(entryData);
  }, [entry?.id, entryData, activeTab]);

  useEffect(() => {
    if (!entry || !entryData || activeTab !== 'text' || entryData.length > 1024 * 1024) return;
    setTextDraft(currentDecoded.text);
    setTextEncoding(currentDecoded.encoding);
  }, [entry?.id, currentDecoded, activeTab, entryData]);

  useEffect(() => {
    if (!entry || !entryData || activeTab !== 'preview' || kind !== 'audio') {
      setMediaUrl(null);
      return;
    }
    const ext = getExtension(entry.name);
    let mime = 'audio/wav';
    if (ext === 'mp3') mime = 'audio/mpeg';
    else if (ext === 'ogg') mime = 'audio/ogg';
    const blobPart =
      entryData.byteOffset === 0 &&
      entryData.byteLength === entryData.buffer.byteLength &&
      entryData.buffer instanceof ArrayBuffer
        ? (entryData as Uint8Array<ArrayBuffer>)
        : entryData.slice();
    const blob = new Blob([blobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    setMediaUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [entry?.id, entryData, kind, activeTab]);

  const refPackUnpacked = useMemo(() => {
    if (!entry || !entryData || activeTab !== 'preview' || kind !== 'refpack') return null;
    return decompressRefPack(entryData);
  }, [entry, entryData, kind, activeTab]);

  if (!entry) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-8 text-center">
        <FileCode2 className="w-10 h-10 text-slate-600 mb-3" />
        <p className="text-sm font-medium text-slate-300">Pilih berkas di sebelah kiri</p>
        <p className="mt-1 text-xs text-slate-500 max-w-xs">
          Anda dapat mengedit isi teks, menambal byte hex, mengganti file dari perangkat, atau mengekstrak berkas tertentu.
        </p>
      </div>
    );
  }

  const isDeleted = entry.status === 'deleted';
  const hasUnsavedTextDraft = activeTab === 'text' && textDraft !== currentDecoded.text;

  const handleApplyText = () => {
    const encoded = encodeText(textDraft);
    onUpdateData(entry.id, encoded);
    setTextAppliedToast(true);
    setTimeout(() => setTextAppliedToast(false), 1800);
  };

  const handleReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buffer = await file.arrayBuffer();
    onUpdateData(entry.id, new Uint8Array(buffer));
    e.target.value = '';
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== entry.name) {
      onRenameEntry(entry.id, trimmed);
    }
  };

  const handleUseUnpackedRefPack = () => {
    if (!refPackUnpacked) return;
    onUpdateData(entry.id, refPackUnpacked);
  };

  const statusText =
    entry.status === 'added'
      ? 'Baru ditambahkan'
      : entry.status === 'modified'
      ? 'Diubah'
      : entry.status === 'deleted'
      ? 'Ditandai hapus'
      : 'Asli';

  const kindLabel =
    kind === 'text'
      ? 'Teks / Konfigurasi'
      : kind === 'image'
      ? 'Gambar'
      : kind === 'audio'
      ? 'Audio'
      : kind === 'refpack'
      ? 'Kompresi RefPack (10 FB)'
      : 'Biner';

  return (
    <div className="flex flex-col h-full bg-[#111827]">
      {/* Entry Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white truncate font-mono" title={entry.name}>
            {entry.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
            <span>
              {formatBytes(entryData ? entryData.length : entry.size)} (
              {(entryData ? entryData.length : entry.size).toLocaleString('id-ID')} B)
            </span>
            <span aria-hidden="true">·</span>
            <span>Offset {formatHexOffset(entry.offset)}</span>
            <span aria-hidden="true">·</span>
            <span>{kindLabel}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                entry.status === 'modified' || entry.status === 'added'
                  ? 'text-amber-400 font-medium'
                  : entry.status === 'deleted'
                  ? 'text-rose-400 font-medium'
                  : 'text-slate-400'
              }
            >
              {statusText}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isDeleted || isEntryLoading}
            onClick={() => onDownloadEntry(entry)}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-emerald-700/70 bg-emerald-950/35 text-xs font-medium text-emerald-200 hover:bg-emerald-900/45 disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Ekspor Cepat</span>
          </button>

          <button
            type="button"
            onClick={() => replaceInputRef.current?.click()}
            disabled={isDeleted}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Ganti</span>
          </button>

          {isSubBigArchive && onExtractEntryOrdOrp && (
            <button
              type="button"
              disabled={isDeleted || isEntryLoading || !entryData}
              onClick={() => entryData && onExtractEntryOrdOrp(entry, entryData)}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0D131F] text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
            >
              <Folder className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Ekstrak .ord &amp; .orp</span>
            </button>
          )}

          <input
            ref={replaceInputRef}
            type="file"
            className="hidden"
            onChange={handleReplaceFile}
          />
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="px-4 py-2 border-b border-slate-800 bg-[#0D131F] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-lg border border-slate-800">
          {(
            [
              { id: 'text', label: 'Editor Teks' },
              { id: 'hex', label: 'Hex Viewer' },
              { id: 'preview', label: 'Pratinjau' },
              { id: 'manage', label: 'Kelola Berkas' },
            ] as { id: InspectorTab; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {entry.status !== 'unchanged' && entry.status !== 'added' && (
          <button
            type="button"
            onClick={() => onRevertEntry(entry.id)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white rounded-md hover:bg-slate-800 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Kembalikan Asli</span>
          </button>
        )}
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {isDeleted ? (
          <div className="p-8 text-center flex flex-col items-center justify-center h-full">
            <p className="text-sm text-rose-300 font-medium">
              Berkas ini ditandai untuk dihapus saat arsip dikemas ulang.
            </p>
            <button
              type="button"
              onClick={() => onToggleDelete(entry.id)}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-white hover:bg-slate-700"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Batalkan Penghapusan</span>
            </button>
          </div>
        ) : isEntryLoading || !entryData ? (
          <div className="flex-1 flex items-center justify-center p-10 gap-2.5 text-xs text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
            <span>Memuat isi berkas dari penyimpanan...</span>
          </div>
        ) : activeTab === 'text' ? (
          <div className="flex flex-col h-full">
            {entryData.length > 1024 * 1024 ? (
              <div className="p-6 text-sm text-amber-300">
                Berkas berukuran besar ({formatBytes(entryData.length)}). Gunakan tab Hex Viewer atau Ganti berkas untuk performa optimal.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-slate-800 bg-[#0F1624] text-xs">
                  <div className="flex items-center gap-2 text-slate-400 tabular-nums">
                    <span>Encoding: {textEncoding.toUpperCase()}</span>
                    <span aria-hidden="true">·</span>
                    <span>{textDraft.split('\n').length} baris</span>
                    {hasUnsavedTextDraft && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-400 font-medium">Perubahan teks belum diterapkan</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {textAppliedToast && (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        Diterapkan
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={!hasUnsavedTextDraft}
                      onClick={handleApplyText}
                      className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-md bg-blue-600 text-white font-medium hover:bg-blue-500 disabled:opacity-40 disabled:hover:bg-blue-600 transition-colors whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Terapkan Perubahan</span>
                    </button>
                  </div>
                </div>
                <textarea
                  value={textDraft}
                  onChange={(e) => setTextDraft(e.target.value)}
                  spellCheck={false}
                  className="flex-1 w-full p-4 bg-[#0B1120] text-slate-200 font-mono text-xs leading-6 resize-none focus:outline-none"
                />
              </>
            )}
          </div>
        ) : activeTab === 'hex' ? (
          <HexEditor
            data={entryData}
            onUpdateData={(next) => onUpdateData(entry.id, next)}
          />
        ) : activeTab === 'preview' ? (
          <div className="flex-1 overflow-auto p-4 sm:p-6 space-y-5">
            {kind === 'audio' && mediaUrl ? (
              <div className="w-full max-w-md mx-auto p-6 rounded-xl border border-slate-800 bg-[#0B1120] flex flex-col items-center gap-4">
                <p className="text-sm font-medium text-white">{getBaseName(entry.name)}</p>
                <audio controls src={mediaUrl} className="w-full" />
              </div>
            ) : (
              <GameImageViewerPanel
                entryId={entry.id}
                entryName={entry.name}
                entryData={entryData}
                originalEntrySize={entry.originalSize}
                disabled={isDeleted}
                initialSelectedIdx={viewerImageStateRef.current.selectedImageIdx}
                initialImageListScrollLeft={viewerImageStateRef.current.imageListScrollLeft}
                initialPaletteOverride={viewerImageStateRef.current.paletteOverride}
                initialScaleMultiplier={viewerImageStateRef.current.scaleMultiplier}
                initialFitMode={viewerImageStateRef.current.fitMode}
                onViewerStateChange={handleImageViewerStateChange}
                onBeforeOpenPicker={onBeforeOpenPicker}
                onUpdateData={onUpdateData}
                onBusyChange={onBusyChange}
              />
            )}

            {kind === 'refpack' && refPackUnpacked && (
              <div className="rounded-xl border border-slate-800 bg-[#0B1120] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300">
                  <span className="font-semibold text-white">Kompresi RefPack (0x10FB)</span>
                  <span className="text-slate-400"> · Ukuran hasil dekompresi: {formatBytes(refPackUnpacked.length)}</span>
                </div>
                <button
                  type="button"
                  onClick={handleUseUnpackedRefPack}
                  className="inline-flex items-center gap-2 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-medium text-slate-100 hover:bg-slate-700"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Ubah Entri Menjadi Data Dekompresi</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-auto p-4 sm:p-6 space-y-6">
            {/* Image Viewer Panel inside Kelola Berkas */}
            <GameImageViewerPanel
              entryId={entry.id}
              entryName={entry.name}
              entryData={entryData}
              originalEntrySize={entry.originalSize}
              disabled={isDeleted}
              initialSelectedIdx={viewerImageStateRef.current.selectedImageIdx}
              initialImageListScrollLeft={viewerImageStateRef.current.imageListScrollLeft}
              initialPaletteOverride={viewerImageStateRef.current.paletteOverride}
              initialScaleMultiplier={viewerImageStateRef.current.scaleMultiplier}
              initialFitMode={viewerImageStateRef.current.fitMode}
              onViewerStateChange={handleImageViewerStateChange}
              onBeforeOpenPicker={onBeforeOpenPicker}
              onUpdateData={onUpdateData}
              onBusyChange={onBusyChange}
            />

            {/* Rename Entry */}
            <form onSubmit={handleRenameSubmit} className="space-y-3 max-w-xl border-t border-slate-800 pt-5">
              <label htmlFor="entry-rename" className="block text-sm font-medium text-white">
                Ubah Nama / Path Internal di Arsip
              </label>
              <p className="text-xs text-slate-400">
                Arsip EA BIG umumnya menggunakan pemisah backslash seperti <span className="font-mono text-slate-300">Data\INI\GameData.ini</span>.
              </p>
              <div className="flex flex-wrap gap-2">
                <input
                  id="entry-rename"
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  className="flex-1 min-w-[220px] px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  disabled={!renameDraft.trim() || renameDraft.trim() === entry.name}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Simpan Nama</span>
                </button>
              </div>
            </form>

            <div className="border-t border-slate-800 pt-5 space-y-3">
              <h3 className="text-sm font-medium text-white">Ganti Isi Berkas dari Perangkat</h3>
              <p className="text-xs text-slate-400">
                Pilih file pengganti dari penyimpanan perangkat. Ukuran dan offset akan dihitung ulang otomatis saat arsip dikemas.
              </p>
              <button
                type="button"
                onClick={() => replaceInputRef.current?.click()}
                className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-100 hover:bg-slate-700"
              >
                <Upload className="w-4 h-4" />
                <span>Pilih Berkas Pengganti</span>
              </button>
            </div>

            <div className="border-t border-slate-800 pt-5 space-y-3">
              <h3 className="text-sm font-medium text-rose-400">Hapus Berkas dari Arsip</h3>
              <p className="text-xs text-slate-400">
                Berkas yang ditandai hapus tidak akan disertakan ke dalam file .big hasil pengemasan ulang.
              </p>
              <button
                type="button"
                onClick={() => onToggleDelete(entry.id)}
                className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-lg border border-rose-900/70 bg-rose-950/40 text-xs font-medium text-rose-300 hover:bg-rose-900/50"
              >
                <Trash2 className="w-4 h-4" />
                <span>Hapus dari Arsip</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
