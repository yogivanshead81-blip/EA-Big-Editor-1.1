import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Upload,
} from 'lucide-react';
import {
  DecodedGameImage,
  ShpPaletteOverride,
  UnwrapSummary,
  extractImagesFromEntry,
  redecodeShpImageVariant,
  replaceImageInEntryWithStats,
  rgbaToPngBytes,
} from '../lib/eaTextures';
import { decompressRefPack, formatBytes, isRefPackCompressed } from '../lib/bigArchive';

interface GameImageViewerPanelProps {
  entryId: string;
  entryName: string;
  entryData: Uint8Array;
  originalEntrySize?: number;
  disabled?: boolean;
  initialSelectedIdx?: number;
  initialImageListScrollLeft?: number;
  initialPaletteOverride?: ShpPaletteOverride;
  initialScaleMultiplier?: 1 | 2 | 4;
  initialFitMode?: 'stretch' | 'contain';
  onViewerStateChange?: (state: {
    selectedImageIdx: number;
    imageListScrollLeft?: number;
    paletteOverride: ShpPaletteOverride;
    scaleMultiplier: 1 | 2 | 4;
    fitMode: 'stretch' | 'contain';
  }) => void;
  onBeforeOpenPicker?: () => void;
  onUpdateData: (entryId: string, nextData: Uint8Array) => void;
  onBusyChange?: (busy: boolean) => void;
}

function toImageData(rgba: Uint8ClampedArray, width: number, height: number): ImageData {
  const safeArr =
    rgba.byteOffset === 0 &&
    rgba.byteLength === rgba.buffer.byteLength &&
    rgba.buffer instanceof ArrayBuffer
      ? (rgba as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(rgba);
  return new ImageData(safeArr, width, height);
}

const ImageCanvasPreview: React.FC<{
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}> = ({ rgba, width, height }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(toImageData(rgba, width, height), 0, 0);
    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [rgba, width, height]);

  return (
    <canvas
      ref={canvasRef}
      className="max-h-[280px] max-w-full w-auto h-auto object-contain rounded"
      style={{
        imageRendering: width <= 128 && height <= 128 ? 'pixelated' : 'auto',
      }}
    />
  );
};

let sharedScratchCanvas: HTMLCanvasElement | null = null;

function getSharedScratchCanvas(): HTMLCanvasElement {
  if (!sharedScratchCanvas) {
    sharedScratchCanvas = document.createElement('canvas');
  }
  return sharedScratchCanvas;
}

const ThumbnailCanvas: React.FC<{
  image: DecodedGameImage;
  entryData: Uint8Array;
  paletteOverride: ShpPaletteOverride;
  preDecompressedOuter: Uint8Array | null;
  cachedSubPayloads: Map<number, Uint8Array>;
}> = ({ image, entryData, paletteOverride, preDecompressedOuter, cachedSubPayloads }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const maxThumb = 48;
    const scale = Math.min(1, maxThumb / Math.max(1, image.width, image.height));
    const thumbW = Math.max(1, Math.round(image.width * scale));
    const thumbH = Math.max(1, Math.round(image.height * scale));
    canvas.width = thumbW;
    canvas.height = thumbH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rgba =
      image.containerKind === 'shpi' &&
      image.locator.shpPaletteOffset !== undefined &&
      paletteOverride !== 'auto'
        ? redecodeShpImageVariant(
            image,
            entryData,
            !!image.locator.shpSwizzled,
            false,
            paletteOverride,
            false,
            preDecompressedOuter,
            cachedSubPayloads
          )
        : image.rgba;

    const imgData = toImageData(rgba, image.width, image.height);
    if (thumbW === image.width && thumbH === image.height) {
      ctx.putImageData(imgData, 0, 0);
    } else {
      const scratch = getSharedScratchCanvas();
      scratch.width = image.width;
      scratch.height = image.height;
      const sctx = scratch.getContext('2d');
      if (!sctx) return;
      sctx.putImageData(imgData, 0, 0);
      ctx.clearRect(0, 0, thumbW, thumbH);
      ctx.drawImage(scratch, 0, 0, thumbW, thumbH);
      scratch.width = 0;
      scratch.height = 0;
    }

    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [image, entryData, paletteOverride, preDecompressedOuter, cachedSubPayloads]);

  return (
    <canvas
      ref={canvasRef}
      className="w-12 h-12 object-contain rounded bg-slate-950 shrink-0"
    />
  );
};

export const GameImageViewerPanel: React.FC<GameImageViewerPanelProps> = ({
  entryId,
  entryName,
  entryData,
  originalEntrySize,
  disabled = false,
  initialSelectedIdx = 0,
  initialImageListScrollLeft = 0,
  initialPaletteOverride = 'auto',
  initialScaleMultiplier = 1,
  initialFitMode = 'stretch',
  onViewerStateChange,
  onBeforeOpenPicker,
  onUpdateData,
  onBusyChange,
}) => {
  const storageInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const imageListRef = useRef<HTMLDivElement>(null);
  const itemBtnRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const savedScrollLeftRef = useRef<number>(initialImageListScrollLeft);
  const needsScrollRestoreRef = useRef<boolean>(true);
  const prevEntryIdRef = useRef<string>(entryId);
  const [isDraggingImage, setIsDraggingImage] = useState(false);

  const [summary, setSummary] = useState<UnwrapSummary | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(initialSelectedIdx);
  const [isScanning, setIsScanning] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [fitMode, setFitMode] = useState<'stretch' | 'contain'>(initialFitMode);
  const [scaleMultiplier, setScaleMultiplier] = useState<1 | 2 | 4>(initialScaleMultiplier);
  const [recompressRefPack, setRecompressRefPack] = useState(true);
  const [padRefPackToSlot, setPadRefPackToSlot] = useState(true);
  const [slotCheck, setSlotCheck] = useState<{
    unpadded: number;
    finalSize: number;
    originalSlot: number;
  } | null>(null);
  const [pspSwizzleOverride, setPspSwizzleOverride] = useState<boolean>(false);
  const [swapRB, setSwapRB] = useState<boolean>(false);
  const [paletteOverride, setPaletteOverride] = useState<ShpPaletteOverride>(initialPaletteOverride);
  const [swapNibbles, setSwapNibbles] = useState<boolean>(false);
  const [updatePaletteOnImport, setUpdatePaletteOnImport] = useState<boolean>(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  useEffect(() => {
    onViewerStateChange?.({
      selectedImageIdx: selectedIdx,
      imageListScrollLeft: savedScrollLeftRef.current,
      paletteOverride,
      scaleMultiplier,
      fitMode,
    });
  }, [selectedIdx, paletteOverride, scaleMultiplier, fitMode, onViewerStateChange]);

  useEffect(() => {
    onBusyChange?.(isScanning || isProcessing);
  }, [isScanning, isProcessing, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    let cancelled = false;
    const isEntryChanged = prevEntryIdRef.current !== entryId;
    if (isEntryChanged) {
      prevEntryIdRef.current = entryId;
      setSummary(null);
      setSelectedIdx(initialSelectedIdx);
      savedScrollLeftRef.current = initialImageListScrollLeft;
      needsScrollRestoreRef.current = true;
      setSlotCheck(null);
      setFeedback(null);
    } else if (imageListRef.current) {
      savedScrollLeftRef.current = imageListRef.current.scrollLeft;
    }

    setIsScanning(true);

    extractImagesFromEntry(entryData, entryName)
      .then((res) => {
        if (cancelled) return;
        setSummary(res);
        setSelectedIdx((prev) => {
          const nextIdx = prev < res.images.length ? prev : 0;
          const img = res.images[nextIdx];
          if (img) {
            setPspSwizzleOverride(!!img.locator.shpSwizzled);
            setSwapRB(false);
            setSwapNibbles(false);
          }
          return nextIdx;
        });
      })
      .catch(() => {
        if (cancelled) return;
        setSummary(null);
      })
      .finally(() => {
        if (!cancelled) setIsScanning(false);
      });

    return () => {
      cancelled = true;
    };
  }, [entryId, entryName, entryData]);

  useLayoutEffect(() => {
    if (!summary || summary.images.length <= 1) return;
    const list = imageListRef.current;
    if (!list) return;

    if (needsScrollRestoreRef.current) {
      needsScrollRestoreRef.current = false;
      if (savedScrollLeftRef.current > 0) {
        list.scrollLeft = savedScrollLeftRef.current;
      } else if (selectedIdx > 0) {
        const btn = itemBtnRefs.current.get(selectedIdx);
        if (btn) {
          const targetLeft = Math.max(0, btn.offsetLeft - (list.clientWidth - btn.clientWidth) / 2);
          list.scrollLeft = targetLeft;
          savedScrollLeftRef.current = targetLeft;
        }
      }
    } else if (savedScrollLeftRef.current > 0 && Math.abs(list.scrollLeft - savedScrollLeftRef.current) > 2) {
      list.scrollLeft = savedScrollLeftRef.current;
    }
  }, [summary, selectedIdx]);

  const activeImage = summary?.images[selectedIdx] ?? null;

  useEffect(() => {
    if (!activeImage) return;
    setPspSwizzleOverride(!!activeImage.locator.shpSwizzled);
    setSwapRB(false);
    setSwapNibbles(false);
  }, [activeImage?.id]);

  const preDecompressedOuter = useMemo(() => {
    if (summary?.decompressedBytes) return summary.decompressedBytes;
    return isRefPackCompressed(entryData) ? decompressRefPack(entryData) ?? entryData : entryData;
  }, [summary?.decompressedBytes, entryData]);

  const cachedSubPayloads = useMemo(() => new Map<number, Uint8Array>(), [entryId, entryData]);

  const displayedRgba = useMemo(() => {
    if (!activeImage) return null;
    if (
      activeImage.containerKind === 'shpi' &&
      (pspSwizzleOverride !== !!activeImage.locator.shpSwizzled ||
        swapRB ||
        paletteOverride !== 'auto' ||
        swapNibbles)
    ) {
      return redecodeShpImageVariant(
        activeImage,
        entryData,
        pspSwizzleOverride,
        swapRB,
        paletteOverride,
        swapNibbles,
        preDecompressedOuter,
        cachedSubPayloads
      );
    }
    return activeImage.rgba;
  }, [
    activeImage,
    entryData,
    pspSwizzleOverride,
    swapRB,
    paletteOverride,
    swapNibbles,
    preDecompressedOuter,
    cachedSubPayloads,
  ]);

  const handleExportPng = async () => {
    if (!activeImage || !displayedRgba) return;
    setIsProcessing(true);
    setFeedback(null);
    await new Promise<void>((r) => setTimeout(r, 15));
    try {
      const pngBytes = await rgbaToPngBytes(displayedRgba, activeImage.width, activeImage.height);
      const blobPart =
        pngBytes.byteOffset === 0 &&
        pngBytes.byteLength === pngBytes.buffer.byteLength &&
        pngBytes.buffer instanceof ArrayBuffer
          ? (pngBytes as Uint8Array<ArrayBuffer>)
          : pngBytes.slice();
      const blob = new Blob([blobPart], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      const base = entryName.replace(/\\/g, '/').split('/').pop()?.replace(/\.[^.]+$/, '') || 'gambar';
      const safeTag = activeImage.label.replace(/[^a-zA-Z0-9_-]/g, '_');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}_${safeTag}_${activeImage.width}x${activeImage.height}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({
        type: 'ok',
        text: `Berhasil mengekspor ${activeImage.width}×${activeImage.height} px sebagai PNG.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengekspor gambar.',
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const targetWidth = activeImage ? activeImage.width * scaleMultiplier : 0;
  const targetHeight = activeImage ? activeImage.height * scaleMultiplier : 0;

  const processImportedImageFile = async (file: File) => {
    if (!activeImage) return;
    setIsProcessing(true);
    setFeedback(null);
    await new Promise<void>((r) => setTimeout(r, 20));
    try {
      const result = await replaceImageInEntryWithStats(
        entryData,
        activeImage,
        file,
        fitMode,
        recompressRefPack,
        activeImage.containerKind === 'shpi' ? pspSwizzleOverride : undefined,
        activeImage.containerKind === 'shpi' ? swapRB : undefined,
        activeImage.containerKind === 'shpi' ? paletteOverride : undefined,
        activeImage.containerKind === 'shpi' ? swapNibbles : undefined,
        scaleMultiplier,
        updatePaletteOnImport,
        padRefPackToSlot,
        originalEntrySize
      );
      if (imageListRef.current) {
        savedScrollLeftRef.current = imageListRef.current.scrollLeft;
        needsScrollRestoreRef.current = true;
      }
      setSlotCheck({
        unpadded: result.unpaddedCompressedSize,
        finalSize: result.finalSize,
        originalSlot: result.originalSlotSize,
      });
      onUpdateData(entryId, result.data);

      const overage = result.unpaddedCompressedSize - result.originalSlotSize;
      if (result.originalSlotSize > 0 && overage > 0) {
        setFeedback({
          type: 'warn',
          text: `Compressed size exceeds original slot by +${overage.toLocaleString('id-ID')} bytes (${result.unpaddedCompressedSize.toLocaleString('id-ID')} B vs ${result.originalSlotSize.toLocaleString('id-ID')} B) — may cause console memory/offset issues. Gambar tetap diterapkan ke entri.`,
        });
      } else {
        const slotNote =
          result.wasRefPack && recompressRefPack
            ? padRefPackToSlot &&
              result.originalSlotSize > 0 &&
              result.finalSize === result.originalSlotSize &&
              result.unpaddedCompressedSize <= result.originalSlotSize
              ? ` · RefPack ${result.unpaddedCompressedSize.toLocaleString('id-ID')} B → dipad nol ke ${result.originalSlotSize.toLocaleString('id-ID')} B (0 B delta)`
              : ` · RefPack ${result.finalSize.toLocaleString('id-ID')} B (slot asli ${result.originalSlotSize.toLocaleString('id-ID')} B)`
            : '';
        setFeedback({
          type: 'ok',
          text: `Gambar "${file.name}" diimpor ke ${targetWidth}×${targetHeight} px (${scaleMultiplier}×)${slotNote}.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengimpor gambar ke tekstur game.',
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processImportedImageFile(file);
  };

  const flushViewerScrollState = () => {
    if (imageListRef.current) {
      savedScrollLeftRef.current = imageListRef.current.scrollLeft;
    }
    onViewerStateChange?.({
      selectedImageIdx: selectedIdx,
      imageListScrollLeft: savedScrollLeftRef.current,
      paletteOverride,
      scaleMultiplier,
      fitMode,
    });
    onBeforeOpenPicker?.();
  };

  const handleOpenStoragePicker = async () => {
    flushViewerScrollState();
    const isMobileOrIframe =
      window.self !== window.top ||
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

    if (!isMobileOrIframe) {
      const w = window as unknown as {
        showOpenFilePicker?: (opts?: {
          multiple?: boolean;
          types?: { description?: string; accept: Record<string, string[]> }[];
          excludeAcceptAllOption?: boolean;
        }) => Promise<Array<{ getFile: () => Promise<File> }>>;
      };
      if (typeof w.showOpenFilePicker === 'function') {
        try {
          const handles = await w.showOpenFilePicker({
            multiple: false,
            excludeAcceptAllOption: false,
            types: [
              {
                description: 'Gambar & Tekstur (PNG, JPG, WEBP, BMP, TGA, DDS)',
                accept: {
                  'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg'],
                  'application/octet-stream': ['.tga', '.dds'],
                },
              },
            ],
          });
          const file = await handles?.[0]?.getFile();
          if (file) await processImportedImageFile(file);
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        }
      }
    }
    storageInputRef.current?.click();
  };

  const handleOpenGalleryPicker = () => {
    flushViewerScrollState();
    galleryInputRef.current?.click();
  };

  const handleExportDecompressedRaw = () => {
    if (!summary?.decompressedBytes) return;
    const raw = summary.decompressedBytes;
    const blobPart =
      raw.byteOffset === 0 &&
      raw.byteLength === raw.buffer.byteLength &&
      raw.buffer instanceof ArrayBuffer
        ? (raw as Uint8Array<ArrayBuffer>)
        : raw.slice();
    const blob = new Blob([blobPart], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const base = entryName.replace(/\\/g, '/').split('/').pop() || 'dekompresi.bin';
    const a = document.createElement('a');
    a.href = url;
    a.download = `unpacked_${base}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0B1120] overflow-hidden">
      {/* Unconditionally mounted file inputs so Android file picker results never drop during re-renders */}
      <input
        ref={storageInputRef}
        type="file"
        className="hidden"
        onChange={handleImportFile}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImportFile}
      />

      {/* Panel Header */}
      <div className="px-4 py-3 border-b border-slate-800 bg-[#0F1624] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ImageIcon className="w-4 h-4 text-blue-400 shrink-0" />
          <h3 className="text-sm font-semibold text-white">Image Viewer &amp; Tekstur Game</h3>
          {(isScanning || isProcessing) && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Memuat...</span>
            </span>
          )}
        </div>
        {summary && !isScanning && (
          <div className="text-xs text-slate-400 tabular-nums">
            {summary.wasOuterRefPack && summary.outerDecompressedSize !== null && (
              <span>Dekompresi {formatBytes(summary.outerDecompressedSize)} · </span>
            )}
            <span>{summary.images.length} gambar ditemukan</span>
          </div>
        )}
      </div>

      {/* Body */}
      <div className="p-4 space-y-4">
        {summary && summary.nestedEntryNames.length > 0 && (
          <div className="rounded-lg border border-slate-800 bg-[#111827] px-3 py-2 text-xs text-slate-400">
            <span className="text-slate-300 font-medium">Isi arsip bersarang ({summary.nestedEntryNames.length}): </span>
            <span className="font-mono text-slate-400">{summary.nestedEntryNames.join(', ')}</span>
          </div>
        )}

        {isScanning && !summary ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
            <span>Memuat dan memindai tekstur gambar...</span>
          </div>
        ) : !summary || summary.images.length === 0 ? (
          <div className="py-6 text-center space-y-3">
            <Layers className="w-8 h-8 text-slate-600 mx-auto" />
            <div>
              <p className="text-sm font-medium text-slate-300">
                Tidak ada gambar terdeteksi di dalam berkas ini
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {summary
                  ? `Kontainer: ${summary.detectedContainer}${
                      summary.wasOuterRefPack && summary.outerDecompressedSize !== null
                        ? ` · Ukuran setelah dekompresi: ${formatBytes(summary.outerDecompressedSize)}`
                        : ''
                    }`
                  : 'Berkas tidak memuat header SHPI, SHPM, GIM, DDS, TGA, atau PNG/JPG.'}
              </p>
            </div>
            {summary?.decompressedBytes && (
              <button
                type="button"
                onClick={handleExportDecompressedRaw}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor Data Dekompresi Mentah</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Multiple Images Selector */}
            {summary.images.length > 1 && (
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-400 block">
                  Daftar Gambar dalam Berkas ({summary.images.length})
                </span>
                <div
                  ref={imageListRef}
                  onScroll={(e) => {
                    savedScrollLeftRef.current = e.currentTarget.scrollLeft;
                  }}
                  className="flex gap-2 overflow-x-auto pb-1"
                >
                  {summary.images.map((img, idx) => {
                    const isSel = idx === selectedIdx;
                    return (
                      <button
                        key={`${img.id}-${idx}`}
                        ref={(el) => {
                          if (el) itemBtnRefs.current.set(idx, el);
                          else itemBtnRefs.current.delete(idx);
                        }}
                        type="button"
                        onClick={() => {
                          if (imageListRef.current) {
                            savedScrollLeftRef.current = imageListRef.current.scrollLeft;
                          }
                          setSelectedIdx(idx);
                          setFeedback(null);
                        }}
                        className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-colors shrink-0 ${
                          isSel
                            ? 'border-blue-500 bg-blue-950/30 text-white'
                            : 'border-slate-800 bg-[#111827] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <ThumbnailCanvas
                          image={img}
                          entryData={entryData}
                          paletteOverride={paletteOverride}
                          preDecompressedOuter={preDecompressedOuter}
                          cachedSubPayloads={cachedSubPayloads}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-mono font-medium truncate max-w-[140px]">
                            {img.label}
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums">
                            {img.width}×{img.height} · {img.sourcePath.split(/[\\/]/).pop()}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Active Image Canvas Preview */}
            {activeImage && displayedRgba && (
              <div className="space-y-4">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!disabled && !isProcessing) setIsDraggingImage(true);
                  }}
                  onDragLeave={() => setIsDraggingImage(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingImage(false);
                    if (disabled || isProcessing) return;
                    const file = e.dataTransfer.files?.[0];
                    if (file) void processImportedImageFile(file);
                  }}
                  className={`rounded-lg border p-4 flex items-center justify-center min-h-[180px] transition-colors ${
                    isDraggingImage ? 'border-blue-500 ring-2 ring-blue-500/30' : 'border-slate-800'
                  }`}
                  style={{
                    backgroundImage:
                      'linear-gradient(45deg, #161e2e 25%, transparent 25%), linear-gradient(-45deg, #161e2e 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #161e2e 75%), linear-gradient(-45deg, transparent 75%, #161e2e 75%)',
                    backgroundSize: '16px 16px',
                    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                    backgroundColor: '#0f1522',
                  }}
                >
                  <ImageCanvasPreview
                    rgba={displayedRgba}
                    width={activeImage.width}
                    height={activeImage.height}
                  />
                </div>

                {/* Metadata */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300 tabular-nums">
                  <span className="font-mono font-semibold text-white">{activeImage.label}</span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span>
                    Ukuran Game: <strong className="text-white">{activeImage.width} × {activeImage.height} px</strong>
                  </span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span>{activeImage.formatLabel}</span>
                  {activeImage.locator.shpPaletteType !== undefined && (
                    <>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span>
                        Palet 0x{activeImage.locator.shpPaletteType.toString(16).toUpperCase()} ({activeImage.locator.shpPaletteCount ?? '?'} warna)
                      </span>
                    </>
                  )}
                  {activeImage.wasNestedBig && (
                    <>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-slate-400 truncate max-w-[220px]">
                        {activeImage.sourcePath}
                      </span>
                    </>
                  )}
                </div>

                {/* SHP Swizzle, Palette & Channel Adjustment + Resize & RefPack Import Options */}
                <div className="rounded-lg border border-slate-800 bg-[#111827] p-3.5 space-y-3">
                  {activeImage.containerKind === 'shpi' && (
                    <div className="space-y-2.5 pb-2.5 border-b border-slate-800 text-xs text-slate-300">
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={pspSwizzleOverride}
                            onChange={(e) => setPspSwizzleOverride(e.target.checked)}
                            className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                          />
                          <span>Mode Swizzle PSP (16×8)</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={swapRB}
                            onChange={(e) => setSwapRB(e.target.checked)}
                            className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                          />
                          <span>Tukar Saluran R/B</span>
                        </label>
                        {activeImage.locator.shpPixelKind === 'idx4' && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={swapNibbles}
                              onChange={(e) => setSwapNibbles(e.target.checked)}
                              className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                            />
                            <span>Tukar Nibble 4-bit</span>
                          </label>
                        )}
                      </div>

                      {activeImage.locator.shpPaletteOffset !== undefined && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label htmlFor="palette-mode-select" className="text-xs font-medium text-slate-300">
                            Format Warna Palet:
                          </label>
                          <select
                            id="palette-mode-select"
                            value={paletteOverride}
                            onChange={(e) => setPaletteOverride(e.target.value as ShpPaletteOverride)}
                            className="px-2.5 py-1.5 text-xs bg-[#0B1120] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                          >
                            <option value="auto">Otomatis (Deteksi Header)</option>
                            <option value="rgba32">RGBA 32-bit (PSP/PS2)</option>
                            <option value="bgra32">BGRA 32-bit (PC/EA)</option>
                            <option value="argb32">ARGB 32-bit</option>
                            <option value="rgb24">RGB 24-bit (8-bit)</option>
                            <option value="bgr24">BGR 24-bit (8-bit)</option>
                            <option value="vga6_24">RGB 24-bit (VGA 6-bit ×4)</option>
                            <option value="abgr1555">ABGR 1555 (PSP 16-bit)</option>
                            <option value="argb1555">ARGB 1555 (PC 16-bit)</option>
                            <option value="rgb565">RGB 565 (16-bit)</option>
                            <option value="abgr4444">ABGR 4444 (16-bit)</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="scale-mode-select" className="text-xs font-medium text-slate-300">
                      Pembesaran Ukuran (HD):
                    </label>
                    <select
                      id="scale-mode-select"
                      value={scaleMultiplier}
                      onChange={(e) => setScaleMultiplier(Number(e.target.value) as 1 | 2 | 4)}
                      className="px-2.5 py-1.5 text-xs bg-[#0B1120] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value={1}>
                        1× Asli ({activeImage.width}×{activeImage.height})
                      </option>
                      <option value={2}>
                        2× HD ({activeImage.width * 2}×{activeImage.height * 2})
                      </option>
                      <option value={4}>
                        4× Ultra HD ({activeImage.width * 4}×{activeImage.height * 4})
                      </option>
                    </select>
                  </div>

                  {scaleMultiplier > 1 && (targetWidth > 512 || targetHeight > 512) && (
                    <p className="text-[11px] text-amber-300/90 leading-relaxed">
                      Catatan: Dimensi {targetWidth}×{targetHeight} px melebihi batas 512 px GPU PSP dan dapat gagal dirender pada beberapa pengaturan PPSSPP.
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="fit-mode-select" className="text-xs font-medium text-slate-300">
                      Penyesuaian Ukuran Saat Import:
                    </label>
                    <select
                      id="fit-mode-select"
                      value={fitMode}
                      onChange={(e) => setFitMode(e.target.value as 'stretch' | 'contain')}
                      className="px-2.5 py-1.5 text-xs bg-[#0B1120] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="stretch">
                        Penuhi Ukuran Target ({targetWidth}×{targetHeight})
                      </option>
                      <option value="contain">
                        Pertahankan Rasio (Fit ke {targetWidth}×{targetHeight})
                      </option>
                    </select>
                  </div>

                  {((activeImage.containerKind === 'shpi' &&
                    (activeImage.locator.shpPixelKind === 'idx4' || activeImage.locator.shpPixelKind === 'idx8') &&
                    activeImage.locator.shpPaletteOffset !== undefined) ||
                    (activeImage.containerKind === 'gim' &&
                      (activeImage.locator.gimFormat === 4 || activeImage.locator.gimFormat === 5) &&
                      activeImage.locator.gimPaletteOffset !== undefined)) && (
                    <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={updatePaletteOnImport}
                        onChange={(e) => setUpdatePaletteOnImport(e.target.checked)}
                        className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                      />
                      <span>Perbarui palet warna dari gambar baru (disarankan)</span>
                    </label>
                  )}

                  {activeImage.wasRefPack && (
                    <div className="space-y-2 pt-1 border-t border-slate-800/80">
                      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={recompressRefPack}
                          onChange={(e) => setRecompressRefPack(e.target.checked)}
                          className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                        />
                        <span>Kompresi ulang RefPack (10 FB) setelah import</span>
                      </label>

                      {recompressRefPack && (originalEntrySize ?? entryData.length) > 0 && (
                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pl-5">
                          <input
                            type="checkbox"
                            checked={padRefPackToSlot}
                            onChange={(e) => setPadRefPackToSlot(e.target.checked)}
                            className="rounded border-slate-700 bg-[#0B1120] text-blue-600"
                          />
                          <span>
                            Pad nol ke ukuran slot asli (
                            {(originalEntrySize ?? entryData.length).toLocaleString('id-ID')} B) jika lebih kecil (0 B delta)
                          </span>
                        </label>
                      )}

                      {originalEntrySize !== undefined && originalEntrySize > 0 && (
                        <div className="text-[11px] font-mono tabular-nums pl-5 text-slate-400">
                          Slot asli: {originalEntrySize.toLocaleString('id-ID')} B · Saat ini:{' '}
                          <span
                            className={
                              entryData.length > originalEntrySize
                                ? 'text-amber-400 font-semibold'
                                : 'text-emerald-400 font-semibold'
                            }
                          >
                            {entryData.length.toLocaleString('id-ID')} B
                          </span>
                          {slotCheck && slotCheck.unpadded !== entryData.length && (
                            <span className="text-slate-500">
                              {' '}
                              (kompresi asli {slotCheck.unpadded.toLocaleString('id-ID')} B)
                            </span>
                          )}
                        </div>
                      )}

                      {originalEntrySize !== undefined &&
                        originalEntrySize > 0 &&
                        entryData.length > originalEntrySize && (
                          <div className="flex items-start gap-2 rounded-lg border border-amber-700/70 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                            <span>
                              Compressed size exceeds original slot by +
                              {(entryData.length - originalEntrySize).toLocaleString('id-ID')} bytes
                              — may cause console memory/offset issues.
                            </span>
                          </div>
                        )}
                    </div>
                  )}

                  {/* Import / Export Action Buttons */}
                  <div className="space-y-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={disabled || isProcessing}
                        onClick={handleOpenStoragePicker}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap"
                      >
                        {isProcessing ? (
                          <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                        ) : (
                          <FolderOpen className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {isProcessing
                            ? 'Memuat...'
                            : `Import dari Penyimpanan (${targetWidth}×${targetHeight})`}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={disabled || isProcessing}
                        onClick={handleOpenGalleryPicker}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Upload className="w-4 h-4 shrink-0" />
                        <span>Dari Galeri</span>
                      </button>

                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={handleExportPng}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Download className="w-4 h-4 shrink-0" />
                        <span>Ekspor PNG</span>
                      </button>

                      {summary.decompressedBytes && (
                        <button
                          type="button"
                          onClick={handleExportDecompressedRaw}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0" />
                          <span>Ekspor Mentah</span>
                        </button>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Gunakan <strong className="text-slate-300">Import dari Penyimpanan</strong> untuk memilih berkas langsung dari folder Memori Internal, Kartu SD/Eksternal, atau OTG (mendukung PNG, JPG, WEBP, BMP, TGA, DDS).
                    </p>
                  </div>
                </div>

                {feedback && (
                  <div
                    className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                      feedback.type === 'ok'
                        ? 'border-emerald-800/70 bg-emerald-950/40 text-emerald-300'
                        : feedback.type === 'warn'
                        ? 'border-amber-700/70 bg-amber-950/40 text-amber-200'
                        : 'border-rose-800/70 bg-rose-950/40 text-rose-300'
                    }`}
                  >
                    {feedback.type === 'ok' && <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                    {feedback.type === 'warn' && (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                    )}
                    <span>{feedback.text}</span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
