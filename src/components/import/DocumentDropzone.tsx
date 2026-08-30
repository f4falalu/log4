/**
 * Drag-and-drop / browse zone for document import.
 */

import React, { useRef, useState } from 'react';
import { Upload, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SUPPORTED_ACCEPT } from '@/lib/doc-extract';

interface DocumentDropzoneProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  isProcessing?: boolean;
  accept?: string;
  /** Shown under the primary prompt. */
  hint?: React.ReactNode;
  compact?: boolean;
}

export function DocumentDropzone({
  onFiles,
  disabled,
  isProcessing,
  accept = SUPPORTED_ACCEPT,
  hint,
  compact,
}: DocumentDropzoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFiles(Array.from(fileList));
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (disabled) return;
        handleFiles(e.dataTransfer.files);
      }}
      className={cn(
        'rounded-lg border-2 border-dashed text-center transition-colors',
        compact ? 'px-4 py-6' : 'px-6 py-10',
        isDragging ? 'border-primary bg-primary/5' : 'border-muted-foreground/25',
        disabled ? 'opacity-60' : 'hover:border-muted-foreground/50',
      )}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          // Reset so re-selecting the same file still fires onChange.
          e.target.value = '';
        }}
      />

      {isProcessing ? (
        <Loader2 className={cn('mx-auto animate-spin text-muted-foreground', compact ? 'h-5 w-5' : 'h-7 w-7')} />
      ) : (
        <Upload className={cn('mx-auto text-muted-foreground', compact ? 'h-5 w-5' : 'h-7 w-7')} />
      )}

      <p className={cn('font-medium', compact ? 'mt-2 text-sm' : 'mt-3')}>
        {isProcessing ? 'Reading files…' : 'Drop files here'}
      </p>

      {!isProcessing && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className="mt-1 text-sm text-primary underline-offset-2 hover:underline disabled:opacity-50"
        >
          or browse
        </button>
      )}

      <p className="mt-2 text-xs text-muted-foreground">
        {hint ??
          'PDF, photo (PNG/JPG), Word (.docx), Excel (.xlsx/.xls) or CSV. Multiple files, multi-page PDFs and multi-sheet workbooks are all supported.'}
      </p>
    </div>
  );
}
