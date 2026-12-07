import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatHexOffset } from '../lib/bigArchive';

interface HexEditorProps {
  data: Uint8Array;
  readOnly?: boolean;
  onUpdateData: (next: Uint8Array) => void;
}

const BYTES_PER_PAGE = 512; // 32 rows of 16 bytes

export const HexEditor: React.FC<HexEditorProps> = ({ data, readOnly = false, onUpdateData }) => {
  const [page, setPage] = useState(0);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [hexInput, setHexInput] = useState('');
  const [jumpInput, setJumpInput] = useState('');

  const totalPages = Math.max(1, Math.ceil(data.length / BYTES_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const startOffset = safePage * BYTES_PER_PAGE;
  const endOffset = Math.min(data.length, startOffset + BYTES_PER_PAGE);

  const rows = useMemo(() => {
    const result: { offset: number; bytes: number[] }[] = [];
    for (let pos = startOffset; pos < endOffset; pos += 16) {
      const slice: number[] = [];
      for (let i = 0; i < 16 && pos + i < endOffset; i++) {
        slice.push(data[pos + i]);
      }
      result.push({ offset: pos, bytes: slice });
    }
    return result;
  }, [data, startOffset, endOffset]);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = jumpInput.trim().replace(/^0x/i, '');
    if (!cleaned) return;
    const parsed = parseInt(cleaned, 16);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed < data.length) {
      setPage(Math.floor(parsed / BYTES_PER_PAGE));
    }
  };

  const commitByteEdit = (index: number) => {
    const cleaned = hexInput.trim();
    if (/^[0-9a-fA-F]{1,2}$/.test(cleaned)) {
      const nextVal = parseInt(cleaned, 16);
      if (nextVal !== data[index]) {
        const copy = new Uint8Array(data);
        copy[index] = nextVal;
        onUpdateData(copy);
      }
    }
    setEditingIndex(null);
  };

  if (data.length === 0) {
    return (
      <div className="p-8 text-center text-sm text-slate-400">
        Berkas ini berukuran 0 byte (kosong).
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800 bg-[#0F1624]">
        <form onSubmit={handleJump} className="flex items-center gap-2">
          <label htmlFor="hex-jump" className="text-xs text-slate-400 whitespace-nowrap">
            Ke Offset Hex:
          </label>
          <input
            id="hex-jump"
            type="text"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder="0x0000"
            className="w-28 px-2.5 py-1 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            className="px-2.5 py-1 text-xs font-medium rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 whitespace-nowrap"
          >
            Lompat
          </button>
        </form>

        <div className="flex items-center gap-2 text-xs text-slate-400 tabular-nums">
          <span>
            Halaman {safePage + 1} / {totalPages}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 disabled:opacity-40 hover:bg-slate-700"
              aria-label="Halaman sebelumnya"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-200 disabled:opacity-40 hover:bg-slate-700"
              aria-label="Halaman berikutnya"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {!readOnly && (
        <div className="px-4 py-1.5 text-xs text-slate-400 border-b border-slate-800/80 bg-[#0D131F]">
          Klik byte hex mana saja untuk mengubah nilai (00–FF), lalu tekan Enter.
        </div>
      )}

      <div className="flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
        <table className="w-full border-collapse">
          <thead>
            <tr className="text-slate-500 border-b border-slate-800/80">
              <th className="text-left font-medium py-1 pr-4 whitespace-nowrap">Offset</th>
              <th className="text-left font-medium py-1 pr-4 whitespace-nowrap">
                00 01 02 03 04 05 06 07 &nbsp;08 09 0A 0B 0C 0D 0E 0F
              </th>
              <th className="text-left font-medium py-1 whitespace-nowrap">ASCII</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.offset} className="hover:bg-slate-800/40">
                <td className="py-0.5 pr-4 text-slate-500 select-none whitespace-nowrap">
                  {formatHexOffset(row.offset)}
                </td>
                <td className="py-0.5 pr-4 whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    {row.bytes.map((byteVal, idx) => {
                      const absIdx = row.offset + idx;
                      const isEditing = editingIndex === absIdx;
                      const hexStr = byteVal.toString(16).toUpperCase().padStart(2, '0');
                      return (
                        <React.Fragment key={absIdx}>
                          {idx === 8 && <span className="w-1.5 inline-block" />}
                          {isEditing ? (
                            <input
                              type="text"
                              autoFocus
                              maxLength={2}
                              value={hexInput}
                              onChange={(e) => setHexInput(e.target.value)}
                              onBlur={() => commitByteEdit(absIdx)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitByteEdit(absIdx);
                                if (e.key === 'Escape') setEditingIndex(null);
                              }}
                              className="w-6 px-0.5 text-center bg-blue-600 text-white rounded outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => {
                                if (readOnly) return;
                                setEditingIndex(absIdx);
                                setHexInput(hexStr);
                              }}
                              className={`w-5 text-center rounded ${
                                byteVal === 0 ? 'text-slate-600' : 'text-slate-200'
                              } ${readOnly ? 'cursor-default' : 'hover:bg-blue-600/30 hover:text-white'}`}
                            >
                              {hexStr}
                            </button>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </td>
                <td className="py-0.5 text-slate-400 whitespace-pre">
                  {row.bytes
                    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
                    .join('')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
