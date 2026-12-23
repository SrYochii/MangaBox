import {
  getAppCache, getAppCacheByPrefix, getAdultCatalogPage, getAdultCatalogSearchPage,
  getAdultCatalogItemsForFilters, searchAdultCatalogItems, upsertAdultCatalogItems, saveAdultCatalogPage,
  saveAdultCatalogSearchPage, pruneAdultCatalogSearchPages, setAppCache, pruneAppCachePrefix,
} from "../database/db";
import type { AdultCatalogItem } from "./adultCatalog";

export type AdultChapter = { id: string; number: number; title: string; sourceUrl?: string };
export type AdultReaderPage = { id: number; uri: string; fallbackUris?: string[]; aspectRatio?: number };
export type AdultCatalogSource = "remote" | "cached";
export type AdultCatalogLoadResult = { items: AdultCatalogItem[]; source: AdultCatalogSource; error?: string; hasMore: boolean; isFresh?: boolean };
export type AdultDetailsResult = { item: AdultCatalogItem; chapters: AdultChapter[] };
export type AdultCatalogSort = "spanish" | "all";

type HitomiFile = { hash?: string; name?: string; haswebp?: number; hasavif?: number; width?: number; height?: number };
type HitomiTag = { tag?: string; female?: number | string; male?: number | string; url?: string };
type HitomiGallery = {
  id?: number | string; title?: string; japanese_title?: string; type?: string; language?: string;
  language_localname?: string; date?: string; galleryurl?: string; files?: HitomiFile[];
  artists?: Array<{ artist?: string; url?: string }>; groups?: Array<{ group?: string; url?: string }>;
  parodys?: Array<{ parody?: string; url?: string }>; tags?: HitomiTag[]; characters?: Array<{ character?: string }>;
};

const HITOMI = "https://hitomi.la";
const DATA_HOSTS = ["https://ltn.gold-usergeneratedcontent.net", "https://ltn.hitomi.la"];
const IMAGE_HOST = "gold-usergeneratedcontent.net";
// Los listados de Zona H se guardan de forma persistente en SQLite
// (adult_catalog_items + adult_catalog_pages/listings/search_pages).
// Se consideran recientes durante 6 horas; los datos guardados no se borran
// al vencer ese plazo y siguen disponibles si no hay conexión.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 18_000;
const REQUEST_GAP_MS = 250;
const GG_CACHE_TTL_MS = 30 * 60 * 1000;
const PAGE_SIZE = 26;
const MAX_CATALOG_CONCURRENCY = 4;
let nextRequestAt = 0;
type HitomiGG = { basePath: string; mapping: Record<number, number>; defaultMapping: number };
let ggPromise: Promise<HitomiGG> | null = null;
let ggLoadedAt = 0;
const galleryRequests = new Map<string, Promise<HitomiGallery>>();
let galleryCacheWriteCount = 0;

export const isAdultCatalogApiConfigured = (): boolean => true;
export const isAdultCatalogSourceConfigured = (): boolean => true;

function decodeHtml(value: string): string {
  return value.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}
function stripTags(value: string): string {
  return decodeHtml(value.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim();
}
function attr(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3] ?? "") : null;
}
function absolute(raw: string, base = HITOMI): string {
  try { return new URL(raw, base).href; } catch { return raw; }
}
function galleryIdFromUrl(url: string): string | null {
  return url.match(/\/galleries\/(\d+)(?:-[^/]+)?\.html/i)?.[1] ?? url.match(/\/galleries\/(\d+)\.html/i)?.[1] ?? null;
}
function formatType(type?: string): AdultCatalogItem["format"] {
  const value = (type ?? "").toLowerCase();
  if (value.includes("manga")) return "Manga";
  if (value.includes("manhwa")) return "Manhwa";
  if (value.includes("manhua")) return "Manhua";
  if (value.includes("artistcg") || value.includes("gamecg")) return "Series";
  return "One-shot";
}
function uniqueCatalogItems(items: AdultCatalogItem[]): AdultCatalogItem[] {
  return [...new Map(items.filter(item => item.id).map(item => [item.id, item])).values()];
}
function galleryUrl(id: string): string { return `${HITOMI}/galleries/${id}.html`; }
function cardItemsFromHtml(html: string, sort: AdultCatalogSort): AdultCatalogItem[] {
  const anchors = html.match(/<a\b[^>]*href=["'][^"']*\/galleries\/\d+(?:-[^"']*)?\.html[^"']*["'][^>]*>[\s\S]*?<\/a>/gi) ?? [];
  const out = new Map<string, AdultCatalogItem>();
  for (const anchor of anchors) {
    const open = anchor.match(/^<a\b[^>]*>/i)?.[0] ?? "";
    const href = attr(open, "href");
    if (!href) continue;
    const id = galleryIdFromUrl(href);
    if (!id || out.has(id)) continue;
    const title = stripTags(anchor).replace(/\s+/g, " ").trim() || attr(open, "title") || `Galería ${id}`;
    const imageTag = anchor.match(/<img\b[^>]*>/i)?.[0] ?? "";
    const nearIndex = html.indexOf(anchor);
    const neighborhood = html.slice(Math.max(0, nearIndex - 1000), Math.min(html.length, nearIndex + 1800));
    const nearbyImage = imageTag || neighborhood.match(/<img\b[^>]*>/i)?.[0] || "";
    const coverRaw = attr(nearbyImage, "data-src") ?? attr(nearbyImage, "data-lazy-src") ?? attr(nearbyImage, "data-original") ?? attr(nearbyImage, "src");
    const coverCandidate = coverRaw ? absolute(coverRaw) : undefined;
    const coverUrl = coverCandidate && /\.(?:avif|jpe?g|png|webp)(?:[?#]|$)/i.test(coverCandidate) && !/\.html(?:[?#]|$)/i.test(coverCandidate)
      ? toThumbnailUrl(coverCandidate)
      : undefined;
    const tags = [...neighborhood.matchAll(/<a\b[^>]*href=["'][^"']*(?:tag|artist|series|character)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .map(match => stripTags(match[1])).filter(Boolean).slice(0, 12);
    out.set(id, {
      id, title, format: "One-shot", status: "Finalizado", chapterCount: 1,
      description: `Galería de Hitomi.la${sort === "spanish" ? " · listado en español" : " · listado general"}.`,
      tags, source: "Remote", coverUrl, sourceUrl: galleryUrl(id),
    });
  }
  return [...out.values()];
}
async function waitForRequestSlot(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const slot = Math.max(now, nextRequestAt);
  nextRequestAt = slot + REQUEST_GAP_MS;
  const delay = slot - now;
  if (delay <= 0) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Solicitud cancelada."));
    const abort = () => { clearTimeout(timer); reject(new Error("Solicitud cancelada.")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, delay);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
async function requestText(url: string, referer = HITOMI, signal?: AbortSignal): Promise<string> {
  await waitForRequestSlot(signal);
  const controller = new AbortController();
  const abortRequest = () => controller.abort();
  signal?.addEventListener("abort", abortRequest, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Accept: "text/html,application/javascript,application/json,*/*;q=0.8", "Accept-Language": "es,en;q=0.8", Referer: referer },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Hitomi respondió HTTP ${response.status}.`);
    const text = await response.text();
    if (/captcha|verify you are human|access denied/i.test(text) && /challenge|captcha|blocked/i.test(text)) {
      throw new Error("Hitomi mostró una verificación o restricción de acceso.");
    }
    return text;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Tiempo de espera al conectar con Hitomi.la.");
    throw error;
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", abortRequest); }
}
function extractGalleryInfo(text: string): HitomiGallery {
  const start = text.indexOf("var galleryinfo");
  const braceStart = text.indexOf("{", start >= 0 ? start : 0);
  if (braceStart < 0) throw new Error("Hitomi no devolvió los metadatos de la galería.");
  let depth = 0, quoted = false, escaped = false, end = -1;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) throw new Error("El archivo de galería está incompleto.");
  return JSON.parse(text.slice(braceStart, end)) as HitomiGallery;
}
function galleryTags(data: HitomiGallery): string[] {
  const tags = (data.tags ?? []).map(t => {
    const prefix = t.female ? "♀ " : t.male ? "♂ " : "";
    return `${prefix}${t.tag ?? ""}`.trim();
  }).filter(Boolean);
  return [...(data.artists ?? []).map(a => a.artist).filter(Boolean) as string[], ...(data.groups ?? []).map(g => g.group).filter(Boolean) as string[], ...(data.parodys ?? []).map(p => p.parody).filter(Boolean) as string[], ...tags];
}
function galleryHitomiTags(data: HitomiGallery): string[] {
  return [...new Set((data.tags ?? []).map(t => `${t.female ? "♀ " : t.male ? "♂ " : ""}${t.tag ?? ""}`.trim()).filter(Boolean))];
}
function fromGalleryInfo(data: HitomiGallery, fallback?: AdultCatalogItem): AdultCatalogItem {
  const id = String(data.id ?? fallback?.id ?? galleryIdFromUrl(data.galleryurl ?? "") ?? "");
  const title = data.title || data.japanese_title || fallback?.title || `Galería ${id}`;
  const files = data.files ?? [];
  return {
    id, title, alternateTitle: data.japanese_title && data.japanese_title !== title ? data.japanese_title : undefined,
    format: formatType(data.type), status: "Finalizado", chapterCount: files.length ? 1 : 0,
    description: [data.type, data.language_localname || data.language, data.date, `${files.length} páginas`].filter(Boolean).join(" · ") || fallback?.description || "Galería de Hitomi.la.",
    tags: galleryTags(data), hitomiTags: galleryHitomiTags(data), year: data.date ? Number(data.date.slice(0, 4)) || undefined : undefined,
    language: data.language_localname || data.language || fallback?.language,
    category: data.type || fallback?.category,
    source: "Remote", coverUrl: fallback?.coverUrl, sourceUrl: galleryUrl(id),
  };
}
async function fetchGalleryInfoUnshared(id: string, signal?: AbortSignal): Promise<HitomiGallery> {
  const key = `adult_hitomi_gallery_${id}`;
  const cached = await getAppCache(key).catch(() => null);
  if (cached && Date.now() - cached.savedAt < 24 * 60 * 60 * 1000) {
    try { return JSON.parse(cached.value) as HitomiGallery; } catch { /* fetch fresh */ }
  }
  let lastError: unknown;
  for (const host of [...DATA_HOSTS, HITOMI]) {
    try {
      const text = await requestText(`${host}/galleries/${id}.js`, `${HITOMI}/galleries/${id}.html`, signal);
      const data = extractGalleryInfo(text);
      await setAppCache(key, JSON.stringify(data)).catch(() => undefined);
      galleryCacheWriteCount++;
      if (galleryCacheWriteCount % 25 === 0) {
        void pruneAppCachePrefix("adult_hitomi_gallery_", 250).catch(() => undefined);
      }
      return data;
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`No se pudieron recuperar los datos de la galería ${id}.`);
}
function fetchGalleryInfo(id: string, signal?: AbortSignal): Promise<HitomiGallery> {
  // A request tied to a search's AbortSignal must not be shared with a newer
  // search: aborting the old query would otherwise cancel the newer caller too.
  if (signal) return fetchGalleryInfoUnshared(id, signal);
  const existing = galleryRequests.get(id);
  if (existing) return existing;
  const request = fetchGalleryInfoUnshared(id, signal).finally(() => galleryRequests.delete(id));
  galleryRequests.set(id, request);
  return request;
}
function cacheKey(query: string, sort: AdultCatalogSort, page = 1): string { return `adult_catalog_hitomi_v3_${sort}_${page}_${query.trim().toLowerCase()}`; }

function parseCatalogCache(value: string): { items: AdultCatalogItem[]; hasMore: boolean } | null {
  try {
    const parsed = JSON.parse(value) as { items?: unknown; hasMore?: unknown };
    if (!Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    const items = parsed.items.filter((item): item is AdultCatalogItem =>
      !!item && typeof item === "object" && typeof (item as AdultCatalogItem).id === "string" &&
      /^\d+$/.test((item as AdultCatalogItem).id) && typeof (item as AdultCatalogItem).title === "string" &&
      !!(item as AdultCatalogItem).title.trim() &&
      typeof (item as AdultCatalogItem).format === "string" && typeof (item as AdultCatalogItem).status === "string" &&
      Number.isFinite((item as AdultCatalogItem).chapterCount) && typeof (item as AdultCatalogItem).description === "string" &&
      Array.isArray((item as AdultCatalogItem).tags) &&
      ((item as AdultCatalogItem).hitomiTags === undefined || Array.isArray((item as AdultCatalogItem).hitomiTags)) &&
      galleryIdFromUrl((item as AdultCatalogItem).sourceUrl ?? "") === (item as AdultCatalogItem).id,
    );
    if (items.length !== parsed.items.length || new Set(items.map(item => item.id)).size !== items.length) return null;
    return { items, hasMore: typeof parsed.hasMore === "boolean" ? parsed.hasMore : items.length >= PAGE_SIZE };
  } catch {
    return null;
  }
}

async function readCachedCatalog(query: string, sort: AdultCatalogSort, page: number): Promise<{
  result: AdultCatalogLoadResult | null;
  savedAt?: number;
}> {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const localPage = normalizedQuery
    ? await getAdultCatalogSearchPage(normalizedQuery, page)
    : await getAdultCatalogPage(sort, page);
  if (localPage) {
    return {
      result: {
        items: localPage.items as AdultCatalogItem[],
        source: "cached",
        hasMore: localPage.hasMore,
        isFresh: Date.now() - localPage.updatedAt < CACHE_TTL_MS,
      },
      savedAt: localPage.updatedAt,
    };
  }
  const key = cacheKey(query, sort, page);
  const exact = await getAppCache(key).catch(() => null);
  if (exact) {
    const parsed = parseCatalogCache(exact.value);
    if (parsed) {
      const isFresh = Date.now() - exact.savedAt < CACHE_TTL_MS;
      if (!normalizedQuery && (parsed.items.length >= PAGE_SIZE || !parsed.hasMore)) {
        void saveAdultCatalogPage(sort, page, parsed.items, parsed.hasMore, parsed.items.length).catch(() => undefined);
      } else if (normalizedQuery && (parsed.items.length >= PAGE_SIZE || !parsed.hasMore)) {
        void saveAdultCatalogSearchPage(normalizedQuery, page, parsed.items, parsed.hasMore, parsed.items.length).catch(() => undefined);
      }
      return {
        result: { ...parsed, source: "cached", isFresh },
        savedAt: exact.savedAt,
      };
    }
  }
  if (!normalizedQuery || page !== 1) return { result: null };

  const indexedMatches = await searchAdultCatalogItems(query, 500).catch(() => []);
  if (indexedMatches.length) {
    return {
      result: {
        items: indexedMatches as AdultCatalogItem[],
        source: "cached",
        hasMore: indexedMatches.length >= 500,
        isFresh: false,
      },
    };
  }

  // La búsqueda local se basa exclusivamente en páginas reales del listado
  // guardadas para español/general. Hitomi sigue completando la búsqueda remota.
  const prefix = `adult_catalog_hitomi_v3_${sort}_`;
  const rows = await getAppCacheByPrefix(prefix, 60).catch(() => []);
  const pagePattern = new RegExp(`^adult_catalog_hitomi_v3_${sort}_(\\d+)_$`);
  const pageRows = rows
    .map(row => ({ row, match: row.key.match(pagePattern) }))
    .filter((entry): entry is { row: typeof rows[number]; match: RegExpMatchArray } => !!entry.match)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
  if (!pageRows.length) return { result: null };

  const searchTerms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = new Map<string, AdultCatalogItem>();
  for (const { row } of pageRows) {
    const parsed = parseCatalogCache(row.value);
    if (!parsed) continue;
    for (const item of parsed.items) {
      const searchable = [item.title, item.alternateTitle ?? "", item.description, item.format, item.status,
        ...(item.tags ?? []), ...(item.hitomiTags ?? [])].join(" ").toLocaleLowerCase();
      if (searchTerms.every(term => searchable.includes(term))) matches.set(item.id, item);
    }
  }
  const items = [...matches.values()];
  if (items.length) void upsertAdultCatalogItems(items).catch(() => undefined);
  return {
    result: { items, source: "cached", hasMore: items.length > PAGE_SIZE, isFresh: false },
    savedAt: Math.min(...pageRows.map(({ row }) => row.savedAt)),
  };
}

function utf8Bytes(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const low = value.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + low - 0xdc00; i++; }
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(bytes);
}

function sha256Prefix(bytes: Uint8Array): Uint8Array {
  const k = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength); data.set(bytes); data[bytes.length] = 0x80;
  const view = new DataView(data.buffer); view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000)); view.setUint32(paddedLength - 4, bitLength >>> 0);
  const w = new Uint32Array(64); const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) { const x = w[i - 15], y = w[i - 2]; const s0 = rotr(7,x) ^ rotr(18,x) ^ (x >>> 3), s1 = rotr(17,y) ^ rotr(19,y) ^ (y >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0; }
    let [a,b,c,d,e,f,g,hh] = h;
    for (let i = 0; i < 64; i++) { const s1 = rotr(6,e) ^ rotr(11,e) ^ rotr(25,e), ch = (e & f) ^ (~e & g), t1 = (hh + s1 + ch + k[i] + w[i]) >>> 0; const s0 = rotr(2,a) ^ rotr(13,a) ^ rotr(22,a), maj = (a & b) ^ (a & c) ^ (b & c), t2 = (s0 + maj) >>> 0; hh=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0; }
    h[0]=(h[0]+a)>>>0;h[1]=(h[1]+b)>>>0;h[2]=(h[2]+c)>>>0;h[3]=(h[3]+d)>>>0;h[4]=(h[4]+e)>>>0;h[5]=(h[5]+f)>>>0;h[6]=(h[6]+g)>>>0;h[7]=(h[7]+hh)>>>0;
  }
  const prefix = new Uint8Array(4); new DataView(prefix.buffer).setUint32(0, h[0]); return prefix;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

async function fetchRange(url: string, start: number, end: number, signal?: AbortSignal): Promise<Uint8Array> {
  const controller = new AbortController(); const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}`, "Accept-Encoding": "identity", Referer: `${HITOMI}/` }, signal: controller.signal });
    if (response.status !== 206) { await response.body?.cancel(); throw new Error(`Hitomi no aceptó la lectura paginada del índice (HTTP ${response.status}).`); }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== end - start + 1) throw new Error("Hitomi devolvió una página incompleta del índice.");
    return bytes;
  } catch (error) { if (signal?.aborted) throw new Error("Solicitud cancelada."); if (controller.signal.aborted) throw new Error("Tiempo de espera al consultar el índice de Hitomi."); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}

async function lookupGallerySearchData(term: string, signal?: AbortSignal): Promise<{ url: string; offset: number; length: number } | null> {
  const version = (await requestText(`${DATA_HOSTS[0]}/galleriesindex/version`, HITOMI, signal)).trim();
  if (!/^\d+$/.test(version)) throw new Error("La versión del índice Hitomi no es válida.");
  const indexUrl = `${DATA_HOSTS[0]}/galleriesindex/galleries.${version}.index`;
  const digest = sha256Prefix(utf8Bytes(term.replace(/_/g, " ").toLowerCase())); let address = 0;
  for (let depth = 0; depth < 64; depth++) {
    const raw = await fetchRange(indexUrl, address, address + 463, signal); const view = new DataView(raw.buffer); let position = 0;
    const keyCount = view.getInt32(position); position += 4; if (keyCount < 0 || keyCount > 16) throw new Error("Nodo inválido en el índice de búsqueda Hitomi.");
    const keys: Uint8Array[] = []; for (let i = 0; i < keyCount; i++) { const size = view.getInt32(position); position += 4; if (size < 1 || size > 32) throw new Error("Clave inválida en el índice de búsqueda Hitomi."); keys.push(raw.slice(position, position + size)); position += size; }
    const dataCount = view.getInt32(position); position += 4; if (dataCount < 0 || dataCount > 16) throw new Error("Datos inválidos en el índice de búsqueda Hitomi.");
    const ranges: Array<[number, number]> = []; for (let i = 0; i < dataCount; i++) { const offset = Number(view.getBigUint64(position)); const length = view.getInt32(position + 8); position += 12; ranges.push([offset, length]); }
    const children: number[] = []; for (let i = 0; i < 17; i++, position += 8) children.push(Number(view.getBigUint64(position)));
    let index = 0; while (index < keys.length && compareBytes(digest, keys[index]) > 0) index++;
    if (index < keys.length && compareBytes(digest, keys[index]) === 0) {
      const range = ranges[index]; return range ? { url: `${DATA_HOSTS[0]}/galleriesindex/galleries.${version}.data`, offset: range[0], length: range[1] } : null;
    }
    if (!children[index]) return null;
    address = children[index];
  }
  return null;
}

async function fetchHashedSearchPage(term: string, page: number, signal?: AbortSignal): Promise<{ ids: string[]; hasMore: boolean }> {
  const dataRange = await lookupGallerySearchData(term, signal);
  if (!dataRange) return { ids: [], hasMore: false };
  if (dataRange.length < 4 || dataRange.length > 100_000_000) throw new Error("El resultado del índice Hitomi supera el tamaño seguro de lectura.");
  const countBytes = await fetchRange(dataRange.url, dataRange.offset, dataRange.offset + 3, signal);
  const count = new DataView(countBytes.buffer).getInt32(0);
  if (count < 0 || count > 10_000_000 || dataRange.length !== count * 4 + 4) throw new Error("La lista de resultados del índice Hitomi está dañada.");
  const start = (page - 1) * PAGE_SIZE;
  if (start >= count) return { ids: [], hasMore: false };
  const length = Math.min(PAGE_SIZE, count - start);
  const bytes = await fetchRange(dataRange.url, dataRange.offset + 4 + start * 4, dataRange.offset + 4 + (start + length) * 4 - 1, signal);
  const view = new DataView(bytes.buffer); const ids = Array.from({ length }, (_, i) => String(view.getInt32(i * 4) >>> 0));
  return { ids, hasMore: count > start + length };
}

async function fetchSearchTermIds(term: string, signal?: AbortSignal): Promise<string[]> {
  const normalized = term.replace(/_/g, " ").toLowerCase();
  if (normalized.includes(":")) {
    const [namespace, ...rest] = normalized.split(":"); const value = rest.join(":");
    if (!namespace || !value) return [];
    let path: string;
    if (namespace === "female" || namespace === "male") path = `n/tag/${encodeURIComponent(`${namespace}:${value}`)}-all.nozomi`;
    else if (namespace === "language") path = `n/index-${encodeURIComponent(value)}.nozomi`;
    else path = `n/${encodeURIComponent(namespace)}/${encodeURIComponent(value)}-all.nozomi`;
    const url = `${DATA_HOSTS[0]}/${path}`;
    const initial = new AbortController(); const abort = () => initial.abort();
    signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) initial.abort();
    const timer = setTimeout(() => initial.abort(), REQUEST_TIMEOUT_MS);
    let first: Response; let initialBytes: Uint8Array;
    try {
      first = await fetch(url, { headers: { Range: "bytes=0-3999", "Accept-Encoding": "identity", Referer: `${HITOMI}/` }, signal: initial.signal });
      initialBytes = new Uint8Array(await first.arrayBuffer());
    }
    catch (error) { if (signal?.aborted) throw new Error("Solicitud cancelada."); if (initial.signal.aborted) throw new Error("Tiempo de espera al buscar etiquetas en Hitomi."); throw error; }
    finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    if (first.status !== 206 && !first.ok) throw new Error(`Hitomi respondió HTTP ${first.status} al buscar etiquetas.`);
    const range = first.headers.get("content-range");
    const total = Number(range?.split("/")[1]);
    let result = initialBytes;
    if (first.status === 200) {
      if (result.length > 15_000_000) throw new Error("La búsqueda por etiqueta es demasiado amplia para cargarla de forma segura.");
    } else if (Number.isFinite(total) && total > result.length) {
      if (total > 15_000_000) throw new Error("La búsqueda por etiqueta es demasiado amplia para cargarla de forma segura.");
      result = await fetchRange(url, 0, total - 1, signal);
    }
    if (result.length % 4) throw new Error("Hitomi devolvió un índice de etiquetas incompleto.");
    const view = new DataView(result.buffer); return Array.from({ length: result.length / 4 }, (_, i) => String(view.getInt32(i * 4) >>> 0));
  }
  const dataRange = await lookupGallerySearchData(normalized, signal);
  if (!dataRange) return [];
  if (dataRange.length < 4 || dataRange.length > 100_000_000) throw new Error("El resultado del índice Hitomi supera el tamaño seguro de lectura.");
  const data = await fetchRange(dataRange.url, dataRange.offset, dataRange.offset + dataRange.length - 1, signal);
  const view = new DataView(data.buffer); const count = view.getInt32(0); if (count < 0 || count > 10_000_000 || data.length !== 4 + count * 4) throw new Error("La lista de resultados del índice Hitomi está dañada.");
  return Array.from({ length: count }, (_, i) => String(view.getInt32(4 + i * 4) >>> 0));
}

async function searchGalleryIds(query: string, signal?: AbortSignal): Promise<string[]> {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const positive = terms.filter(term => !/^-(.+)$/.test(term));
  const negative = terms.filter(term => /^-(.+)$/.test(term)).map(term => term.slice(1));
  if (!positive.length) throw new Error("La búsqueda necesita al menos un término positivo.");
  if (positive.some(term => term.includes(":")) && (positive.length > 1 || negative.length > 0)) {
    throw new Error("Busca la etiqueta por separado para que Hitomi aplique su índice de etiquetas correctamente.");
  }
  const lists = await Promise.all(positive.map(term => fetchSearchTermIds(term, signal)));
  lists.sort((a, b) => a.length - b.length);
  let ids = lists[0].filter(id => lists.every(list => list.includes(id)));
  for (const term of negative) { const excluded = new Set(await fetchSearchTermIds(term, signal)); ids = ids.filter(id => !excluded.has(id)); }
  return ids;
}

async function fetchNamespacedSearchPage(term: string, page: number, signal?: AbortSignal): Promise<{ ids: string[]; hasMore: boolean }> {
  const [namespace, ...rest] = term.replace(/_/g, " ").toLowerCase().split(":"); const value = rest.join(":");
  if (!namespace || !value) return { ids: [], hasMore: false };
  let path: string;
  if (namespace === "female" || namespace === "male") path = `n/tag/${encodeURIComponent(`${namespace}:${value}`)}-all.nozomi`;
  else if (namespace === "language") path = `n/index-${encodeURIComponent(value)}.nozomi`;
  else path = `n/${encodeURIComponent(namespace)}/${encodeURIComponent(value)}-all.nozomi`;
  const start = (page - 1) * PAGE_SIZE * 4; const end = start + PAGE_SIZE * 4 - 1;
  const controller = new AbortController(); const abort = () => controller.abort(); signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${DATA_HOSTS[0]}/${path}`, { headers: { Range: `bytes=${start}-${end}`, "Accept-Encoding": "identity", Referer: `${HITOMI}/` }, signal: controller.signal });
    if (response.status !== 206) { await response.body?.cancel(); throw new Error(`Hitomi no aceptó la paginación de búsqueda (HTTP ${response.status}).`); }
    const contentRange = response.headers.get("content-range") ?? ""; const total = Number(contentRange.split("/")[1]);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!Number.isFinite(total) || bytes.length % 4 || bytes.length !== Math.min(end + 1, total) - start) throw new Error("Hitomi devolvió una página incompleta de resultados.");
    const view = new DataView(bytes.buffer); const ids = Array.from({ length: bytes.length / 4 }, (_, i) => String(view.getInt32(i * 4) >>> 0));
    return { ids, hasMore: total > start + bytes.length };
  } catch (error) { if (signal?.aborted) throw new Error("Solicitud cancelada."); if (controller.signal.aborted) throw new Error("Tiempo de espera al paginar la búsqueda de Hitomi."); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}

async function fetchNozomiIds(sort: AdultCatalogSort, page = 1, signal?: AbortSignal): Promise<{ ids: string[]; hasMore: boolean }> {
  const indexName = sort === "spanish" ? "index-spanish" : "index-all";
  const start = (page - 1) * PAGE_SIZE * 4;
  const end = start + PAGE_SIZE * 4 - 1;
  let lastError: unknown;
  for (const host of DATA_HOSTS) {
    const controller = new AbortController();
    const abortRequest = () => controller.abort();
    signal?.addEventListener("abort", abortRequest, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${host}/${indexName}.nozomi`, {
        headers: { Range: `bytes=${start}-${end}`, Accept: "application/octet-stream", "Accept-Encoding": "identity", Referer: `${HITOMI}/` },
        signal: controller.signal,
      });
      if (response.status !== 206) {
        // Never download the complete Nozomi index if the host ignores Range.
        await response.body?.cancel();
        throw new Error(`El índice de Hitomi no aceptó la paginación (HTTP ${response.status}).`);
      }
      const contentRange = response.headers.get("content-range") ?? "";
      const totalBytes = Number(contentRange.split("/")[1]);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length % 4 !== 0) throw new Error("Hitomi devolvió un índice vacío o incompleto.");
      const ids: string[] = [];
      for (let i = 0; i + 3 < bytes.length; i += 4) {
        const id = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
        if (id) ids.push(String(id));
      }
      if (ids.length) return { ids, hasMore: Number.isFinite(totalBytes) ? start + bytes.length < totalBytes : ids.length === PAGE_SIZE };
      throw new Error("El índice de Hitomi no contiene IDs de galerías en este rango.");
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = controller.signal.aborted ? new Error("Tiempo de espera al descargar el índice Hitomi.") : error;
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abortRequest); }
  }
  throw lastError instanceof Error ? lastError : new Error("No se pudo leer el índice Hitomi.");
}
async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (signal?.aborted || next >= items.length) return;
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  if (signal?.aborted) throw new Error("Solicitud cancelada.");
  return results;
}
type AdultCatalogFetchResult = { items: AdultCatalogItem[]; hasMore: boolean; complete: boolean; expectedItemCount: number };

async function catalogFromNozomi(query: string, sort: AdultCatalogSort, page: number, signal?: AbortSignal): Promise<AdultCatalogFetchResult> {
  const indexPage = await fetchNozomiIds(sort, page, signal);
  const { ids } = indexPage;
  if (signal?.aborted) throw new Error("Solicitud cancelada.");
  let gg: HitomiGG | null = null;
  try { gg = await fetchGG(); } catch { /* el catálogo conserva títulos aunque falle la resolución de portadas */ }
  const galleries = await mapLimit(ids, MAX_CATALOG_CONCURRENCY, async id => {
    try {
      const data = await fetchGalleryInfo(id, signal);
      const item = fromGalleryInfo(data);
      const firstFile = data.files?.[0];
      if (firstFile && gg) item.coverUrl = toThumbnailUrl(imageUrl(firstFile, gg), gg);
      return item;
    } catch { return null; }
  }, signal);
  const items = uniqueCatalogItems(galleries.filter((item): item is AdultCatalogItem => !!item));
  if (!items.length && ids.length && !query.trim()) throw new Error("Hitomi descargó IDs, pero no pudo recuperar las fichas.");
  return { items, hasMore: indexPage.hasMore, complete: items.length === ids.length, expectedItemCount: ids.length };
}

async function fetchCatalog(query: string, sort: AdultCatalogSort, page: number, signal?: AbortSignal): Promise<AdultCatalogFetchResult> {
  if (query.trim()) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const namespacedOnly = terms.length === 1 && terms[0].includes(":") && !terms[0].startsWith("-");
    const singleTermOnly = terms.length === 1 && !terms[0].startsWith("-") && !terms[0].includes(":");
    const searchPage = namespacedOnly
      ? await fetchNamespacedSearchPage(terms[0], page, signal)
      : singleTermOnly ? await fetchHashedSearchPage(terms[0], page, signal) : null;
    const ids = searchPage ? searchPage.ids : await searchGalleryIds(query, signal);
    const start = (page - 1) * PAGE_SIZE;
    const pageIds = searchPage ? ids.slice(0, PAGE_SIZE) : ids.slice(start, start + PAGE_SIZE);
    const results = await mapLimit(pageIds, MAX_CATALOG_CONCURRENCY, async id => {
      try {
        const data = await fetchGalleryInfo(id, signal);
        const item = fromGalleryInfo(data);
        const firstFile = data.files?.[0];
        if (firstFile) { const gg = await fetchGG().catch(() => null); if (gg) item.coverUrl = toThumbnailUrl(imageUrl(firstFile, gg), gg); }
        return item;
      } catch (error) { if (signal?.aborted) throw error; return null; }
    }, signal);
    const items = uniqueCatalogItems(results.filter((item): item is AdultCatalogItem => !!item));
    if (pageIds.length && !items.length) throw new Error("Hitomi encontró resultados, pero no se pudieron recuperar sus fichas.");
    return {
      items,
      hasMore: searchPage ? searchPage.hasMore : ids.length > start + PAGE_SIZE,
      complete: items.length === pageIds.length,
      expectedItemCount: pageIds.length,
    };
  }
  const listingUrl = `${HITOMI}/index-${sort === "spanish" ? "spanish" : "all"}-${page}.html`;
  if (page === 1) {
    try {
      const html = await requestText(listingUrl, HITOMI, signal);
      let parsed = cardItemsFromHtml(html, sort);
      if (parsed.length) {
        let gg: HitomiGG | null = null;
        if (parsed.some(item => item.coverUrl)) {
          try {
            const resolvedGG = await fetchGG();
            gg = resolvedGG;
            parsed = parsed.map(item => item.coverUrl ? { ...item, coverUrl: toThumbnailUrl(item.coverUrl, resolvedGG) } : item);
          } catch { /* Mantener la miniatura publicada si gg.js no responde. */ }
        }
        // Hitomi publica 25 tarjetas en su HTML. El índice Nozomi aporta la
        // obra 26 y fija la misma secuencia que usará la paginación siguiente.
        const indexPage = await fetchNozomiIds(sort, 1, signal);
        const byId = new Map(parsed.map(item => [item.id, item]));
        const missingIds = indexPage.ids.filter(id => !byId.has(id));
        const additions = await mapLimit(missingIds, MAX_CATALOG_CONCURRENCY, async id => {
          try {
            const data = await fetchGalleryInfo(id, signal);
            const item = fromGalleryInfo(data);
            const firstFile = data.files?.[0];
            if (firstFile && gg) item.coverUrl = toThumbnailUrl(imageUrl(firstFile, gg), gg);
            return item;
          } catch (error) { if (signal?.aborted) throw error; return null; }
        }, signal);
        additions.forEach(item => { if (item) byId.set(item.id, item); });
        const items = uniqueCatalogItems(indexPage.ids.map(id => byId.get(id)).filter((item): item is AdultCatalogItem => !!item));
        return {
          items, hasMore: indexPage.hasMore, complete: items.length === indexPage.ids.length,
          expectedItemCount: indexPage.ids.length,
        };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return catalogFromNozomi(query, sort, page, signal);
}

function extractGGMapping(script: string): HitomiGG {
  const basePath = script.match(/\bb\s*:\s*["']([^"']+)["']/)?.[1]?.replace(/^\/+|\/+$/g, "") ?? "";
  const functionMatch = script.match(/(?:\bm\s*:\s*function\s*\(\s*g\s*\)|function\s+m\s*\(\s*g\s*\))\s*\{/);
  if (!basePath || !functionMatch || functionMatch.index === undefined) throw new Error("El gg.js de Hitomi no contiene la ruta de imágenes esperada.");
  const bodyStart = functionMatch.index + functionMatch[0].length;
  let depth = 1, bodyEnd = bodyStart;
  for (; bodyEnd < script.length && depth > 0; bodyEnd++) {
    if (script[bodyEnd] === "{") depth++;
    else if (script[bodyEnd] === "}") depth--;
  }
  const body = script.slice(bodyStart, bodyEnd - 1);
  const cases = [...body.matchAll(/case\s+(\d+)\s*:/g)];
  const mapping: Record<number, number> = {};
  let pendingCases: number[] = [];
  cases.forEach((match, index) => {
    pendingCases.push(Number(match[1]));
    const start = (match.index ?? 0) + match[0].length;
    const nextCase = cases[index + 1]?.index ?? Number.POSITIVE_INFINITY;
    const defaultCase = body.search(/\bdefault\s*:/);
    const end = Math.min(nextCase, defaultCase < 0 ? Number.POSITIVE_INFINITY : defaultCase);
    const value = body.slice(start, end).match(/\b(?:return|o\s*=)\s*(\d+)\s*;?/);
    if (value) {
      pendingCases.forEach(code => { mapping[code] = Number(value[1]); });
      pendingCases = [];
    }
  });
  if (!Object.keys(mapping).length) throw new Error("No se pudo interpretar la asignación de servidores de imágenes de gg.js.");
  // gg.js define también un servidor por defecto para grupos hash sin case explícito.
  const defaultMatch = script.match(/\bvar\s+o\s*=\s*(\d+)\s*;/) ??
    body.match(/\bdefault\s*:\s*(?:o\s*=\s*(\d+)|return\s+(\d+))/);
  const defaultMapping = Number(defaultMatch?.[1] ?? defaultMatch?.[2] ?? 0);
  return { basePath, mapping, defaultMapping: Number.isFinite(defaultMapping) ? defaultMapping : 0 };
}

async function fetchGG(): Promise<HitomiGG> {
  if (ggPromise && Date.now() - ggLoadedAt >= GG_CACHE_TTL_MS) ggPromise = null;
  if (!ggPromise) {
    ggPromise = (async () => {
      let lastError: unknown;
      for (const host of DATA_HOSTS) {
        try { return extractGGMapping(await requestText(`${host}/gg.js`, HITOMI)); }
        catch (error) { lastError = error; }
      }
      throw lastError instanceof Error ? lastError : new Error("No se pudo descargar gg.js de Hitomi.");
    })();
    ggLoadedAt = Date.now();
    const request = ggPromise;
    void request.catch(() => { if (ggPromise === request) ggPromise = null; });
  }
  return ggPromise;
}
function imageUrl(file: HitomiFile, gg: HitomiGG, format?: string, serverOverride?: number): string {
  const hash = (file.hash ?? "").toLowerCase();
  if (!/^[0-9a-f]{6,}$/.test(hash)) return "";
  const originalExt = (file.name?.split(".").pop() || "jpg").toLowerCase();
  const ext = (format || (file.haswebp ? "webp" : file.hasavif ? "avif" : originalExt)).toLowerCase();
  const inum = parseInt(hash.slice(-1) + hash.slice(-3, -1), 16);
  const mapped = serverOverride ?? gg.mapping[inum] ?? gg.defaultMapping;
  const optimized = ext === "avif" || ext === "webp";
  const prefix = `${optimized ? (ext === "avif" ? "a" : "w") : ""}${mapped + 1}`;
  const directory = optimized ? "" : "images/";
  return `https://${prefix}.${IMAGE_HOST}/${directory}${gg.basePath}/${inum}/${hash}.${ext}`;
}
function imageCandidates(file: HitomiFile, gg: HitomiGG): string[] {
  const formats: string[] = [];
  if (file.haswebp) formats.push("webp");
  if (file.hasavif) formats.push("avif");
  // El archivo original sirve como respaldo cuando la variante optimizada
  // está ausente o el flag de formato no coincide con lo servido por Hitomi.
  formats.push((file.name?.split(".").pop() || "jpg").toLowerCase());
  const hash = (file.hash ?? "").toLowerCase();
  const group = /^[0-9a-f]{6,}$/.test(hash) ? parseInt(hash.slice(-1) + hash.slice(-3, -1), 16) : -1;
  const primaryServer = gg.mapping[group] ?? gg.defaultMapping;
  const serverOrder = [primaryServer, ...[0, 1, 2].filter(server => server !== primaryServer)];
  const urls: string[] = [];
  for (const format of [...new Set(formats)]) {
    for (const server of serverOrder) {
      const uri = imageUrl(file, gg, format, server);
      if (uri && !urls.includes(uri)) urls.push(uri);
    }
  }
  return urls;
}
function toThumbnailUrl(url: string, gg?: HitomiGG): string {
  try {
    const parsed = new URL(url);
    const hashMatch = parsed.pathname.match(/([0-9a-f]{6,})\.(?:avif|jpe?g|png|webp)$/i);
    if (!hashMatch || !gg) return url;
    const hash = hashMatch[1].toLowerCase();
    const inum = parseInt(hash.slice(-1) + hash.slice(-3, -1), 16);
    const mapped = gg.mapping[inum] ?? 1;
    const thumbnailSubdomain = String.fromCharCode(97 + mapped);
    return `https://${thumbnailSubdomain}tn.${IMAGE_HOST}/webpbigtn/${hash.slice(-1)}/${hash.slice(-3, -1)}/${hash}.webp`;
  } catch { return url; }
}
function isHitomiThumbnail(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return /^[a-z]tn\.gold-usergeneratedcontent\.net$/i.test(parsed.hostname) &&
      /^\/webpbigtn\/[0-9a-f]\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/i.test(parsed.pathname);
  } catch { return false; }
}

export const adultCatalogProvider = {
  async getCachedItemsForFilters(sort: AdultCatalogSort, category: string, tag: string): Promise<AdultCatalogItem[] | null> {
    try {
      return await getAdultCatalogItemsForFilters(sort, category, tag, 2000) as AdultCatalogItem[];
    } catch {
      return null;
    }
  },
  async getCachedCatalog(query = "", sort: AdultCatalogSort = "spanish", page = 1): Promise<AdultCatalogLoadResult | null> {
    try {
      return (await readCachedCatalog(query, sort, page)).result;
    } catch {
      // Si SQLite no está disponible, la pantalla continúa con Hitomi.
      return null;
    }
  },
  async getCatalog(query = "", forceRefresh = false, sort: AdultCatalogSort = "spanish", page = 1, signal?: AbortSignal): Promise<AdultCatalogLoadResult> {
    const key = cacheKey(query, sort, page);
    const cachedEntry = await readCachedCatalog(query, sort, page).catch(() => ({ result: null }));
    const cached = cachedEntry.result;
    if (!forceRefresh && cached?.isFresh) return cached;
    try {
      if (signal?.aborted) throw new Error("Solicitud cancelada.");
      const result = await fetchCatalog(query, sort, page, signal);
      if (signal?.aborted) throw new Error("Solicitud cancelada.");
      if (result.items.length) {
        const validCovers = result.items.every(item => !item.coverUrl || isHitomiThumbnail(item.coverUrl));
        const persistableItems = result.items.map(item =>
          item.coverUrl && !isHitomiThumbnail(item.coverUrl) ? { ...item, coverUrl: undefined } : item,
        );
        if (result.complete && result.items.length === result.expectedItemCount) {
          const persistPage = query.trim()
            ? saveAdultCatalogSearchPage(query, page, persistableItems, result.hasMore, result.expectedItemCount)
            : saveAdultCatalogPage(sort, page, persistableItems, result.hasMore, result.expectedItemCount);
          void persistPage.then(async saved => {
            if (saved) {
              if (query.trim()) void pruneAdultCatalogSearchPages().catch(() => undefined);
              if (validCovers) {
                await setAppCache(key, JSON.stringify({ items: result.items, hasMore: result.hasMore })).catch(() => undefined);
                void pruneAppCachePrefix("adult_catalog_hitomi_", 60).catch(() => undefined);
              }
            }
          }).catch(() => undefined);
        } else {
          // Las fichas válidas mejoran la búsqueda local aunque una página remota
          // haya fallado parcialmente; la página incompleta nunca se marca completa.
          void upsertAdultCatalogItems(persistableItems).catch(() => undefined);
        }
      }
      return { items: result.items, hasMore: result.hasMore, source: "remote" };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (cached) return { ...cached, error: error instanceof Error ? error.message : "Conexión fallida" };
      return { items: [], source: "remote", error: error instanceof Error ? error.message : "No se pudo conectar con Hitomi.la.", hasMore: false };
    }
  },
  async getDetails(item: AdultCatalogItem): Promise<AdultDetailsResult> {
    const id = item.id || galleryIdFromUrl(item.sourceUrl ?? "");
    if (!id) throw new Error("La galería no tiene un identificador válido.");
    const data = await fetchGalleryInfo(id);
    const updated = fromGalleryInfo(data, item);
    void upsertAdultCatalogItems([updated]).catch(() => undefined);
    const pagesCount = data.files?.length ?? 0;
    const chapter: AdultChapter = { id, number: 1, title: `Galería completa · ${pagesCount} páginas`, sourceUrl: galleryUrl(id) };
    return { item: updated, chapters: pagesCount ? [chapter] : [] };
  },
  async getChapters(item: AdultCatalogItem): Promise<AdultChapter[]> { return (await this.getDetails(item)).chapters; },
  async getPages(chapter: AdultChapter): Promise<AdultReaderPage[]> {
    const id = chapter.id || galleryIdFromUrl(chapter.sourceUrl ?? "");
    if (!id) throw new Error("No se identificó la galería.");
    const gallery = await fetchGalleryInfo(id);
    const files = gallery.files ?? [];
    if (!files.length) throw new Error("Hitomi no devolvió páginas para esta galería.");
    const gg = await fetchGG();
    const pages = files.map((file, index) => {
      const candidates = imageCandidates(file, gg);
      return { id: index + 1, uri: candidates[0] ?? imageUrl(file, gg), fallbackUris: candidates.slice(1), aspectRatio: Number(file.width) > 0 && Number(file.height) > 0 ? Number(file.height) / Number(file.width) : undefined };
    }).filter(page => !!page.uri);
    if (!pages.length) throw new Error("No se pudieron resolver las imágenes de la galería.");
    return pages;
  },
};

export const __hitomiTestUtils = { cardItemsFromHtml, extractGalleryInfo, extractGGMapping, fromGalleryInfo, imageUrl, imageCandidates, toThumbnailUrl, fetchNozomiIds, sha256Prefix, searchGalleryIds, fetchNamespacedSearchPage, fetchHashedSearchPage };
