import React, { useRef, useState } from 'react';
import { FilePlus, Upload, X } from 'lucide-react';
import { encodeText } from '../lib/bigArchive';

interface AddFileModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddEntries: (items: { name: string; data: Uint8Array }[]) => void;
}

export const AddFileModal: React.FC<AddFileModalProps> = ({ isOpen, onClose, onAddEntries }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'upload' | 'create'>('upload');
  const [prefix, setPrefix] = useState('Data\\');
  const [newFileName, setNewFileName] = useState('Data\\INI\\CustomConfig.ini');
  const [newFileText, setNewFileText] = useState('');

  if (!isOpen) return null;

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const cleanPrefix = prefix.trim();
    const items: { name: string; data: Uint8Array }[] = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const buffer = await f.arrayBuffer();
      const normalizedPrefix =
        cleanPrefix && !cleanPrefix.endsWith('\\') && !cleanPrefix.endsWith('/')
          ? `${cleanPrefix}\\`
          : cleanPrefix;
      items.push({
        name: `${normalizedPrefix}${f.name}`,
        data: new Uint8Array(buffer),
      });
    }

    onAddEntries(items);
    e.target.value = '';
    onClose();
  };

  const handleCreateTextFile = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFileName.trim();
    if (!trimmed) return;
    onAddEntries([{ name: trimmed, data: encodeText(newFileText) }]);
    setNewFileText('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-md rounded-xl bg-[#111827] border border-slate-700 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <h3 className="text-base font-semibold text-white">Tambah Berkas ke Arsip</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Tutup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setTab('upload')}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'upload' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Dari Penyimpanan Perangkat
            </button>
            <button
              type="button"
              onClick={() => setTab('create')}
              className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'create' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Buat Berkas Teks Baru
            </button>
          </div>
        </div>

        {tab === 'upload' ? (
          <div className="p-5 space-y-4">
            <div>
              <label htmlFor="add-prefix" className="block text-xs font-medium text-slate-300 mb-1.5">
                Prefix Folder Internal (Opsional)
              </label>
              <input
                id="add-prefix"
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="Contoh: Data\INI\"
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full min-h-[110px] rounded-xl border border-dashed border-slate-700 bg-[#0B1120] hover:border-blue-500 hover:bg-slate-900/60 transition-colors flex flex-col items-center justify-center gap-2 p-4"
            >
              <Upload className="w-6 h-6 text-blue-400" />
              <span className="text-xs font-medium text-slate-200">
                Pilih satu atau beberapa berkas dari perangkat
              </span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleFilesSelected}
            />
          </div>
        ) : (
          <form onSubmit={handleCreateTextFile} className="p-5 space-y-4">
            <div>
              <label htmlFor="new-entry-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Path & Nama Berkas di Arsip
              </label>
              <input
                id="new-entry-name"
                type="text"
                required
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label htmlFor="new-entry-body" className="block text-xs font-medium text-slate-300 mb-1.5">
                Isi Teks Awal
              </label>
              <textarea
                id="new-entry-body"
                rows={5}
                value={newFileText}
                onChange={(e) => setNewFileText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B1120] border border-slate-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-500"
              >
                <FilePlus className="w-4 h-4" />
                <span>Tambahkan</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
