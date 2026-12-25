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
  const picker = getShowSaveFilePicker();

  if (picker) {
    try {
      const handle = await picker({
        suggestedName,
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
        filename: handle.name || suggestedName,
        usedNativeDialog: true,
      };
    } catch (err) {
      if (isAbortError(err)) {
        return {
          status: 'cancelled',
          filename: suggestedName,
          usedNativeDialog: true,
        };
      }
      // Fall back to standard download if the native picker is blocked (e.g. cross-origin iframe)
    }
  }

  triggerBrowserDownload(suggestedName, content, `${mimeType};charset=utf-8`);
  return {
    status: 'saved',
    filename: suggestedName,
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

  if (files.length === 1) {
    const single = await saveTextFileWithDialog({
      suggestedName: files[0].filename,
      content: files[0].content,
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
      for (const file of files) {
        const fileHandle = await dirHandle.getFileHandle(file.filename, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(file.content);
        await writable.close();
      }
      return {
        status: 'saved',
        savedCount: files.length,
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
  for (const file of files) {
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
