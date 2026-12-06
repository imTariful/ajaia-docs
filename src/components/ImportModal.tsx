import { AlertCircle, FileUp, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { DocumentDetail } from '../types';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (doc: DocumentDetail, warnings: string[]) => void;
}

const ACCEPTED_EXTENSIONS = ['.txt', '.md', '.docx'];
const MAX_MB = 5;

export function ImportModal({ open, onClose, onImported }: ImportModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setSelectedFile(null);
      setError(null);
      setDragging(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !uploading) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, uploading, onClose]);

  if (!open) return null;

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const lowerName = file.name.toLowerCase();
    const validExt = ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    if (!validExt) {
      setError('Unsupported file extension. Please choose a .txt, .md, or .docx file.');
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      setError('The selected file is empty.');
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`File exceeds the ${MAX_MB} MB upload limit.`);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files?.[0]);
  };

  const handleUpload = async () => {
    if (!selectedFile) return;
    setError(null);
    setUploading(true);
    try {
      const result = await api.documents.importFile(selectedFile);
      onImported(result.document, result.warnings || []);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Import failed. Please verify the file and try again.');
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="import-modal-title" className="text-lg font-semibold text-slate-900">
              Import Document
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Convert an existing file into an editable Ajaia document.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-blue-600"
            aria-label="Close import dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`mt-5 rounded-xl border border-dashed p-6 text-center transition-colors ${
            dragging
              ? 'border-blue-500 bg-blue-50/60'
              : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".txt,.md,.docx,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="sr-only"
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600">
            <FileUp className="h-5 w-5" aria-hidden="true" />
          </div>
          {selectedFile ? (
            <div className="mt-3">
              <p className="text-sm font-medium text-slate-900 break-all">{selectedFile.name}</p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                {(selectedFile.size / 1024).toFixed(1)} KB
              </p>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={uploading}
                className="mt-2.5 text-xs font-medium text-blue-700 hover:text-blue-800 underline underline-offset-2"
              >
                Choose a different file
              </button>
            </div>
          ) : (
            <div className="mt-3">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:text-blue-800 underline underline-offset-2"
              >
                Select a file
              </button>
              <span className="text-sm text-slate-600"> or drag and drop it here</span>
              <p className="mt-1.5 text-xs text-slate-500">
                Supports .txt, .md, and .docx up to {MAX_MB} MB
              </p>
            </div>
          )}
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
          <p className="font-semibold text-slate-800">Supported formats &amp; conversion notes</p>
          <ul className="mt-1.5 space-y-1 list-disc pl-4">
            <li>
              <span className="font-medium text-slate-700">.txt</span> — Preserves paragraphs and
              line breaks as plain text.
            </li>
            <li>
              <span className="font-medium text-slate-700">.md</span> — Preserves headings, bold,
              italic, lists, tables, callout boxes, links, and code blocks.
            </li>
            <li>
              <span className="font-medium text-slate-700">.docx</span> — Preserves headings,
              paragraphs, bold, italic, underline, lists, tables, text boxes, bordered boxes, and
              links. Floating images, comments, and headers/footers are omitted.
            </li>
          </ul>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-red-600" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleUpload}
            disabled={!selectedFile || uploading}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            {uploading ? 'Importing...' : 'Import & Open'}
          </button>
        </div>
      </div>
    </div>
  );
}
