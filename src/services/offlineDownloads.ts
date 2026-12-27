import * as FileSystem from "expo-file-system/legacy";
import { db } from "../database/db";

export type OfflinePage = { id: number; uri: string };
export type DownloadProgress = { completed: number; total: number };

const ROOT = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ""}mangabox-downloads/`;
type ActiveChapterDownload = { promise: Promise<OfflinePage[]>; cancel: () => Promise<void> };
const activeChapterDownloads = new Map<string, ActiveChapterDownload>();

export class OfflineDownloadCancelledError extends Error {
  constructor() { super("Descarga cancelada."); this.name = "OfflineDownloadCancelledError"; }
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "manga";
}

export function getDownloadedChapterPages(mangaId: string, chapterKey: string): OfflinePage[] | null {
  const row = db.getFirstSync<{ local_path: string | null }>(
    "SELECT local_path FROM downloads WHERE manga_id = ? AND chapter = ? ORDER BY id DESC LIMIT 1",
    [mangaId, chapterKey],
  );
  if (!row?.local_path) return null;
  try {
    const parsed = JSON.parse(row.local_path) as OfflinePage[];
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every(page => page.uri?.startsWith("file://")) ? parsed : null;
  } catch {
    return null;
  }
}

export function getDownloadedChapterKeys(mangaId: string): string[] {
  return db.getAllSync<{ chapter: string }>(
    "SELECT chapter FROM downloads WHERE manga_id = ?",
    [mangaId],
  ).map(row => row.chapter);
}

export async function downloadChapterPages(
  mangaId: string,
  chapterKey: string,
  pages: OfflinePage[],
  onProgress?: (progress: DownloadProgress) => void,
  metadata: DownloadMetadata = {},
): Promise<OfflinePage[]> {
  if (!pages.length) throw new Error("No hay páginas para descargar.");
  const operationKey = `${mangaId}\u0000${chapterKey}`;
  const activeDownload = activeChapterDownloads.get(operationKey);
  if (activeDownload) return activeDownload.promise;
  let cancelled = false;
  let activeTask: FileSystem.DownloadResumable | null = null;
  const control: ActiveChapterDownload = {
    promise: Promise.resolve([]),
    cancel: async () => {
      cancelled = true;
      await activeTask?.cancelAsync();
    },
  };
  const operation = downloadChapterPagesOnce(mangaId, chapterKey, pages, {
    isCancelled: () => cancelled,
    setTask: task => { activeTask = task; if (cancelled && task) void task.cancelAsync(); },
  }, onProgress, metadata);
  control.promise = operation;
  activeChapterDownloads.set(operationKey, control);
  try {
    return await operation;
  } finally {
    if (activeChapterDownloads.get(operationKey) === control) activeChapterDownloads.delete(operationKey);
  }
}

export async function cancelChapterDownload(mangaId: string, chapterKey: string): Promise<boolean> {
  const active = activeChapterDownloads.get(`${mangaId}\u0000${chapterKey}`);
  if (!active) return false;
  await active.cancel();
  return true;
}

async function downloadChapterPagesOnce(
  mangaId: string,
  chapterKey: string,
  pages: OfflinePage[],
  control: { isCancelled: () => boolean; setTask: (task: FileSystem.DownloadResumable | null) => void },
  onProgress?: (progress: DownloadProgress) => void,
  metadata: DownloadMetadata = {},
): Promise<OfflinePage[]> {
  await FileSystem.makeDirectoryAsync(ROOT, { intermediates: true });
  const chapterDir = `${ROOT}${safeName(mangaId)}/${safeName(chapterKey)}/`;
  await FileSystem.makeDirectoryAsync(chapterDir, { intermediates: true });
  const localPages: OfflinePage[] = [];
  const filesCreatedByThisRun: string[] = [];
  const cleanupCreatedFiles = async () => {
    for (const uri of filesCreatedByThisRun) {
      try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch { /* best effort cleanup */ }
    }
  };
  for (let i = 0; i < pages.length; i += 1) {
    if (control.isCancelled()) {
      await cleanupCreatedFiles();
      throw new OfflineDownloadCancelledError();
    }
    const page = pages[i];
    const extension = page.uri.match(/\.(jpg|jpeg|png|webp)(?:\?|$)/i)?.[1] ?? "jpg";
    const destination = `${chapterDir}${String(page.id).padStart(4, "0")}.${extension}`;
    const existing = await FileSystem.getInfoAsync(destination);
    if (existing.exists && existing.size && existing.size > 0) {
      localPages.push({ id: page.id, uri: destination });
    } else {
      try {
        const task = FileSystem.createDownloadResumable(page.uri, destination, {
          headers: { Referer: metadata.referer ?? "https://zonatmo.org/" },
        });
        control.setTask(task);
        const result = await task.downloadAsync();
        control.setTask(null);
        if (!result || control.isCancelled()) throw new OfflineDownloadCancelledError();
        const downloaded = await FileSystem.getInfoAsync(result.uri);
        if (!downloaded.exists || !("size" in downloaded) || downloaded.size <= 0) {
          throw new Error(`La página ${i + 1} llegó vacía.`);
        }
        localPages.push({ id: page.id, uri: result.uri });
        filesCreatedByThisRun.push(result.uri);
      } catch (error) {
        control.setTask(null);
        await cleanupCreatedFiles();
        try { await FileSystem.deleteAsync(destination, { idempotent: true }); } catch { /* remove a partial file */ }
        throw error;
      }
    }
    onProgress?.({ completed: i + 1, total: pages.length });
  }
  db.runSync("DELETE FROM downloads WHERE manga_id = ? AND chapter = ?", [mangaId, chapterKey]);
  db.runSync(
    "INSERT INTO downloads (manga_id, chapter, local_path, title, chapter_title, cover_url, source_type) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [mangaId, chapterKey, JSON.stringify(localPages), metadata.title ?? null, metadata.chapterTitle ?? null, metadata.coverUrl ?? null, metadata.sourceType ?? "standard"],
  );
  return localPages;
}

export async function deleteDownloadedChapter(mangaId: string, chapterKey: string): Promise<void> {
  const pages = getDownloadedChapterPages(mangaId, chapterKey);
  if (pages?.length) {
    const folders = new Set(pages.map(page => page.uri.substring(0, page.uri.lastIndexOf("/"))));
    for (const folder of folders) {
      try { await FileSystem.deleteAsync(`${folder}/`, { idempotent: true }); } catch { /* ignore cleanup errors */ }
    }
  }
  db.runSync("DELETE FROM downloads WHERE manga_id = ? AND chapter = ?", [mangaId, chapterKey]);
}

export type DownloadedChapterRecord = {
  manga_id: string;
  chapter: string;
  local_path: string | null;
  title: string | null;
  chapter_title: string | null;
  cover_url: string | null;
  source_type: "standard" | "adult-hitomi" | "adult-tmohentai";
  page_count: number;
  size_bytes: number;
};

export type DownloadMetadata = {
  title?: string;
  chapterTitle?: string;
  coverUrl?: string | null;
  sourceType?: DownloadedChapterRecord["source_type"];
  referer?: string;
};

export async function getAllDownloadedChapters(): Promise<DownloadedChapterRecord[]> {
  const rows = db.getAllSync<{ manga_id: string; chapter: string; local_path: string | null; title: string | null; chapter_title: string | null; cover_url: string | null; source_type: DownloadedChapterRecord["source_type"] }>(
    "SELECT manga_id, chapter, local_path, title, chapter_title, cover_url, source_type FROM downloads ORDER BY manga_id COLLATE NOCASE, chapter COLLATE NOCASE",
  );
  const records: DownloadedChapterRecord[] = [];
  for (const row of rows) {
    let pages: OfflinePage[] = [];
    try { pages = JSON.parse(row.local_path || "[]") as OfflinePage[]; } catch { pages = []; }
    let size = 0;
    for (const page of pages) {
      if (!page?.uri?.startsWith("file://")) continue;
      try {
        const info = await FileSystem.getInfoAsync(page.uri);
        if (info.exists && "size" in info && typeof info.size === "number") size += info.size;
      } catch { /* missing file is counted as zero */ }
    }
    records.push({ manga_id: row.manga_id, chapter: row.chapter, local_path: row.local_path, title: row.title, chapter_title: row.chapter_title, cover_url: row.cover_url, source_type: row.source_type ?? "standard", page_count: pages.length, size_bytes: size });
  }
  return records;
}

export async function deleteAllDownloadedChapters(): Promise<void> {
  try { await FileSystem.deleteAsync(ROOT, { idempotent: true }); } catch { /* cleanup best effort */ }
  db.runSync("DELETE FROM downloads");
}
