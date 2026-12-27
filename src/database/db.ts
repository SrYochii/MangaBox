import * as SQLite from "expo-sqlite";

export const db = SQLite.openDatabaseSync("mangabox.db");

export type ReadingProgress = {
  manga_id: string;
  chapter: string;
  page: number;
  total_pages: number;
  updated_at: string;
  title?: string | null;
  source_url?: string | null;
  cover_url?: string | null;
  is_completed?: number;
};

export type CollectionStatus = "none" | "want" | "reading" | "completed" | "dropped";

export type MangaLibraryItem = {
  manga_id: string;
  title: string;
  source_url: string;
  cover_url: string | null;
  collection_status: CollectionStatus;
};

// Crea las tablas si todavía no existen; no elimina datos guardados.
db.execSync(`
  CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manga_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    source_url TEXT,
    cover_url TEXT
  );

  CREATE TABLE IF NOT EXISTS reading_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manga_id TEXT NOT NULL,
    chapter TEXT NOT NULL,
    page INTEGER NOT NULL DEFAULT 1,
    total_pages INTEGER NOT NULL DEFAULT 0,
    title TEXT,
    source_url TEXT,
    cover_url TEXT,
    is_completed INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    manga_id TEXT NOT NULL,
    chapter TEXT NOT NULL,
    local_path TEXT
  );

  CREATE TABLE IF NOT EXISTS manga_library (
    manga_id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    source_url TEXT NOT NULL,
    cover_url TEXT,
    collection_status TEXT NOT NULL DEFAULT 'none',
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

// Actualiza instalaciones anteriores sin borrar el historial existente.
const readingColumns = db.getAllSync<{ name: string }>(
  "PRAGMA table_info(reading_history)"
);
if (!readingColumns.some((column) => column.name === "total_pages")) {
  db.execSync(
    "ALTER TABLE reading_history ADD COLUMN total_pages INTEGER NOT NULL DEFAULT 0"
  );
}


const historyColumns = db.getAllSync<{ name: string }>("PRAGMA table_info(reading_history)");
if (!historyColumns.some(column => column.name === "title")) db.execSync("ALTER TABLE reading_history ADD COLUMN title TEXT");
if (!historyColumns.some(column => column.name === "source_url")) db.execSync("ALTER TABLE reading_history ADD COLUMN source_url TEXT");
if (!historyColumns.some(column => column.name === "cover_url")) db.execSync("ALTER TABLE reading_history ADD COLUMN cover_url TEXT");
if (!historyColumns.some(column => column.name === "is_completed")) db.execSync("ALTER TABLE reading_history ADD COLUMN is_completed INTEGER NOT NULL DEFAULT 0");

// Acelera la consulta del último progreso por manga sin eliminar el historial.
db.execSync(`CREATE INDEX IF NOT EXISTS idx_reading_history_latest
  ON reading_history (manga_id, updated_at DESC, id DESC)`);

// Metadatos para mostrar descargas de todos los proveedores en una sola biblioteca.
const downloadColumns = db.getAllSync<{ name: string }>("PRAGMA table_info(downloads)");
if (!downloadColumns.some(column => column.name === "title")) db.execSync("ALTER TABLE downloads ADD COLUMN title TEXT");
if (!downloadColumns.some(column => column.name === "chapter_title")) db.execSync("ALTER TABLE downloads ADD COLUMN chapter_title TEXT");
if (!downloadColumns.some(column => column.name === "cover_url")) db.execSync("ALTER TABLE downloads ADD COLUMN cover_url TEXT");
if (!downloadColumns.some(column => column.name === "source_type")) db.execSync("ALTER TABLE downloads ADD COLUMN source_type TEXT NOT NULL DEFAULT 'standard'");

db.execSync(`
  CREATE TABLE IF NOT EXISTS read_chapters (
    manga_id TEXT NOT NULL,
    chapter TEXT NOT NULL,
    read_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (manga_id, chapter)
  );
`);

// Caché persistente para el catálogo y los metadatos de filtros.
db.execSync(`
  CREATE TABLE IF NOT EXISTS app_cache (
    cache_key TEXT PRIMARY KEY NOT NULL,
    cache_value TEXT NOT NULL,
    saved_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_migrations (
    migration_id TEXT PRIMARY KEY NOT NULL,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  -- Caché persistente específica de TMOHentai.
  -- Se crean explícitamente porque las funciones de tmoHentai dependen de ellas.
  CREATE TABLE IF NOT EXISTS tmo_catalog_pages (
    page_key TEXT PRIMARY KEY NOT NULL,
    query_text TEXT NOT NULL DEFAULT '',
    sort_order TEXT NOT NULL DEFAULT '',
    page_number INTEGER NOT NULL CHECK (page_number > 0),
    items_json TEXT NOT NULL,
    has_more INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tmo_catalog_genres (
    normalized_tag TEXT PRIMARY KEY NOT NULL,
    display_tag TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tmo_catalog_pages_updated
    ON tmo_catalog_pages(updated_at DESC);

  CREATE INDEX IF NOT EXISTS idx_tmo_catalog_genres_display
    ON tmo_catalog_genres(display_tag COLLATE NOCASE);
`);


// Configuración local del acceso restringido (+18). El código se valida offline.
db.execSync(`
  CREATE TABLE IF NOT EXISTS adult_access_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    installation_id TEXT NOT NULL,
    activated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS adult_catalog_favorites (
    item_id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    format TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS adult_catalog_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(item_id, chapter)
  );

  CREATE INDEX IF NOT EXISTS idx_adult_catalog_history_latest
    ON adult_catalog_history(opened_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS adult_catalog_items (
    item_id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    normalized_title TEXT NOT NULL,
    alternate_title TEXT,
    normalized_alternate_title TEXT,
    description TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL,
    status TEXT NOT NULL,
    chapter_count INTEGER NOT NULL DEFAULT 0,
    year INTEGER,
    language TEXT,
    category TEXT,
    cover_url TEXT,
    source_url TEXT,
    item_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_adult_catalog_items_title
    ON adult_catalog_items(normalized_title);
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_items_alternate_title
    ON adult_catalog_items(normalized_alternate_title);
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_items_filters
    ON adult_catalog_items(format, status, year, language, category);
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_items_updated
    ON adult_catalog_items(updated_at DESC);

  CREATE TABLE IF NOT EXISTS adult_catalog_search_terms (
    item_id TEXT NOT NULL,
    term TEXT NOT NULL,
    PRIMARY KEY(item_id, term)
  );
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_search_terms_term
    ON adult_catalog_search_terms(term COLLATE NOCASE, item_id);

  CREATE TABLE IF NOT EXISTS adult_catalog_item_tags (
    item_id TEXT NOT NULL,
    normalized_tag TEXT NOT NULL,
    PRIMARY KEY(item_id, normalized_tag)
  );
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_item_tags_tag
    ON adult_catalog_item_tags(normalized_tag, item_id);

  CREATE TABLE IF NOT EXISTS adult_catalog_pages (
    list_type TEXT NOT NULL CHECK (list_type IN ('spanish', 'all')),
    page INTEGER NOT NULL CHECK (page > 0),
    item_count INTEGER NOT NULL,
    has_more INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(list_type, page)
  );

  CREATE TABLE IF NOT EXISTS adult_catalog_listings (
    list_type TEXT NOT NULL CHECK (list_type IN ('spanish', 'all')),
    item_id TEXT NOT NULL,
    page INTEGER NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY(list_type, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_listings_order
    ON adult_catalog_listings(list_type, page, position);

  CREATE TABLE IF NOT EXISTS adult_catalog_search_pages (
    query_key TEXT NOT NULL,
    page INTEGER NOT NULL CHECK (page > 0),
    position INTEGER NOT NULL,
    item_id TEXT NOT NULL,
    PRIMARY KEY(query_key, page, position),
    UNIQUE(query_key, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_adult_catalog_search_pages_order
    ON adult_catalog_search_pages(query_key, page, position);
  CREATE TABLE IF NOT EXISTS adult_catalog_search_page_state (
    query_key TEXT NOT NULL,
    page INTEGER NOT NULL CHECK (page > 0),
    item_count INTEGER NOT NULL,
    has_more INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(query_key, page)
  );
`);

function createLocalInstallationId(): string {
  return `mbx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export type AdultAccessSettings = { enabled: boolean; installationId: string; activatedAt: string | null };

export async function getAdultAccessSettings(): Promise<AdultAccessSettings> {
  let row = await db.getFirstAsync<{ enabled: number; installation_id: string; activated_at: string | null }>(
    "SELECT enabled, installation_id, activated_at FROM adult_access_settings WHERE id = 1"
  );
  if (!row) {
    const installationId = createLocalInstallationId();
    await db.runAsync(
      "INSERT INTO adult_access_settings (id, enabled, installation_id, activated_at) VALUES (1, 0, ?, NULL)",
      [installationId],
    );
    row = { enabled: 0, installation_id: installationId, activated_at: null };
  }
  return { enabled: row.enabled === 1, installationId: row.installation_id, activatedAt: row.activated_at };
}

export async function setAdultAccessEnabled(enabled: boolean): Promise<void> {
  const settings = await getAdultAccessSettings();
  await db.runAsync(
    "UPDATE adult_access_settings SET enabled = ?, activated_at = ? WHERE id = 1",
    [enabled ? 1 : 0, enabled ? new Date().toISOString() : null],
  );
}

export async function getAppCache(key: string): Promise<{ value: string; savedAt: number } | null> {
  const row = await db.getFirstAsync<{ cache_value: string; saved_at: number }>(
    "SELECT cache_value, saved_at FROM app_cache WHERE cache_key = ?", [key]
  );
  return row ? { value: row.cache_value, savedAt: row.saved_at } : null;
}

export async function getAppCacheMany(keys: string[]): Promise<Map<string, { value: string; savedAt: number }>> {
  const uniqueKeys = Array.from(new Set(keys));
  const cached = new Map<string, { value: string; savedAt: number }>();
  const chunkSize = 400;
  for (let index = 0; index < uniqueKeys.length; index += chunkSize) {
    const chunk = uniqueKeys.slice(index, index + chunkSize);
    if (chunk.length === 0) continue;
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db.getAllAsync<{ cache_key: string; cache_value: string; saved_at: number }>(
      `SELECT cache_key, cache_value, saved_at FROM app_cache WHERE cache_key IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) cached.set(row.cache_key, { value: row.cache_value, savedAt: row.saved_at });
  }
  return cached;
}

export async function getAppCacheByPrefix(
  prefix: string,
  limit = 100,
): Promise<Array<{ key: string; value: string; savedAt: number }>> {
  if (!prefix || !Number.isFinite(limit) || limit <= 0) return [];
  const rows = await db.getAllAsync<{ cache_key: string; cache_value: string; saved_at: number }>(
    `SELECT cache_key, cache_value, saved_at FROM app_cache
     WHERE substr(cache_key, 1, ?) = ?
     ORDER BY saved_at DESC, cache_key DESC LIMIT ?`,
    [prefix.length, prefix, Math.floor(limit)],
  );
  return rows.map(row => ({ key: row.cache_key, value: row.cache_value, savedAt: row.saved_at }));
}

export type AdultCatalogDbItem = {
  id: string; title: string; alternateTitle?: string; format: string; status: string;
  chapterCount: number; description: string; tags: string[]; hitomiTags?: string[];
  year?: number; language?: string; category?: string; source: string;
  coverUrl?: string; sourceUrl?: string;
};
export type AdultCatalogDbPage = { items: AdultCatalogDbItem[]; hasMore: boolean; updatedAt: number };
type AdultCatalogSqlRunner = Pick<SQLite.SQLiteDatabase, "runAsync">;

function normalizeAdultCatalogText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function adultCatalogTokens(item: AdultCatalogDbItem): string[] {
  const text = [item.title, item.alternateTitle ?? "", item.format, item.status,
    item.language ?? "", item.category ?? "", ...(item.hitomiTags ?? []), ...item.tags, item.description].join(" ");
  return [...new Set(normalizeAdultCatalogText(text).split(/\s+/).filter(token => token.length >= 2))].slice(0, 160);
}

async function upsertAdultCatalogItem(txn: AdultCatalogSqlRunner, item: AdultCatalogDbItem, updatedAt: number): Promise<void> {
  if (!item.id.trim() || !item.title.trim() || !item.format || !item.sourceUrl) return;
  await txn.runAsync(
    `INSERT INTO adult_catalog_items (
       item_id, title, normalized_title, alternate_title, normalized_alternate_title,
       description, format, status, chapter_count, year, language, category,
       cover_url, source_url, item_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET
       title = excluded.title, normalized_title = excluded.normalized_title,
       alternate_title = excluded.alternate_title, normalized_alternate_title = excluded.normalized_alternate_title,
       description = excluded.description, format = excluded.format, status = excluded.status,
       chapter_count = excluded.chapter_count, year = excluded.year, language = excluded.language,
       category = excluded.category, cover_url = COALESCE(excluded.cover_url, adult_catalog_items.cover_url),
       source_url = excluded.source_url, item_json = excluded.item_json, updated_at = excluded.updated_at`,
    [item.id, item.title, normalizeAdultCatalogText(item.title), item.alternateTitle ?? null,
      item.alternateTitle ? normalizeAdultCatalogText(item.alternateTitle) : null,
      item.description ?? "", item.format, item.status, Math.max(0, Number(item.chapterCount) || 0),
      item.year != null && Number.isFinite(item.year) ? item.year : null, item.language ?? null, item.category ?? null,
      item.coverUrl ?? null, item.sourceUrl, JSON.stringify(item), updatedAt],
  );
  await txn.runAsync("DELETE FROM adult_catalog_search_terms WHERE item_id = ?", [item.id]);
  const terms = adultCatalogTokens(item);
  for (let index = 0; index < terms.length; index += 200) {
    const chunk = terms.slice(index, index + 200);
    await txn.runAsync(
      `INSERT OR IGNORE INTO adult_catalog_search_terms(item_id, term) VALUES ${chunk.map(() => "(?, ?)").join(",")}`,
      chunk.flatMap(term => [item.id, term]),
    );
  }
  await txn.runAsync("DELETE FROM adult_catalog_item_tags WHERE item_id = ?", [item.id]);
  const tags = [...new Set([...(item.hitomiTags ?? [])]
    .map(normalizeAdultCatalogText).filter(Boolean))];
  for (let index = 0; index < tags.length; index += 200) {
    const chunk = tags.slice(index, index + 200);
    await txn.runAsync(
      `INSERT OR IGNORE INTO adult_catalog_item_tags(item_id, normalized_tag) VALUES ${chunk.map(() => "(?, ?)").join(",")}`,
      chunk.flatMap(tag => [item.id, tag]),
    );
  }
}

function uniqueAdultCatalogItems(items: AdultCatalogDbItem[]): AdultCatalogDbItem[] {
  return [...new Map(items.filter(item => item.id.trim() && item.title.trim() && item.format && item.sourceUrl)
    .map(item => [item.id, item])).values()];
}

export async function upsertAdultCatalogItems(items: AdultCatalogDbItem[]): Promise<void> {
  const uniqueItems = uniqueAdultCatalogItems(items);
  if (!uniqueItems.length) return;
  const updatedAt = Date.now();

  // Mantiene cada ficha y sus índices de búsqueda/etiquetas sincronizados.
  // Una sola transacción también reduce el coste de muchas escrituras pequeñas
  // cuando se importa una página completa del catálogo.
  await db.withExclusiveTransactionAsync(async txn => {
    for (const item of uniqueItems) {
      await upsertAdultCatalogItem(txn, item, updatedAt);
    }
  });
}

export async function saveAdultCatalogPage(
  listType: "spanish" | "all", page: number, items: AdultCatalogDbItem[],
  hasMore: boolean, expectedItemCount: number,
): Promise<boolean> {
  const uniqueItems = uniqueAdultCatalogItems(items);
  if (!Number.isInteger(page) || page < 1 || expectedItemCount < 1 || uniqueItems.length !== expectedItemCount) return false;
  // Guarda las fichas antes de cambiar las referencias de página. Si falla el
  // almacenamiento, la página completa anterior continúa disponible.
  await upsertAdultCatalogItems(uniqueItems);
  const updatedAt = Date.now();
  await db.withExclusiveTransactionAsync(async txn => {
    await txn.runAsync("DELETE FROM adult_catalog_listings WHERE list_type = ? AND page = ?", [listType, page]);
    for (let index = 0; index < uniqueItems.length; index += 1) {
      const item = uniqueItems[index];
      await txn.runAsync(
        `INSERT INTO adult_catalog_listings(list_type, item_id, page, position) VALUES (?, ?, ?, ?)
         ON CONFLICT(list_type, item_id) DO UPDATE SET page = excluded.page, position = excluded.position`,
        [listType, item.id, page, index],
      );
    }
    await txn.runAsync(
      `INSERT INTO adult_catalog_pages(list_type, page, item_count, has_more, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(list_type, page) DO UPDATE SET item_count = excluded.item_count,
         has_more = excluded.has_more, updated_at = excluded.updated_at`,
      [listType, page, uniqueItems.length, hasMore ? 1 : 0, updatedAt],
    );
    await txn.runAsync(
      "UPDATE adult_catalog_pages SET item_count = (" +
      "SELECT COUNT(*) FROM adult_catalog_listings AS listings " +
      "WHERE listings.list_type = adult_catalog_pages.list_type AND listings.page = adult_catalog_pages.page) " +
      "WHERE list_type = ?",
      [listType],
    );
    await txn.runAsync(
      "DELETE FROM adult_catalog_pages WHERE list_type = ? AND item_count = 0",
      [listType],
    );
  });
  return true;
}

export async function saveAdultCatalogSearchPage(
  query: string, page: number, items: AdultCatalogDbItem[], hasMore: boolean, expectedItemCount: number,
): Promise<boolean> {
  const queryKey = query.trim().toLocaleLowerCase();
  const uniqueItems = uniqueAdultCatalogItems(items);
  if (!queryKey || !Number.isInteger(page) || page < 1 || expectedItemCount < 1 || uniqueItems.length !== expectedItemCount) return false;
  await upsertAdultCatalogItems(uniqueItems);
  const updatedAt = Date.now();
  await db.withExclusiveTransactionAsync(async txn => {
    await txn.runAsync("DELETE FROM adult_catalog_search_pages WHERE query_key = ? AND page = ?", [queryKey, page]);
    for (let index = 0; index < uniqueItems.length; index += 1) {
      const item = uniqueItems[index];
      await txn.runAsync(
        `INSERT INTO adult_catalog_search_pages(query_key, page, position, item_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(query_key, item_id) DO UPDATE SET page = excluded.page, position = excluded.position`,
        [queryKey, page, index, item.id],
      );
    }
    await txn.runAsync(
      `INSERT INTO adult_catalog_search_page_state(query_key, page, item_count, has_more, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(query_key, page) DO UPDATE SET item_count = excluded.item_count,
         has_more = excluded.has_more, updated_at = excluded.updated_at`,
      [queryKey, page, uniqueItems.length, hasMore ? 1 : 0, updatedAt],
    );
    await txn.runAsync(
      "UPDATE adult_catalog_search_page_state SET item_count = (" +
      "SELECT COUNT(*) FROM adult_catalog_search_pages AS results " +
      "WHERE results.query_key = adult_catalog_search_page_state.query_key " +
      "AND results.page = adult_catalog_search_page_state.page) WHERE query_key = ?",
      [queryKey],
    );
    await txn.runAsync(
      "DELETE FROM adult_catalog_search_page_state WHERE query_key = ? AND item_count = 0",
      [queryKey],
    );
  });
  return true;
}

export async function pruneAdultCatalogSearchPages(maximumQueries = 80): Promise<void> {
  if (!Number.isFinite(maximumQueries) || maximumQueries < 0) return;
  const limit = Math.floor(maximumQueries);
  await db.withExclusiveTransactionAsync(async txn => {
    await txn.runAsync(
      "DELETE FROM adult_catalog_search_pages WHERE query_key NOT IN (" +
      "SELECT query_key FROM adult_catalog_search_page_state GROUP BY query_key " +
      "ORDER BY MAX(updated_at) DESC, query_key ASC LIMIT ?)",
      [limit],
    );
    await txn.runAsync(
      "DELETE FROM adult_catalog_search_page_state WHERE query_key NOT IN (" +
      "SELECT query_key FROM adult_catalog_search_page_state GROUP BY query_key " +
      "ORDER BY MAX(updated_at) DESC, query_key ASC LIMIT ?)",
      [limit],
    );
  });
}

function adultCatalogItemFromJson(row: { item_json: string; cover_url: string | null; source_url: string | null }): AdultCatalogDbItem | null {
  try {
    const item = JSON.parse(row.item_json) as AdultCatalogDbItem;
    const validId = typeof item?.id === "string" && (/^\d+$/.test(item.id) || /^tmohentai:[\w.-]+$/i.test(item.id));
    if (!item || !validId || typeof item.title !== "string" ||
        typeof item.format !== "string" || typeof item.status !== "string" ||
        !Number.isFinite(item.chapterCount) || typeof item.description !== "string" || !Array.isArray(item.tags) ||
        (item.hitomiTags !== undefined && !Array.isArray(item.hitomiTags))) return null;
    return { ...item, coverUrl: row.cover_url ?? undefined, sourceUrl: row.source_url ?? undefined };
  } catch {
    return null;
  }
}

export async function getAdultCatalogPage(listType: "spanish" | "all", page: number): Promise<AdultCatalogDbPage | null> {
  if (!Number.isInteger(page) || page < 1) return null;
  const state = await db.getFirstAsync<{ item_count: number; has_more: number; updated_at: number }>(
    "SELECT item_count, has_more, updated_at FROM adult_catalog_pages WHERE list_type = ? AND page = ?",
    [listType, page],
  );
  if (!state || state.item_count < 1) return null;
  const rows = await db.getAllAsync<{ item_json: string; cover_url: string | null; source_url: string | null }>(
    `SELECT items.item_json, items.cover_url, items.source_url
     FROM adult_catalog_listings AS listings JOIN adult_catalog_items AS items ON items.item_id = listings.item_id
     WHERE listings.list_type = ? AND listings.page = ? ORDER BY listings.position ASC`,
    [listType, page],
  );
  const items = rows.map(adultCatalogItemFromJson).filter((item): item is AdultCatalogDbItem => !!item);
  if (items.length !== state.item_count) return null;
  return { items, hasMore: state.has_more === 1, updatedAt: state.updated_at };
}

export async function getAdultCatalogItemsForFilters(
  listType: "spanish" | "all", format: string, tag: string, limit = 1000,
): Promise<AdultCatalogDbItem[]> {
  const normalizedTag = normalizeAdultCatalogText(tag);
  const rows = await db.getAllAsync<{ item_json: string; cover_url: string | null; source_url: string | null }>(
    "SELECT items.item_json, items.cover_url, items.source_url " +
    "FROM adult_catalog_listings AS listings JOIN adult_catalog_items AS items ON items.item_id = listings.item_id " +
    "WHERE listings.list_type = ? AND (? = 'Todo' OR items.format = ?) " +
    "AND (? = '' OR EXISTS (SELECT 1 FROM adult_catalog_item_tags AS tags " +
    "WHERE tags.item_id = items.item_id AND tags.normalized_tag = ?)) " +
    "ORDER BY listings.page ASC, listings.position ASC LIMIT ?",
    [listType, format, format, normalizedTag, normalizedTag, Math.max(1, Math.min(2000, Math.floor(limit)))],
  );
  return rows.map(adultCatalogItemFromJson).filter((item): item is AdultCatalogDbItem => !!item);
}

export async function getAdultCatalogSearchPage(query: string, page: number): Promise<AdultCatalogDbPage | null> {
  const queryKey = query.trim().toLocaleLowerCase();
  if (!queryKey || !Number.isInteger(page) || page < 1) return null;
  const state = await db.getFirstAsync<{ item_count: number; has_more: number; updated_at: number }>(
    "SELECT item_count, has_more, updated_at FROM adult_catalog_search_page_state WHERE query_key = ? AND page = ?",
    [queryKey, page],
  );
  if (!state || state.item_count < 1) return null;
  const rows = await db.getAllAsync<{ item_json: string; cover_url: string | null; source_url: string | null }>(
    `SELECT items.item_json, items.cover_url, items.source_url
     FROM adult_catalog_search_pages AS results JOIN adult_catalog_items AS items ON items.item_id = results.item_id
     WHERE results.query_key = ? AND results.page = ? ORDER BY results.position ASC`,
    [queryKey, page],
  );
  const items = rows.map(adultCatalogItemFromJson).filter((item): item is AdultCatalogDbItem => !!item);
  if (items.length !== state.item_count) return null;
  return { items, hasMore: state.has_more === 1, updatedAt: state.updated_at };
}

export async function getAdultCatalogItemsByIds(ids: string[]): Promise<AdultCatalogDbItem[]> {
  const uniqueIds = [...new Set(ids)].filter(Boolean);
  const result: AdultCatalogDbItem[] = [];
  const chunkSize = 400;
  for (let index = 0; index < uniqueIds.length; index += chunkSize) {
    const chunk = uniqueIds.slice(index, index + chunkSize);
    if (!chunk.length) continue;
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db.getAllAsync<{ item_json: string; cover_url: string | null; source_url: string | null }>(
      `SELECT item_json, cover_url, source_url FROM adult_catalog_items WHERE item_id IN (${placeholders})`,
      chunk,
    );
    result.push(...rows.map(adultCatalogItemFromJson).filter((item): item is AdultCatalogDbItem => !!item));
  }
  const order = new Map(uniqueIds.map((id, index) => [id, index]));
  return result.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

export type TmoStoredCatalogPage = { items: AdultCatalogDbItem[]; page: number; hasMore: boolean; updatedAt: number };

function tmoPageStorageKey(query: string, sort: string, page: number): string {
  return `${sort}::${query.trim().toLocaleLowerCase()}::${page}`;
}

export async function saveTmoCatalogPage(
  query: string, sort: string, page: number, items: AdultCatalogDbItem[], hasMore: boolean,
): Promise<void> {
  if (!Number.isInteger(page) || page < 1 || !items.length) return;
  await upsertAdultCatalogItems(items);
  await db.runAsync(
    `INSERT INTO tmo_catalog_pages(page_key, query_text, sort_order, page_number, items_json, has_more, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(page_key) DO UPDATE SET items_json = excluded.items_json, has_more = excluded.has_more, updated_at = excluded.updated_at`,
    [tmoPageStorageKey(query, sort, page), query.trim().toLocaleLowerCase(), sort, page, JSON.stringify(items), hasMore ? 1 : 0, Date.now()],
  );
}

export async function getTmoCatalogPage(
  query: string, sort: string, page: number,
): Promise<TmoStoredCatalogPage | null> {
  const row = await db.getFirstAsync<{ items_json: string; page_number: number; has_more: number; updated_at: number }>(
    'SELECT items_json, page_number, has_more, updated_at FROM tmo_catalog_pages WHERE page_key = ?',
    [tmoPageStorageKey(query, sort, page)],
  );
  if (!row) return null;
  try {
    const items = JSON.parse(row.items_json) as AdultCatalogDbItem[];
    if (!Array.isArray(items)) return null;
    return { items, page: row.page_number, hasMore: row.has_more === 1, updatedAt: row.updated_at };
  } catch { return null; }
}

export async function saveTmoCatalogGenres(tags: string[]): Promise<void> {
  const unique = new Map<string, string>();
  for (const raw of tags) {
    const display = raw.trim().replace(/\s+/g, ' ');
    const normalized = normalizeAdultCatalogText(display);
    if (display && normalized) unique.set(normalized, display);
  }
  if (!unique.size) return;
  const now = Date.now();
  const values = [...unique.entries()];
  await db.withExclusiveTransactionAsync(async txn => {
    for (const [normalized, display] of values) {
      await txn.runAsync(
        `INSERT INTO tmo_catalog_genres(normalized_tag, display_tag, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(normalized_tag) DO UPDATE SET display_tag = excluded.display_tag, updated_at = excluded.updated_at`,
        [normalized, display, now],
      );
    }
  });
}

export async function getTmoCatalogGenres(): Promise<string[]> {
  let rows = await db.getAllAsync<{ display_tag: string }>(
    'SELECT display_tag FROM tmo_catalog_genres ORDER BY display_tag COLLATE NOCASE ASC',
  );
  // Migración progresiva: aprovecha etiquetas de fichas TMO que ya estaban
  // guardadas en versiones anteriores antes de crear el índice persistente.
  if (!rows.length) {
    const storedItems = await db.getAllAsync<{ item_json: string }>(
      "SELECT item_json FROM adult_catalog_items WHERE item_json LIKE '%tmohentai%'",
    );
    const discovered: string[] = [];
    for (const row of storedItems) {
      try {
        const item = JSON.parse(row.item_json) as { provider?: string; tags?: string[] };
        if (item.provider === 'tmohentai' && Array.isArray(item.tags)) discovered.push(...item.tags);
      } catch { /* Ignora registros antiguos dañados sin afectar el catálogo. */ }
    }
    if (discovered.length) {
      await saveTmoCatalogGenres(discovered);
      rows = await db.getAllAsync<{ display_tag: string }>(
        'SELECT display_tag FROM tmo_catalog_genres ORDER BY display_tag COLLATE NOCASE ASC',
      );
    }
  }
  return rows.map(row => row.display_tag);
}

export async function searchAdultCatalogItems(query: string, limit = 500): Promise<AdultCatalogDbItem[]> {
  const terms = [...new Set(normalizeAdultCatalogText(query).split(/\s+/).filter(term => term.length >= 2))].slice(0, 8);
  if (!terms.length) return [];
  const patterns = terms.map(term => term + "%");
  const matching = patterns.map(() => "search_terms.term LIKE ? ESCAPE char(92)").join(" OR ");
  const required = patterns.map(() => "MAX(CASE WHEN search_terms.term LIKE ? ESCAPE char(92) THEN 1 ELSE 0 END) = 1").join(" AND ");
  const rows = await db.getAllAsync<{ item_json: string; cover_url: string | null; source_url: string | null }>(
    `SELECT items.item_json, items.cover_url, items.source_url
     FROM adult_catalog_items AS items JOIN adult_catalog_search_terms AS search_terms ON search_terms.item_id = items.item_id
     WHERE (${matching}) GROUP BY items.item_id HAVING ${required}
     ORDER BY items.updated_at DESC, items.normalized_title ASC LIMIT ?`,
    [...patterns, ...patterns, Math.max(1, Math.min(1000, Math.floor(limit)))],
  );
  return rows.map(adultCatalogItemFromJson).filter((item): item is AdultCatalogDbItem => !!item);
}

export async function setAppCacheMany(
  entries: Array<{ key: string; value: string; savedAt?: number }>,
): Promise<void> {
  const chunkSize = 300;
  for (let index = 0; index < entries.length; index += chunkSize) {
    const chunk = entries.slice(index, index + chunkSize);
    if (chunk.length === 0) continue;
    const valuesSql = chunk.map(() => "(?, ?, ?)").join(",");
    const params = chunk.flatMap(entry => [entry.key, entry.value, entry.savedAt ?? Date.now()]);
    await db.runAsync(
      `INSERT INTO app_cache (cache_key, cache_value, saved_at) VALUES ${valuesSql}
       ON CONFLICT(cache_key) DO UPDATE SET cache_value = excluded.cache_value, saved_at = excluded.saved_at`,
      params,
    );
  }
}

export async function setAppCache(key: string, value: string, savedAt = Date.now()): Promise<void> {
  await db.runAsync(
    `INSERT INTO app_cache (cache_key, cache_value, saved_at) VALUES (?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET cache_value = excluded.cache_value, saved_at = excluded.saved_at`,
    [key, value, savedAt]
  );
}

export async function pruneAppCachePrefix(prefix: string, maximumEntries: number): Promise<void> {
  if (!prefix || !Number.isFinite(maximumEntries) || maximumEntries < 0) return;
  const limit = Math.floor(maximumEntries);
  await db.runAsync(
    `DELETE FROM app_cache
     WHERE substr(cache_key, 1, ?) = ?
       AND cache_key NOT IN (
         SELECT cache_key FROM app_cache
         WHERE substr(cache_key, 1, ?) = ?
         ORDER BY saved_at DESC, cache_key DESC
         LIMIT ?
       )`,
    [prefix.length, prefix, prefix.length, prefix, limit],
  );
}

const favoriteColumns = db.getAllSync<{ name: string }>(
  "PRAGMA table_info(favorites)"
);
if (!favoriteColumns.some((column) => column.name === "source_url")) {
  db.execSync("ALTER TABLE favorites ADD COLUMN source_url TEXT");
}
if (!favoriteColumns.some((column) => column.name === "cover_url")) {
  db.execSync("ALTER TABLE favorites ADD COLUMN cover_url TEXT");
}



// Normaliza títulos promocionales antiguos una sola vez. La migración conserva
// todos los registros de lectura y no vuelve a recorrer las tablas en cada inicio.
const storedTitleBase = "CASE WHEN lower(trim(title)) LIKE 'ver %' THEN substr(trim(title), 5) WHEN lower(trim(title)) LIKE 'leer %' THEN substr(trim(title), 6) ELSE trim(title) END";
const storedTitleClean = `trim(
  CASE
    WHEN lower(${storedTitleBase}) LIKE '% online gratis' THEN substr(${storedTitleBase}, 1, length(${storedTitleBase}) - length(' online gratis'))
    WHEN lower(${storedTitleBase}) LIKE '% online' THEN substr(${storedTitleBase}, 1, length(${storedTitleBase}) - length(' online'))
    WHEN lower(${storedTitleBase}) LIKE '% gratis' THEN substr(${storedTitleBase}, 1, length(${storedTitleBase}) - length(' gratis'))
    ELSE ${storedTitleBase}
  END
)`;
const titleNormalizationMigration = db.getFirstSync<{ migration_id: string }>(
  "SELECT migration_id FROM app_migrations WHERE migration_id = ?",
  ["normalize-promotional-titles-v1"],
);
if (!titleNormalizationMigration) {
  db.withTransactionSync(() => {
    db.execSync(`
      UPDATE manga_library SET title = ${storedTitleClean}
        WHERE title IS NOT NULL AND title <> ${storedTitleClean};
      UPDATE favorites SET title = ${storedTitleClean}
        WHERE title IS NOT NULL AND title <> ${storedTitleClean};
      UPDATE reading_history SET title = ${storedTitleClean}
        WHERE title IS NOT NULL AND title <> ${storedTitleClean};
      INSERT INTO app_migrations (migration_id) VALUES ('normalize-promotional-titles-v1');
    `);
  });
}


export async function getFavoriteIds(): Promise<string[]> {
  const rows = await db.getAllAsync<{ manga_id: string }>(
    "SELECT manga_id FROM favorites"
  );

  return rows.map((row) => row.manga_id);
}

export type FavoriteItem = {
  manga_id: string;
  title: string;
  source_url: string | null;
  cover_url: string | null;
};

export async function getFavorites(): Promise<FavoriteItem[]> {
  return db.getAllAsync<FavoriteItem>(
    "SELECT manga_id, title, source_url, cover_url FROM favorites ORDER BY title COLLATE NOCASE"
  );
}

export async function saveFavorite(
  mangaId: string,
  title: string,
  isFavorite: boolean,
  sourceUrl?: string,
  coverUrl?: string | null
): Promise<void> {
  if (isFavorite) {
    await db.runAsync(
      "INSERT INTO favorites (manga_id, title, source_url, cover_url) VALUES (?, ?, ?, ?) ON CONFLICT(manga_id) DO UPDATE SET title = excluded.title, source_url = COALESCE(excluded.source_url, favorites.source_url), cover_url = COALESCE(excluded.cover_url, favorites.cover_url)",
      [mangaId, title, sourceUrl ?? null, coverUrl ?? null]
    );
  } else {
    await db.runAsync(
      "DELETE FROM favorites WHERE manga_id = ?",
      [mangaId]
    );
  }
}

export async function saveMangaLibraryItem(
  mangaId: string,
  title: string,
  sourceUrl: string,
  coverUrl?: string | null
): Promise<void> {
  await db.runAsync(
    `INSERT INTO manga_library (manga_id, title, source_url, cover_url)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(manga_id) DO UPDATE SET
       title = excluded.title,
       source_url = excluded.source_url,
       cover_url = COALESCE(excluded.cover_url, manga_library.cover_url),
       updated_at = CURRENT_TIMESTAMP`,
    [mangaId, title, sourceUrl, coverUrl ?? null]
  );
}

export async function getMangaLibrary(): Promise<MangaLibraryItem[]> {
  return db.getAllAsync<MangaLibraryItem>(
    "SELECT manga_id, title, source_url, cover_url, collection_status FROM manga_library ORDER BY title COLLATE NOCASE"
  );
}

export async function setCollectionStatus(
  mangaId: string,
  status: CollectionStatus
): Promise<void> {
  await db.runAsync(
    "UPDATE manga_library SET collection_status = ?, updated_at = CURRENT_TIMESTAMP WHERE manga_id = ?",
    [status, mangaId]
  );
}

// Actualiza favorito y biblioteca en una sola transacción para evitar
// que ambas tablas queden desincronizadas si una escritura falla.
export async function saveFavoriteAndLibrary(
  mangaId: string,
  title: string,
  isFavorite: boolean,
  sourceUrl: string,
  coverUrl?: string | null
): Promise<void> {
  await db.withTransactionAsync(async () => {
    if (isFavorite) {
      await db.runAsync(
        `INSERT INTO favorites (manga_id, title, source_url, cover_url)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(manga_id) DO UPDATE SET
           title = excluded.title,
           source_url = COALESCE(excluded.source_url, favorites.source_url),
           cover_url = COALESCE(excluded.cover_url, favorites.cover_url)`,
        [mangaId, title, sourceUrl, coverUrl ?? null]
      );
    } else {
      await db.runAsync("DELETE FROM favorites WHERE manga_id = ?", [mangaId]);
    }

    await db.runAsync(
      `INSERT INTO manga_library (manga_id, title, source_url, cover_url)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(manga_id) DO UPDATE SET
         title = excluded.title,
         source_url = excluded.source_url,
         cover_url = COALESCE(excluded.cover_url, manga_library.cover_url),
         updated_at = CURRENT_TIMESTAMP`,
      [mangaId, title, sourceUrl, coverUrl ?? null]
    );
  });
}

// Crea/actualiza la obra y su estado de colección de forma atómica.
export async function saveMangaLibraryCollection(
  mangaId: string,
  title: string,
  sourceUrl: string,
  coverUrl: string | null | undefined,
  status: CollectionStatus
): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT INTO manga_library
        (manga_id, title, source_url, cover_url, collection_status)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(manga_id) DO UPDATE SET
         title = excluded.title,
         source_url = excluded.source_url,
         cover_url = COALESCE(excluded.cover_url, manga_library.cover_url),
         collection_status = excluded.collection_status,
         updated_at = CURRENT_TIMESTAMP`,
      [mangaId, title, sourceUrl, coverUrl ?? null, status]
    );
  });
}

// Guarda el estado de colección y la entrada de Favoritos en una sola
// transacción para que ambas vistas nunca queden desincronizadas.
export async function saveMangaLibraryCollectionAndFavorite(
  mangaId: string,
  title: string,
  sourceUrl: string,
  coverUrl: string | null | undefined,
  status: CollectionStatus
): Promise<void> {
  await db.withTransactionAsync(async () => {
    if (status !== "none") {
      await db.runAsync(
        `INSERT INTO favorites (manga_id, title, source_url, cover_url)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(manga_id) DO UPDATE SET
           title = excluded.title,
           source_url = COALESCE(excluded.source_url, favorites.source_url),
           cover_url = COALESCE(excluded.cover_url, favorites.cover_url)`,
        [mangaId, title, sourceUrl, coverUrl ?? null]
      );
    }

    await db.runAsync(
      `INSERT INTO manga_library
        (manga_id, title, source_url, cover_url, collection_status)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(manga_id) DO UPDATE SET
         title = excluded.title,
         source_url = excluded.source_url,
         cover_url = COALESCE(excluded.cover_url, manga_library.cover_url),
         collection_status = excluded.collection_status,
         updated_at = CURRENT_TIMESTAMP`,
      [mangaId, title, sourceUrl, coverUrl ?? null, status]
    );
  });
}

export async function getReadingProgress(
  mangaId: string,
  chapter: string
): Promise<ReadingProgress | null> {
  const result = await db.getFirstAsync<ReadingProgress>(
    `SELECT manga_id, chapter, page, total_pages, updated_at, title, source_url, cover_url, is_completed
     FROM reading_history
     WHERE manga_id = ? AND chapter = ?
     ORDER BY updated_at DESC, id DESC
     LIMIT 1`,
    [mangaId, chapter]
  );
  return result ?? null;
}

export async function saveReadingProgress(
  mangaId: string,
  chapter: string,
  page: number,
  totalPages: number,
  metadata?: { title?: string; sourceUrl?: string; coverUrl?: string | null }
): Promise<void> {
  const completed = totalPages > 0 && page >= totalPages ? 1 : 0;
  // Elimina el registro anterior e inserta el nuevo como una sola operación
  // atómica: si falla cualquiera de las dos consultas, SQLite revierte ambas.
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      "DELETE FROM reading_history WHERE manga_id = ? AND chapter = ?",
      [mangaId, chapter]
    );
    await db.runAsync(
      `INSERT INTO reading_history
        (manga_id, chapter, page, total_pages, title, source_url, cover_url, is_completed)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [mangaId, chapter, Math.max(1, page), Math.max(0, totalPages),
        metadata?.title ?? null, metadata?.sourceUrl ?? null, metadata?.coverUrl ?? null, completed]
    );
    // Llegar a la última página marca el capítulo como leído en la misma
    // transacción que guarda el progreso. Los retrocesos nunca eliminan esta marca.
    if (completed) {
      await db.runAsync(
        `INSERT INTO read_chapters (manga_id, chapter, read_at)
         VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(manga_id, chapter) DO NOTHING`,
        [mangaId, chapter]
      );
    }
  });
}

export async function markChapterRead(mangaId: string, chapter: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO read_chapters (manga_id, chapter, read_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(manga_id, chapter) DO UPDATE SET read_at = CURRENT_TIMESTAMP`,
    [mangaId, chapter]
  );
}

export async function getReadChapterIds(mangaId: string): Promise<string[]> {
  const rows = await db.getAllAsync<{ chapter: string }>(
    "SELECT chapter FROM read_chapters WHERE manga_id = ?",
    [mangaId]
  );
  return rows.map(row => row.chapter);
}

// Devuelve el capítulo más reciente de cada manga.
export async function getReadingHistory(): Promise<ReadingProgress[]> {
  // SQLite devuelve directamente un único registro (el más reciente) por manga.
  // Antes se descargaban todas las lecturas y se filtraban en JavaScript, incluso
  // cuando el historial acumulaba cientos o miles de capítulos.
  return db.getAllAsync<ReadingProgress>(
    `SELECT h.manga_id, h.chapter, h.page, h.total_pages, h.updated_at,
            COALESCE(h.title, m.title) AS title,
            COALESCE(h.source_url, m.source_url) AS source_url,
            COALESCE(h.cover_url, m.cover_url) AS cover_url,
            h.is_completed
     FROM reading_history h
     LEFT JOIN manga_library m ON m.manga_id = h.manga_id
     WHERE h.id = (
       SELECT latest.id
       FROM reading_history latest
       WHERE latest.manga_id = h.manga_id
       ORDER BY latest.updated_at DESC, latest.id DESC
       LIMIT 1
     )
     ORDER BY h.updated_at DESC, h.id DESC`
  );
}

export async function getLastReadingProgress(): Promise<ReadingProgress | null> {
  const result = await db.getFirstAsync<ReadingProgress>(
    `SELECT h.manga_id, h.chapter, h.page, h.total_pages, h.updated_at,
            COALESCE(h.title, m.title) AS title,
            COALESCE(h.source_url, m.source_url) AS source_url,
            COALESCE(h.cover_url, m.cover_url) AS cover_url,
            h.is_completed
     FROM reading_history h
     LEFT JOIN manga_library m ON m.manga_id = h.manga_id
     ORDER BY h.updated_at DESC, h.id DESC
     LIMIT 1`
  );

  return result ?? null;
}


export type FollowedManga = {
  manga_id: string;
  title: string;
  source_url: string;
  cover_url: string | null;
  latest_chapter_id: string | null;
  latest_chapter_label: string | null;
  new_chapters_json: string;
  updated_at: string;
};

db.execSync(`CREATE TABLE IF NOT EXISTS followed_manga (
  manga_id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  source_url TEXT NOT NULL,
  cover_url TEXT,
  latest_chapter_id TEXT,
  latest_chapter_label TEXT,
  new_chapters_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);`);

export async function getFollowedManga(): Promise<FollowedManga[]> {
  return db.getAllAsync<FollowedManga>("SELECT * FROM followed_manga ORDER BY updated_at DESC");
}
export async function isMangaFollowed(mangaId: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ manga_id: string }>("SELECT manga_id FROM followed_manga WHERE manga_id = ?", [mangaId]);
  return !!row;
}
export async function followManga(item: { manga_id: string; title: string; source_url: string; cover_url?: string | null; latest_chapter_id?: string | null; latest_chapter_label?: string | null }): Promise<void> {
  await db.runAsync(`INSERT INTO followed_manga (manga_id,title,source_url,cover_url,latest_chapter_id,latest_chapter_label,new_chapters_json)
    VALUES (?,?,?,?,?,?, '[]') ON CONFLICT(manga_id) DO UPDATE SET title=excluded.title,source_url=excluded.source_url,cover_url=excluded.cover_url`,
    [item.manga_id,item.title,item.source_url,item.cover_url ?? null,item.latest_chapter_id ?? null,item.latest_chapter_label ?? null]);
}
export async function unfollowManga(mangaId: string): Promise<void> {
  await db.runAsync("DELETE FROM followed_manga WHERE manga_id = ?", [mangaId]);
}
export async function updateFollowedMangaCheck(mangaId: string, latestId: string | null, latestLabel: string | null, newChapters: string[]): Promise<void> {
  await db.runAsync(`UPDATE followed_manga SET latest_chapter_id=?,latest_chapter_label=?,new_chapters_json=?,updated_at=CURRENT_TIMESTAMP WHERE manga_id=?`,
    [latestId, latestLabel, JSON.stringify(newChapters), mangaId]);
}
