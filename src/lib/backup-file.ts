// Settings → Download backup / Import backup (F03, Dec 23, 2026).
// The download used to be pretty-printed JSON while the import refused files over 1,000,000 bytes, so a
// large valid account could download a backup it couldn't restore. The file is now compact JSON (the
// same content), its size is checked in real bytes before it's offered, and the import limit is set
// above what any valid account can produce.

/** Largest backup file Settings imports (bytes on disk). Well above a full account's compact export. */
export const MAX_IMPORT_BYTES = 5_000_000;

/** UTF-8 size of the text as it is saved to a file. */
export function backupFileBytes(json: string): number {
  return new TextEncoder().encode(json).length;
}

/** Null when a file of this size can be imported, else the message to show. */
export function importSizeError(bytes: number): string | null {
  return bytes > MAX_IMPORT_BYTES ? `File is too large (max ${MAX_IMPORT_BYTES / 1_000_000} MB). Choose a Sentia backup exported from Settings.` : null;
}

/** Shown after a download, so a file that couldn't be restored is never presented as a backup. */
export function exportSizeWarning(json: string): string | null {
  return importSizeError(backupFileBytes(json)) ? "This backup is larger than Settings can import back. Contact support@sentiacoach.com and we'll help you keep it." : null;
}
