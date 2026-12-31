export interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

export interface SaveFilePickerOptions {
  suggestedName?: string;
  excludeAcceptAllOption?: boolean;
  types?: SaveFilePickerAcceptType[];
}

export interface FileSystemWritableFileStreamLike {
  write: (data: string | Blob) => Promise<void>;
  close: () => Promise<void>;
}

export interface FileSystemFileHandleLike {
  name?: string;
  createWritable: () => Promise<FileSystemWritableFileStreamLike>;
}

export type ShowSaveFilePickerFn = (
  options?: SaveFilePickerOptions
) => Promise<FileSystemFileHandleLike>;

export interface FileSystemDirectoryHandleLike {
  name?: string;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<FileSystemFileHandleLike>;
}

export type ShowDirectoryPickerFn = (options?: {
  mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandleLike>;

export interface SaveTextFileResult {
  status: 'saved' | 'cancelled';
  filename: string;
  usedNativeDialog: boolean;
}

export interface SaveMultipleFilesResult {
  status: 'saved' | 'cancelled';
  savedCount: number;
  directoryName?: string;
  usedNativeDialog: boolean;
}

function getShowSaveFilePicker(): ShowSaveFilePickerFn | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const candidate = (
    globalThis as unknown as { showSaveFilePicker?: ShowSaveFilePickerFn }
  ).showSaveFilePicker;
  return typeof candidate === 'function' ? candidate : undefined;
}

function getShowDirectoryPicker(): ShowDirectoryPickerFn | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const candidate = (
    globalThis as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn }
  ).showDirectoryPicker;
  return typeof candidate === 'function' ? candidate : undefined;
}

function isAbortError(err: unknown): boolean {
  return (
    Boolean(err) &&
    typeof err === 'object' &&
    'name' in (err as object) &&
    (err as { name: string }).name === 'AbortError'
  );
}

const MAX_DOWNLOAD_FILENAME_LENGTH = 120;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Centrally sanitizes a suggested download/save filename against path traversal (`..`, `/`, `\`),
 * filesystem-reserved/control characters, Windows reserved device names (`CON`, `NUL`, `PRN`,
 * `AUX`, `COM1`–`COM9`, `LPT1`–`LPT9`), and excessive length while preserving its file extension.
 * @param rawName Untrusted or caller-supplied filename.
 * @param fallback Fallback filename when `rawName` sanitizes to empty (default `'open-carve-forge-export.txt'`).
 * @param maxLength Maximum total filename length including extension (default `120`).
 * @returns Safe single-segment filename ready for `showSaveFilePicker`, `getFileHandle`, or `<a download>`.
 */
export function sanitizeDownloadFilename(
  rawName: string,
  fallback = 'open-carve-forge-export.txt',
  maxLength = MAX_DOWNLOAD_FILENAME_LENGTH
): string {
  const safeFallback = fallback.trim() || 'open-carve-forge-export.txt';
  const limit =
    typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength >= 16
      ? Math.floor(maxLength)
      : MAX_DOWNLOAD_FILENAME_LENGTH;

  if (typeof rawName !== 'string' || !rawName.trim()) {
    return safeFallback;
  }

  // Strip ASCII control characters, path separators, traversal markers, and invalid filename chars
  let cleaned = '';
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i);
    const ch = rawName[i];
    if (
      code < 0x20 ||
      code === 0x7f ||
      ch === '/' ||
      ch === '\\' ||
      ch === ':' ||
      ch === '*' ||
      ch === '?' ||
      ch === '"' ||
      ch === '<' ||
      ch === '>' ||
      ch === '|'
    ) {
      cleaned += '-';
    } else {
      cleaned += ch;
    }
  }

  // Neutralize any '..' sequences, collapse whitespace/hyphens, trim leading/trailing dots/spaces/hyphens
  cleaned = cleaned
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[\s.-]+|[\s.-]+$/g, '');

  if (!cleaned) return safeFallback;

  // Split stem and extension (preserve compound extensions like '.ocf-template.json')
  const lower = cleaned.toLowerCase();
  let stem = cleaned;
  let ext = '';
  if (lower.endsWith('.ocf-template.json')) {
    stem = cleaned.slice(0, -'.ocf-template.json'.length);
    ext = '.ocf-template.json';
  } else {
    const dotIdx = cleaned.lastIndexOf('.');
    if (dotIdx > 0 && dotIdx < cleaned.length - 1 && cleaned.length - dotIdx <= 12) {
      stem = cleaned.slice(0, dotIdx);
      ext = cleaned.slice(dotIdx);
    }
  }

  stem = stem.replace(/^[\s.-]+|[\s.-]+$/g, '');
  if (!stem) return safeFallback;

  // Guard Windows reserved device names (checked against segment before first '.')
  const firstPart = stem.split('.')[0];
  if (WINDOWS_RESERVED_BASENAME_RE.test(firstPart)) {
    stem = `file-${stem}`;
  }

  const maxStemLen = Math.max(1, limit - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen).replace(/[\s.-]+$/g, '') || 'file';
  }

  return `${stem}${ext}`;
}

function deduplicateSanitizedFilenames(
  files: Array<{ filename: string; content: string }>,
  defaultExt: string
): Array<{ filename: string; content: string }> {
  const used = new Set<string>();
  return files.map((file, idx) => {
    const fallback = `export-${String(idx + 1).padStart(2, '0')}${defaultExt}`;
    const base = sanitizeDownloadFilename(file.filename, fallback);
    const key = base.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      return { filename: base, content: file.content };
    }
    const dotIdx = base.lastIndexOf('.');
    const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
    const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
    let suffix = 2;
    let candidate = `${stem}-${suffix}${ext}`;
    while (used.has(candidate.toLowerCase())) {
      suffix += 1;
      candidate = `${stem}-${suffix}${ext}`;
    }
    used.add(candidate.toLowerCase());
    return { filename: candidate, content: file.content };
  });
}

function triggerBrowserDownload(
  filename: string,
  content: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Saves a UTF-8 text file by opening the browser's native Save File dialog
 * (`showSaveFilePicker`) when available, falling back to a standard file download
 * on browsers that do not implement the File System Access API (e.g., Firefox/Safari).
 *
 * Returns `{ status: 'cancelled' }` without triggering a fallback download if the user
 * explicitly dismisses the native Save dialog.
 */
export async function saveTextFileWithDialog(options: {
  suggestedName: string;
  content: string;
  mimeType: string;
  description: string;
  extensions: string[];
}): Promise<SaveTextFileResult> {
  const { suggestedName, content, mimeType, description, extensions } = options;
  const defaultExt = extensions[0] || '.txt';
  const safeName = sanitizeDownloadFilename(
    suggestedName,
    `open-carve-forge-export${defaultExt}`
  );
  const picker = getShowSaveFilePicker();

  if (picker) {
    try {
      const handle = await picker({
        suggestedName: safeName,
        types: [
          {
            description,
            accept: {
              [mimeType]: extensions,
            },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return {
        status: 'saved',
        filename: handle.name || safeName,
        usedNativeDialog: true,
      };
    } catch (err) {
      if (isAbortError(err)) {
        return {
          status: 'cancelled',
          filename: safeName,
          usedNativeDialog: true,
        };
      }
      // Fall back to standard download if the native picker is blocked (e.g. cross-origin iframe)
    }
  }

  triggerBrowserDownload(safeName, content, `${mimeType};charset=utf-8`);
  return {
    status: 'saved',
    filename: safeName,
    usedNativeDialog: false,
  };
}

/**
 * Saves one or more UTF-8 text files (such as separate per-tool `.nc` files) using
 * the browser's native folder picker (`showDirectoryPicker`) when saving multiple files,
 * a native Save File dialog (`showSaveFilePicker`) for a single file, or standard browser
 * downloads as a graceful fallback.
 */
export async function saveMultipleTextFilesWithDialog(options: {
  files: Array<{ filename: string; content: string }>;
  mimeType: string;
  description: string;
  extensions: string[];
}): Promise<SaveMultipleFilesResult> {
  const { files, mimeType, description, extensions } = options;
  if (files.length === 0) {
    return { status: 'cancelled', savedCount: 0, usedNativeDialog: false };
  }

  const defaultExt = extensions[0] || '.txt';
  const safeFiles = deduplicateSanitizedFilenames(files, defaultExt);

  if (safeFiles.length === 1) {
    const single = await saveTextFileWithDialog({
      suggestedName: safeFiles[0].filename,
      content: safeFiles[0].content,
      mimeType,
      description,
      extensions,
    });
    return {
      status: single.status,
      savedCount: single.status === 'saved' ? 1 : 0,
      usedNativeDialog: single.usedNativeDialog,
    };
  }

  const dirPicker = getShowDirectoryPicker();
  if (dirPicker) {
    try {
      const dirHandle = await dirPicker({ mode: 'readwrite' });
      for (const file of safeFiles) {
        const fileHandle = await dirHandle.getFileHandle(file.filename, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(file.content);
        await writable.close();
      }
      return {
        status: 'saved',
        savedCount: safeFiles.length,
        directoryName: dirHandle.name,
        usedNativeDialog: true,
      };
    } catch (err) {
      if (isAbortError(err)) {
        return {
          status: 'cancelled',
          savedCount: 0,
          usedNativeDialog: true,
        };
      }
      // Fall through if directory picker is blocked in this context
    }
  }

  // Fallback: prompt sequentially via native Save File dialog (or browser downloads)
  let savedCount = 0;
  let usedNative = false;
  for (const file of safeFiles) {
    const res = await saveTextFileWithDialog({
      suggestedName: file.filename,
      content: file.content,
      mimeType,
      description,
      extensions,
    });
    usedNative = usedNative || res.usedNativeDialog;
    if (res.status === 'cancelled') {
      return {
        status: savedCount > 0 ? 'saved' : 'cancelled',
        savedCount,
        usedNativeDialog: usedNative,
      };
    }
    savedCount += 1;
  }

  return {
    status: 'saved',
    savedCount,
    usedNativeDialog: usedNative,
  };
}
