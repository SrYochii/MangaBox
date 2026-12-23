import { getAdultCatalogItemsByIds, upsertAdultCatalogItems, getTmoCatalogPage, saveTmoCatalogPage, getTmoCatalogGenres, saveTmoCatalogGenres } from "../database/db";
import { normalizeAdultCatalogTag, type AdultCatalogItem } from "./adultCatalog";
import type { AdultChapter, AdultDetailsResult, AdultReaderPage } from "./adultCatalogProvider";

export const TMOHENTAI_ORIGIN = "https://tmohentai.app";
export const TMOHENTAI_REFERER = `${TMOHENTAI_ORIGIN}/`;
const TMO_REQUEST_TIMEOUT_MS = 12_000;
const TMO_REQUEST_GAP_MS = 1_000;
const TMO_TAG_CACHE_MAX_ITEMS = 400;
const TMO_TAG_DETAIL_CONCURRENCY = 1;
let nextRequestAt = 0;

const REQUEST_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-ES,es;q=0.9,en;q=0.7",
  Referer: TMOHENTAI_REFERER,
};

function decodeHtml(value: string): string {
  return value.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&nbsp;|&#160;/gi, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function readAttribute(tag: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function textContent(value: string): string {
  return decodeHtml(value.replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")).trim();
}

function elementsWithClass(html: string, className: string): string[] {
  const openingTags = /<([a-z][\w:-]*)\b[^>]*>/gi;
  const elements: string[] = [];
  let opening: RegExpExecArray | null;
  while ((opening = openingTags.exec(html))) {
    if (!readAttribute(opening[0], "class").split(/\s+/).includes(className)) continue;
    const tagName = opening[1];
    const tokens = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
    tokens.lastIndex = opening.index;
    let depth = 0;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(html))) {
      if (new RegExp(`^<\\/${tagName}\\b`, "i").test(token[0])) depth--;
      else if (!/\/\s*>$/.test(token[0])) depth++;
      if (depth === 0) {
        elements.push(html.slice(opening.index, tokens.lastIndex));
        break;
      }
    }
  }
  return elements;
}

function elementsByTag(html: string, tagName: string): string[] {
  const expression = new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}\\s*>`, "gi");
  return html.match(expression) ?? [];
}

function tagsByName(html: string, tagName: string): string[] {
  return html.match(new RegExp(`<${tagName}\\b[^>]*>`, "gi")) ?? [];
}

function absoluteUrl(raw: string, base: string): string | null {
  if (!raw || /^(?:data:|blob:|javascript:)/i.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "https:" || !(url.hostname === "tmohentai.app" || url.hostname.endsWith(".tmohentai.app"))) return null;
    return url.toString();
  } catch { return null; }
}

function absoluteImageUrl(raw: string, base: string): string | null {
  if (!raw || /^(?:data:|blob:|javascript:)/i.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    return url.protocol === "https:" ? url.toString() : null;
  } catch { return null; }
}

async function waitForRequestSlot(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const slot = Math.max(now, nextRequestAt);
  nextRequestAt = slot + TMO_REQUEST_GAP_MS;
  const delay = slot - now;
  if (delay <= 0) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Solicitud cancelada."));
    const abort = () => { clearTimeout(timer); reject(new Error("Solicitud cancelada.")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, delay);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function fetchHtml(rawUrl: string, signal?: AbortSignal, useCatalogRateLimit = false): Promise<{ html: string; url: string }> {
  const url = absoluteUrl(rawUrl, TMOHENTAI_ORIGIN);
  if (!url) throw new Error("TMOHentai devolvió una URL que no pertenece a su sitio.");
  if (useCatalogRateLimit) await waitForRequestSlot(signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), TMO_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: REQUEST_HEADERS, signal: controller.signal });
    if (!response.ok) throw new Error(`TMOHentai respondió HTTP ${response.status}.`);
    const html = await response.text();
    if (/captcha|access denied|just a moment|verify you are human/i.test(html)) {
      throw new Error("TMOHentai respondió con una verificación de acceso; no se analizaron resultados.");
    }
    const finalUrl = absoluteUrl(response.url || url, url);
    if (!finalUrl) throw new Error("TMOHentai redirigió fuera de su dominio.");
    return { html, url: finalUrl };
  } catch (error) {
    if (signal?.aborted) throw new Error("Solicitud cancelada.");
    if (controller.signal.aborted) throw new Error("Tiempo de espera al conectar con TMOHentai.");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function catalogUrl(query: string, sort: "popular" | "latest", page: number): string {
  const url = new URL("/biblioteca", TMOHENTAI_ORIGIN);
  url.searchParams.set("page", String(page));
  if (query.trim()) url.searchParams.set("title", query.trim());
  else {
    url.searchParams.set("order_item", sort === "popular" ? "likes_count" : "creation");
    url.searchParams.set("order_dir", "desc");
  }
  return url.toString();
}

function mangaFromCard(card: string, pageUrl: string): AdultCatalogItem | null {
  const openTag = card.match(/^<a\b[^>]*>/i)?.[0] ?? "";
  const sourceUrl = absoluteUrl(readAttribute(openTag, "href"), pageUrl);
  const title = elementsWithClass(card, "manga-card__title").map(textContent).find(Boolean);
  if (!sourceUrl || !title) return null;
  const coverTag = tagsByName(card, "img").find(tag => readAttribute(tag, "class").split(/\s+/).includes("manga-card__cover"))
    ?? tagsByName(card, "img")[0] ?? "";
  const coverUrl = absoluteImageUrl(readAttribute(coverTag, "data-src") || readAttribute(coverTag, "data-original") || readAttribute(coverTag, "src"), pageUrl) ?? undefined;
  const path = new URL(sourceUrl).pathname.replace(/\/$/, "");
  const slug = path.split("/").pop();
  if (!slug || !/^\/(?:biblioteca|library)\//i.test(path)) return null;
  return {
    id: `tmohentai:${slug}`,
    provider: "tmohentai",
    title,
    format: "Manga",
    status: "Desconocido",
    chapterCount: 0,
    description: "",
    tags: [],
    category: "TMOHentai",
    source: "Remote",
    coverUrl,
    sourceUrl,
  };
}

function hasNextPage(html: string, currentPage: number): boolean {
  const anchors = elementsByTag(html, "a");
  return anchors.some(anchor => {
    const openTag = anchor.match(/^<a\b[^>]*>/i)?.[0] ?? "";
    const href = readAttribute(openTag, "href");
    if (!href || !/page=/i.test(href)) return false;
    const text = textContent(anchor).toLocaleLowerCase();
    const url = new URL(href, TMOHENTAI_ORIGIN);
    const page = Number(url.searchParams.get("page"));
    return (Number.isFinite(page) && page > currentPage) || /next|siguiente|›|»/i.test(text);
  });
}

export type TmoCatalogSort = "popular" | "latest";
export type TmoCatalogPage = { items: AdultCatalogItem[]; page: number; hasMore: boolean };

export async function getTmoHentaiCatalogPage(query = "", sort: TmoCatalogSort = "latest", page = 1, signal?: AbortSignal): Promise<TmoCatalogPage> {
  const { html, url } = await fetchHtml(catalogUrl(query, sort, page), signal, true);
  const cards = elementsWithClass(html, "manga-card").filter(card => /^<a\b/i.test(card));
  const items = [...new Map(cards.map(card => mangaFromCard(card, url)).filter((item): item is AdultCatalogItem => !!item).map(item => [item.id, item])).values()];
  if (!items.length && !/no results|sin resultados|no se encontraron|sin coincidencias|empty-state/i.test(html)) {
    throw new Error("TMOHentai respondió, pero las tarjetas no coinciden con el selector a.manga-card.");
  }
  const hasMore = hasNextPage(html, page);
  if (items.length) {
    await upsertAdultCatalogItems(items).catch(() => false);
    await saveTmoCatalogPage(query, sort, page, items, hasMore).catch(() => undefined);
  }
  return { items, page, hasMore };
}

/** Devuelve una página guardada en SQLite para pintar el catálogo inmediatamente al abrir la app. */
export async function getTmoHentaiStoredCatalogPage(query = "", sort: TmoCatalogSort = "latest", page = 1) {
  return getTmoCatalogPage(query, sort, page);
}

/** Índice persistente de géneros reales extraídos de las fichas de TMOHentai. */
export async function getTmoHentaiStoredGenres(): Promise<string[]> {
  return getTmoCatalogGenres();
}

function statusFromDetails(html: string): AdultCatalogItem["status"] {
  const status = elementsWithClass(html, "md-cover-card__status").map(textContent).find(Boolean)?.toLocaleLowerCase() ?? "";
  if (/completed|complete|finalizad[oa]|terminad[oa]/i.test(status)) return "Finalizado";
  if (/ongoing|en publicaci[oó]n|en curso|en emisi[oó]n|actualiz/i.test(status)) return "En publicación";
  return "Desconocido";
}

function chaptersFromDetails(html: string, pageUrl: string): AdultChapter[] {
  const chapters: AdultChapter[] = [];
  for (const anchor of elementsByTag(html, "a")) {
    const openTag = anchor.match(/^<a\b[^>]*>/i)?.[0] ?? "";
    const href = readAttribute(openTag, "href");
    const classes = readAttribute(openTag, "class").split(/\s+/);
    if (!href || !classes.includes("md-preview-read-btn") || !/\/view_uploads\//i.test(href)) continue;
    const sourceUrl = absoluteUrl(href, pageUrl);
    if (!sourceUrl) continue;
    const path = new URL(sourceUrl).pathname;
    const id = path.split("/").filter(Boolean).pop();
    if (!id) continue;
    const title = readAttribute(openTag, "title") || textContent(anchor) || `Capítulo ${chapters.length + 1}`;
    const numberMatch = title.match(/(?:cap[ií]tulo|chapter|lectura|ch\.?)[^\d]*(\d+(?:[.,]\d+)?)/i);
    chapters.push({ id: `tmohentai:${id}`, number: numberMatch ? Number(numberMatch[1].replace(",", ".")) : chapters.length + 1, title, sourceUrl: sourceUrl.split("#")[0] });
  }
  return [...new Map(chapters.map(chapter => [chapter.id, chapter])).values()];
}

export async function getTmoHentaiDetails(item: AdultCatalogItem, signal?: AbortSignal, useCatalogRateLimit = false): Promise<AdultDetailsResult> {
  if (item.provider !== "tmohentai" || !item.sourceUrl) throw new Error("La ficha de TMOHentai no tiene una URL válida.");
  const { html, url } = await fetchHtml(item.sourceUrl, signal, useCatalogRateLimit);
  const title = elementsById(html, "md-title").map(textContent).find(Boolean);
  if (!title) throw new Error("TMOHentai respondió, pero no se encontró h1#md-title.");
  const coverTag = tagsByName(html, "img").find(tag => readAttribute(tag, "id") === "md-cover") ?? "";
  const coverUrl = absoluteImageUrl(readAttribute(coverTag, "data-src") || readAttribute(coverTag, "data-original") || readAttribute(coverTag, "src"), url) ?? item.coverUrl;
  const synopsis = elementsWithClass(html, "md-info-row--synopsis")[0] ?? "";
  const description = elementsWithClass(synopsis, "md-info-row__value").flatMap(block => elementsByTag(block, "p")).map(textContent).find(Boolean) ?? "";
  const tagList = elementsById(html, "md-tags-list")[0] ?? "";
  const tags = [...new Set(elementsWithClass(tagList, "label-info").map(textContent).filter(Boolean))];
  const chapters = chaptersFromDetails(html, url);
  const updated: AdultCatalogItem = {
    ...item,
    title,
    coverUrl,
    description,
    tags,
    status: statusFromDetails(html),
    chapterCount: chapters.length,
  };
  await upsertAdultCatalogItems([updated]).catch(() => false);
  if (tags.length) {
    rememberTmoTags(item.id, tags);
    await saveTmoCatalogGenres(tags).catch(() => undefined);
  }
  return { item: updated, chapters };
}

const tmoTagCache = new Map<string, string[]>();
const tmoTagRequests = new Map<string, Promise<string[]>>();

function rememberTmoTags(id: string, tags: string[]): void {
  tmoTagCache.delete(id);
  tmoTagCache.set(id, tags);
  while (tmoTagCache.size > TMO_TAG_CACHE_MAX_ITEMS) {
    const oldest = tmoTagCache.keys().next().value;
    if (oldest === undefined) break;
    tmoTagCache.delete(oldest);
  }
}

export async function getTmoHentaiItemTags(item: AdultCatalogItem, signal?: AbortSignal): Promise<string[]> {
  if (item.provider !== "tmohentai" || !item.sourceUrl) return [];
  const cached = tmoTagCache.get(item.id);
  if (cached) {
    tmoTagCache.delete(item.id);
    tmoTagCache.set(item.id, cached);
    return cached;
  }
  const pending = tmoTagRequests.get(item.id);
  if (pending) {
    try { return await pending; }
    catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof Error && error.message === "Solicitud cancelada.") return getTmoHentaiItemTags(item, signal);
      throw error;
    }
  }
  const request = getTmoHentaiDetails(item, signal, true)
    .then(result => {
      const tags = [...new Set(result.item.tags.map(tag => tag.trim()).filter(Boolean))];
      rememberTmoTags(item.id, tags);
      return tags;
    })
    .finally(() => { if (tmoTagRequests.get(item.id) === request) tmoTagRequests.delete(item.id); });
  tmoTagRequests.set(item.id, request);
  return request;
}

export type TmoHentaiTagIndexResult = { tagsByItem: Record<string, string[]>; error?: string };

/** Reutiliza tags persistidos y consulta fichas reales con concurrencia y cancelación limitadas. */
export async function getTmoHentaiTagIndex(items: AdultCatalogItem[], signal?: AbortSignal): Promise<TmoHentaiTagIndexResult> {
  const queue = items.filter(item => item.provider === "tmohentai" && item.sourceUrl);
  const result: Record<string, string[]> = {};
  const persisted = await getAdultCatalogItemsByIds(queue.map(item => item.id)).catch(() => []);
  if (signal?.aborted) throw new Error("Solicitud cancelada.");
  const persistedTags = new Map(persisted.filter(item => item.tags.length > 0).map(item => [item.id, item.tags]));
  const pendingItems: AdultCatalogItem[] = [];
  for (const item of queue) {
    const knownTags = item.tags.length > 0 ? item.tags : persistedTags.get(item.id) ?? tmoTagCache.get(item.id);
    if (knownTags) {
      result[item.id] = knownTags;
      rememberTmoTags(item.id, knownTags);
    } else pendingItems.push(item);
  }
  let cursor = 0;
  let accessError: Error | null = null;
  let firstError: Error | null = null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const worker = async () => {
    while (!controller.signal.aborted && cursor < pendingItems.length) {
      const item = pendingItems[cursor++];
      try { result[item.id] = await getTmoHentaiItemTags(item, controller.signal); }
      catch (error) {
        if (signal?.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (/HTTP (?:403|429|5\d\d)|verificaci[oó]n de acceso|tiempo de espera al conectar|fetch failed|failed to fetch|network request failed|load failed|no se encontr[oó] h1#md-title/i.test(message)) {
          accessError = error instanceof Error ? error : new Error(message);
          controller.abort();
          throw accessError;
        }
        if (!firstError) firstError = error instanceof Error ? error : new Error(message);
      }
    }
  };
  try {
    const workers = Array.from({ length: Math.min(TMO_TAG_DETAIL_CONCURRENCY, pendingItems.length) }, () => worker());
    const settled = await Promise.allSettled(workers);
    if (signal?.aborted) throw new Error("Solicitud cancelada.");
    const failed = settled.find((entry): entry is PromiseRejectedResult => entry.status === "rejected");
    const error = accessError ?? firstError ?? (failed ? (failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason))) : null);
    const discovered = Object.values(result).flat();
    if (discovered.length) await saveTmoCatalogGenres(discovered).catch(() => undefined);
    return { tagsByItem: result, error: error?.message };
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export async function getTmoHentaiPages(chapter: AdultChapter): Promise<AdultReaderPage[]> {
  if (!chapter.sourceUrl) throw new Error("El capítulo de TMOHentai no tiene una URL válida.");
  const { html, url } = await fetchHtml(chapter.sourceUrl);
  const reader = elementsById(html, "reader-wrap")[0] ?? "";
  const wrappers = elementsWithClass(reader, "reader-img-wrap");
  const imageTags = wrappers.flatMap(wrapper => tagsByName(wrapper, "img"));
  const seen = new Set<string>();
  const pages: AdultReaderPage[] = [];
  for (const image of imageTags) {
    const raw = readAttribute(image, "data-src") || readAttribute(image, "data-original") || readAttribute(image, "src");
    const uri = absoluteImageUrl(raw, url);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    pages.push({ id: pages.length + 1, uri });
  }
  if (!pages.length) throw new Error("TMOHentai no devolvió imágenes en #reader-wrap .reader-img-wrap img.");
  return pages;
}

function elementsById(html: string, id: string): string[] {
  const openingTags = /<([a-z][\w:-]*)\b[^>]*>/gi;
  const elements: string[] = [];
  let opening: RegExpExecArray | null;
  while ((opening = openingTags.exec(html))) {
    if (readAttribute(opening[0], "id") !== id) continue;
    const tagName = opening[1];
    const tokens = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
    tokens.lastIndex = opening.index;
    let depth = 0;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(html))) {
      if (new RegExp(`^<\\/${tagName}\\b`, "i").test(token[0])) depth--;
      else if (!/\/\s*>$/.test(token[0])) depth++;
      if (depth === 0) {
        elements.push(html.slice(opening.index, tokens.lastIndex));
        break;
      }
    }
  }
  return elements;
}
