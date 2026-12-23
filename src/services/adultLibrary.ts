import { db } from "../database/db";

export type AdultFavorite = { item_id: string; title: string; format: string; updated_at: string };
export type AdultHistoryEntry = { id: number; item_id: string; title: string; chapter: number; opened_at: string };

export async function getAdultFavoriteIds(): Promise<string[]> {
  const rows = await db.getAllAsync<{ item_id: string }>("SELECT item_id FROM adult_catalog_favorites");
  return rows.map(row => row.item_id);
}

export async function getAdultHistory(): Promise<AdultHistoryEntry[]> {
  return db.getAllAsync<AdultHistoryEntry>(
    "SELECT id, item_id, title, chapter, opened_at FROM adult_catalog_history ORDER BY opened_at DESC, id DESC LIMIT 100"
  );
}

export async function toggleAdultFavorite(item: { id: string; title: string; format: string }): Promise<boolean> {
  const existing = await db.getFirstAsync<{ item_id: string }>(
    "SELECT item_id FROM adult_catalog_favorites WHERE item_id = ?", [item.id]
  );
  if (existing) {
    await db.runAsync("DELETE FROM adult_catalog_favorites WHERE item_id = ?", [item.id]);
    return false;
  }
  await db.runAsync(
    "INSERT OR REPLACE INTO adult_catalog_favorites (item_id, title, format, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)",
    [item.id, item.title, item.format]
  );
  return true;
}

export async function recordAdultChapter(item: { id: string; title: string }, chapter: number): Promise<void> {
  await db.runAsync(
    `INSERT INTO adult_catalog_history (item_id, title, chapter, opened_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(item_id, chapter) DO UPDATE SET title = excluded.title, opened_at = CURRENT_TIMESTAMP`,
    [item.id, item.title, chapter]
  );
}

export async function clearAdultHistory(): Promise<void> {
  await db.runAsync("DELETE FROM adult_catalog_history");
}
