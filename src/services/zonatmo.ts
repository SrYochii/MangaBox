import { getAppCache, setAppCache } from "../database/db";
import { cleanSynopsisText, isPromotionalSynopsis } from "../utils/synopsis";
/**
 * Conector de solo lectura para una obra pública de ZonaTMO.
 * No inicia sesión, no evita controles de acceso y solo lee HTML/imágenes
 * que el servidor entregue públicamente.
 */
export type ZonaTMOChapter = {
  id: string;
  title: string;
  chapterNumber: string;
  url: string;
};

export type ZonaTMOManga = {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  coverUrl: string | null;
  chapters: ZonaTMOChapter[];
};

const BASE_URL = "https://zonatmo.org";

// Caché breve compartida por todas las funciones del servicio.
// Evita descargar dos veces la misma página cuando Inicio, el buscador
// o la ficha de una obra la solicitan casi al mismo tiempo.
const HTML_CACHE_MS = 45 * 1000;
const HTML_REQUEST_TIMEOUT_MS = 12 * 1000;
const htmlCache = new Map<string, { html: string; savedAt: number }>();
type HtmlRequest = {
  key: string;
  controller: AbortController;
  promise: Promise<string>;
  consumers: number;
  settled: boolean;
};
const htmlRequests = new Map<string, HtmlRequest>();

function createAbortError(): Error {
  const error = new Error("La solicitud ya no es necesaria.");
  error.name = "AbortError";
  return error;
}

function waitForSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function waitForHtmlRequest(request: HtmlRequest, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  request.consumers += 1;

  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (aborted: boolean) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      request.consumers = Math.max(0, request.consumers - 1);
      if (aborted && request.consumers === 0 && !request.settled) {
        request.controller.abort();
        if (htmlRequests.get(request.key) === request) htmlRequests.delete(request.key);
      }
    };
    const onAbort = () => {
      finish(true);
      reject(createAbortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    request.promise.then(
      html => { finish(false); resolve(html); },
      error => { finish(false); reject(error); },
    );
  });
}


function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, " ").trim();
}
function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
}

function normalizeSynopsisText(value: string): string {
  return cleanSynopsisText(stripTags(value))
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .trim();
}

function isUsableSynopsis(value: string): boolean {
  const normalized = normalizeSynopsisText(value);
  if (normalized.length < 35) return false;

  // Evita confundir textos SEO genéricos o descripciones del capítulo
  // con la sinopsis propia de la obra.
  return !isPromotionalSynopsis(normalized)
    && !/^(?:lee?r?\s+cap[ií]tulo|ver\s+y\s+leer\s+manga\s+online|lee\s+manga\s+online|manga\s+online)/i.test(normalized)
    && !/zona\s*tmo\s*\(t*m*o?\)/i.test(normalized);
}

function extractMetaDescription(html: string): string {
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const key = extractAttr(tag, "name") || extractAttr(tag, "property");
    if (!key || !/^(description|og:description|twitter:description)$/i.test(key)) continue;
    const content = extractAttr(tag, "content");
    if (content && isUsableSynopsis(content)) return normalizeSynopsisText(content);
  }
  return "";
}

function extractSynopsisFromHtml(html: string): string {
  // 1) Datos estructurados: algunas fichas incluyen la sinopsis en JSON-LD.
  const jsonLdBlocks = html.match(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
  for (const block of jsonLdBlocks) {
    const jsonText = block.replace(/^<script\b[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try {
      const parsed = JSON.parse(jsonText);
      const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length) {
        const current = queue.shift();
        if (!current || typeof current !== "object") continue;
        if (Array.isArray(current)) {
          queue.push(...current);
          continue;
        }
        const record = current as Record<string, unknown>;
        if (typeof record.description === "string" && isUsableSynopsis(record.description)) {
          return normalizeSynopsisText(record.description);
        }
        if (record["@graph"] && typeof record["@graph"] === "object") queue.push(record["@graph"]);
      }
    } catch {
      // Un bloque JSON-LD mal formado no debe impedir revisar el HTML normal.
    }
  }

  // 2) Meta description (se descartan frases genéricas de SEO).
  const metaDescription = extractMetaDescription(html);
  if (metaDescription) return metaDescription;

  // 3) Contenedores semánticos habituales en fichas de manga.
  const semanticBlocks = html.match(/<(?:div|section|p|article)\b[^>]*(?:class|id|itemprop)=["'][^"']*(?:description|sinopsis|summary|synopsis|manga-desc|obra-desc)[^"']*["'][^>]*>[\s\S]{0,6000}?<\/(?:div|section|p|article)>/gi) || [];
  for (const block of semanticBlocks) {
    const candidate = normalizeSynopsisText(block);
    if (isUsableSynopsis(candidate)) return candidate;
  }

  // 4) Etiqueta visible "Descripción" / "Sinopsis" y su bloque siguiente.
  const labelled = html.match(/(?:descripci[oó]n|sinopsis)\s*<\/[^>]+>\s*<(?:div|p|span)[^>]*>([\s\S]{1,5000}?)<\/(?:div|p|span)>/i);
  if (labelled && isUsableSynopsis(labelled[1])) return normalizeSynopsisText(labelled[1]);

  return "";
}
function absoluteUrl(value: string): string {
  try {
    return new URL(value, BASE_URL).href;
  } catch {
    return value;
  }
}
async function getHtml(url: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw createAbortError();
  const cached = htmlCache.get(url);
  if (cached && Date.now() - cached.savedAt < HTML_CACHE_MS) {
    htmlCache.delete(url);
    htmlCache.set(url, cached);
    return cached.html;
  }

  // Si la misma URL ya se está descargando, reutilizamos esa petición.
  const existingRequest = htmlRequests.get(url);
  if (existingRequest) return waitForHtmlRequest(existingRequest, signal);

  const request: HtmlRequest = {
    key: url,
    controller: new AbortController(),
    promise: Promise.resolve(""),
    consumers: 0,
    settled: false,
  };
  request.promise = fetchHtmlWithRetry(url, request.controller.signal)
    .then(html => {
      htmlCache.set(url, { html, savedAt: Date.now() });

      // Mantiene la caché acotada para no acumular páginas indefinidamente.
      if (htmlCache.size > 80) {
        const oldestKey = htmlCache.keys().next().value;
        if (oldestKey) htmlCache.delete(oldestKey);
      }
      return html;
    })
    .finally(() => {
      request.settled = true;
      if (htmlRequests.get(url) === request) htmlRequests.delete(url);
    });
  htmlRequests.set(url, request);
  return waitForHtmlRequest(request, signal);
}

async function fetchHtmlWithRetry(url: string, sharedSignal: AbortSignal): Promise<string> {
  // Reintenta fallos de red y respuestas temporales, pero no errores permanentes
  // como 404 o 403, que no se solucionan repitiendo la misma petición.
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (sharedSignal.aborted) throw createAbortError();
    try {
      const controller = new AbortController();
      const abortFromShared = () => controller.abort();
      sharedSignal.addEventListener("abort", abortFromShared, { once: true });
      const timeout = setTimeout(() => controller.abort(), HTML_REQUEST_TIMEOUT_MS);

      let response: Response;
      let html: string;
      try {
        response = await fetch(url, {
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Cache-Control": "no-cache",
          },
          signal: controller.signal,
        });
        html = await response.text();
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error(`La conexión con ZonaTMO superó ${HTML_REQUEST_TIMEOUT_MS / 1000} segundos.`);
        }
        throw error;
      } finally {
        clearTimeout(timeout);
        sharedSignal.removeEventListener("abort", abortFromShared);
      }

      if (!response.ok) {
        const retryableStatus =
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500;

        const statusError = new Error(
          `ZonaTMO respondió ${response.status}. Inténtalo más tarde.`,
        );

        if (!retryableStatus || attempt === 3) {
          throw statusError;
        }

        lastError = statusError;
        await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        continue;
      }

      return html;
    } catch (error) {
      lastError = error;
      if (sharedSignal.aborted) throw createAbortError();

      // Los errores HTTP permanentes no deben provocar tres peticiones iguales.
      if (
        error instanceof Error &&
        /ZonaTMO respondió (4\d\d)/.test(error.message) &&
        !/ZonaTMO respondió (408|429)/.test(error.message)
      ) {
        throw error;
      }

      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, attempt * 1000));
      }
    }
  }

  throw new Error(lastError instanceof Error
    ? `No se pudo conectar con ZonaTMO después de 3 intentos: ${lastError.message}`
    : "No se pudo conectar con ZonaTMO después de 3 intentos.");
}


export type ZonaTMOResult = { id: string; title: string; url: string; coverUrl: string | null; };

function extractAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}=["']([^"']+)["']`, "i"));
  return match ? decodeHtml(match[1]) : null;
}

/**
 * Descarga la biblioteca pública y filtra localmente sus fichas.
 * No depende del formulario dinámico del sitio ni intenta acceder a contenido privado.
 */

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLibraryPage(html: string): ZonaTMOResult[] {
  const results = new Map<string, ZonaTMOResult>();
  const regex = /<a\b[^>]*href=["']([^"']*\/library\/[^\/]+\/\d+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(html)) !== null) {
    const url = absoluteUrl(decodeHtml(match[1])).split("#")[0];
    const id = url.match(/\/library\/[^/]+\/(\d+)/)?.[1];
    if (!id || results.has(id)) continue;

    const anchorTag = match[0].match(/<a\b[^>]*>/i)?.[0] || "";
    const imageTag = match[2].match(/<img\b[^>]*>/i)?.[0] || "";
    const rawTitle =
      extractAttr(anchorTag, "title") ||
      extractAttr(imageTag, "alt") ||
      extractAttr(imageTag, "title") ||
      stripTags(match[2]);
    const title = cleanMangaTitle(rawTitle);
    if (!title || title.length < 2) continue;

    const cover = extractAttr(imageTag, "data-src") ||
      extractAttr(imageTag, "data-lazy-src") ||
      extractAttr(imageTag, "data-original") ||
      extractAttr(imageTag, "src");

    results.set(id, {
      id,
      title,
      url,
      coverUrl: cover ? absoluteUrl(cover) : null,
    });
  }
  return Array.from(results.values());
}

const LIBRARY_MAX_PAGES = 300;
const LIBRARY_BATCH_SIZE = 4;
let fullLibraryCache: ZonaTMOResult[] | null = null;
let fullLibraryPromise: Promise<ZonaTMOResult[]> | null = null;
let fullLibraryController: AbortController | null = null;
let fullLibraryConsumers = 0;
let fullLibraryCachedAt = 0;
const LIBRARY_CACHE_MS = 5 * 60 * 1000;
const PERSISTENT_LIBRARY_CACHE_MS = 24 * 60 * 60 * 1000;
const LIBRARY_REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;

// Las búsquedas activas reciben avances mientras se descarga el catálogo.
const libraryProgressListeners = new Set<(items: ZonaTMOResult[]) => void>();

function notifyLibraryProgress(items: Map<string, ZonaTMOResult>) {
  if (libraryProgressListeners.size === 0) return;
  const snapshot = Array.from(items.values());
  libraryProgressListeners.forEach(listener => {
    try {
      listener(snapshot);
    } catch (error) {
      // Un error de una pantalla no debe detener la carga compartida del catálogo.
      console.warn("No se pudo actualizar el avance de búsqueda:", error);
    }
  });
}

function subscribeToLibraryProgress(
  listener: (items: ZonaTMOResult[]) => void,
  signal?: AbortSignal,
): () => void {
  if (signal?.aborted) return () => undefined;
  libraryProgressListeners.add(listener);
  const remove = () => libraryProgressListeners.delete(listener);
  signal?.addEventListener("abort", remove, { once: true });
  return () => {
    signal?.removeEventListener("abort", remove);
    remove();
  };
}

async function loadLibraryPages(maxPages: number, signal?: AbortSignal): Promise<{ items: ZonaTMOResult[]; complete: boolean }> {
  const all = new Map<string, ZonaTMOResult>();
  let emptyBatches = 0;
  let hadPageFailure = false;

  const firstHtml = await getHtml(`${BASE_URL}/biblioteca`, signal);
  parseLibraryPage(firstHtml).forEach(item => all.set(item.id, item));
  notifyLibraryProgress(all);

  for (let firstPage = 2; firstPage <= maxPages; firstPage += LIBRARY_BATCH_SIZE) {
    if (signal?.aborted) throw createAbortError();
    const pageNumbers = Array.from(
      { length: Math.min(LIBRARY_BATCH_SIZE, maxPages - firstPage + 1) },
      (_, index) => firstPage + index,
    );
    // Una página que falla no debe cancelar toda la búsqueda ni confundirse
    // con una página vacía: seguimos con las demás y marcamos el catálogo incompleto.
    const settledPages = await Promise.allSettled(pageNumbers.map(async page => ({
      page,
      items: parseLibraryPage(await getHtml(`${BASE_URL}/biblioteca?page=${page}`, signal)),
    })));
    if (signal?.aborted) throw createAbortError();

    let addedInBatch = 0;
    let batchHadFailure = false;
    for (const result of settledPages) {
      if (result.status === "rejected") {
        batchHadFailure = true;
        continue;
      }
      for (const item of result.value.items) {
        if (!all.has(item.id)) {
          all.set(item.id, item);
          addedInBatch += 1;
        }
      }
    }

    // Publica lo encontrado sin esperar a terminar las 300 páginas.
    notifyLibraryProgress(all);

    // Una tanda fallida no cuenta como final del catálogo.
    emptyBatches = !batchHadFailure && addedInBatch === 0 ? emptyBatches + 1 : 0;
    if (batchHadFailure) hadPageFailure = true;
    if (emptyBatches >= 2) break;
  }

  return { items: Array.from(all.values()), complete: !hadPageFailure };
}

function consumeFullLibrary(
  promise: Promise<ZonaTMOResult[]>,
  signal?: AbortSignal,
  controller = fullLibraryController,
): Promise<ZonaTMOResult[]> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  fullLibraryConsumers += 1;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (aborted: boolean) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      fullLibraryConsumers = Math.max(0, fullLibraryConsumers - 1);
      if (aborted && fullLibraryConsumers === 0 && controller && fullLibraryController === controller) {
        controller.abort();
        fullLibraryPromise = null;
        fullLibraryController = null;
      }
    };
    const onAbort = () => { finish(true); reject(createAbortError()); };
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      items => { finish(false); resolve(items); },
      error => { finish(false); reject(error); },
    );
  });
}

async function refreshFullLibraryCache(
  options: { signal?: AbortSignal; background?: boolean } = {},
): Promise<ZonaTMOResult[]> {
  if (options.signal?.aborted) return Promise.reject(createAbortError());
  if (fullLibraryPromise) {
    return options.background
      ? fullLibraryPromise
      : consumeFullLibrary(fullLibraryPromise, options.signal, fullLibraryController);
  }
  const controller = new AbortController();
  fullLibraryController = controller;
  fullLibraryConsumers = 0;
  fullLibraryPromise = loadLibraryPages(LIBRARY_MAX_PAGES, controller.signal)
    .then(async result => {
      // No reemplazamos una caché válida con un catálogo parcial por fallos de red.
      if (result.complete) {
        fullLibraryCache = result.items;
        fullLibraryCachedAt = Date.now();
        await setAppCache("zonatmo:full-catalog", JSON.stringify(result.items), fullLibraryCachedAt)
          .catch(error => console.warn("No se pudo guardar el catálogo local:", error));
      }
      return result.items;
    })
    .finally(() => {
      if (fullLibraryController === controller) {
        fullLibraryPromise = null;
        fullLibraryController = null;
        fullLibraryConsumers = 0;
      }
    });
  return options.background
    ? fullLibraryPromise
    : consumeFullLibrary(fullLibraryPromise, options.signal, controller);
}

async function getLibraryPages(maxPages = 5, signal?: AbortSignal): Promise<ZonaTMOResult[]> {
  if (signal?.aborted) throw createAbortError();
  if (maxPages >= LIBRARY_MAX_PAGES) {
    const fresh = Date.now() - fullLibraryCachedAt < LIBRARY_CACHE_MS;
    if (fullLibraryCache && fresh) return fullLibraryCache;
    if (fullLibraryPromise) return consumeFullLibrary(fullLibraryPromise, signal, fullLibraryController);

    // La caché SQLite sobrevive al cierre de la app y permite abrir los filtros
    // sin volver a descargar cientos de páginas del catálogo.
    const stored = await getAppCache("zonatmo:full-catalog").catch(() => null);
    if (stored) {
      try {
        const cachedItems = JSON.parse(stored.value) as ZonaTMOResult[];
        if (Array.isArray(cachedItems) && cachedItems.length > 0 &&
            Date.now() - stored.savedAt < PERSISTENT_LIBRARY_CACHE_MS) {
          fullLibraryCache = cachedItems;
          fullLibraryCachedAt = Date.now();
          // Actualiza en segundo plano solo si la caché ya tiene varias horas.
          // La pantalla puede usar inmediatamente el catálogo local.
          if (Date.now() - stored.savedAt > LIBRARY_REFRESH_AFTER_MS) {
            void refreshFullLibraryCache({ background: true }).catch(error =>
              console.warn("No se pudo actualizar el catálogo en segundo plano:", error)
            );
          }
          return cachedItems;
        }
      } catch {
        // Si la caché está dañada o vencida, se reconstruye desde ZonaTMO.
      }
    }

    return refreshFullLibraryCache({ signal });
  }
  return loadLibraryPages(Math.max(1, maxPages)).then(result => result.items);
}

type SearchTitleIndex = {
  sourceTitle: string;
  normalizedTitle: string;
  words: string[];
};

// Conserva la normalización de cada obra: las actualizaciones parciales del
// catálogo ya no tienen que volver a normalizar todos los títulos en cada tanda.
const searchTitleIndex = new Map<string, SearchTitleIndex>();

function getSearchTitleIndex(item: ZonaTMOResult): SearchTitleIndex {
  const cached = searchTitleIndex.get(item.id);
  if (cached?.sourceTitle === item.title) {
    searchTitleIndex.delete(item.id);
    searchTitleIndex.set(item.id, cached);
    return cached;
  }

  const normalizedTitle = normalizeSearch(item.title);
  const entry = {
    sourceTitle: item.title,
    normalizedTitle,
    words: normalizedTitle.split(" ").filter(Boolean),
  };
  searchTitleIndex.set(item.id, entry);

  // Mantiene acotada la memoria si el catálogo cambia o crece mucho.
  if (searchTitleIndex.size > 12000) {
    const oldestKey = searchTitleIndex.keys().next().value;
    if (oldestKey) searchTitleIndex.delete(oldestKey);
  }
  return entry;
}

// Acepta un único carácter equivocado en palabras de al menos cinco letras.
// El límite estricto evita convertir la búsqueda en una coincidencia demasiado amplia.
function hasOneCharacterDifference(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;

  let i = 0;
  let j = 0;
  let differences = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i++;
      j++;
      continue;
    }
    differences++;
    if (differences > 1) return false;
    if (left.length > right.length) i++;
    else if (right.length > left.length) j++;
    else { i++; j++; }
  }
  if (i < left.length || j < right.length) differences++;
  return differences <= 1;
}

/** Catálogo público completo, reutilizando caché y progreso de carga. */
export async function getZonaTMOCatalog(
  onPartialResults?: (items: ZonaTMOResult[]) => void,
  options: { signal?: AbortSignal } = {},
): Promise<ZonaTMOResult[]> {
  const listener = (items: ZonaTMOResult[]) => {
    if (!options.signal?.aborted) onPartialResults?.(items);
  };
  const unsubscribe = onPartialResults ? subscribeToLibraryProgress(listener, options.signal) : () => undefined;
  try {
    const catalog = await getLibraryPages(LIBRARY_MAX_PAGES, options.signal);
    if (!options.signal?.aborted) onPartialResults?.(catalog);
    return catalog;
  } finally {
    unsubscribe();
  }
}

function matchLibraryItems(catalog: ZonaTMOResult[], cleanQuery: string): ZonaTMOResult[] {
  const queryWords = cleanQuery.split(" ").filter(Boolean);
  const ranked: Array<{ item: ZonaTMOResult; score: number }> = [];

  for (const item of catalog) {
    const index = getSearchTitleIndex(item);
    const title = index.normalizedTitle;
    let score = -1;

    if (title === cleanQuery) {
      score = 0;
    } else if (title.startsWith(cleanQuery)) {
      score = 1;
    } else if (title.includes(cleanQuery)) {
      score = 2;
    } else {
      const allWordsMatch = queryWords.every(queryWord =>
        index.words.some(titleWord =>
          titleWord.includes(queryWord) ||
          (queryWord.length >= 5 && titleWord.length >= 5 &&
            hasOneCharacterDifference(titleWord, queryWord))
        )
      );
      if (allWordsMatch) {
        const exactWordMatches = queryWords.every(queryWord =>
          index.words.some(titleWord => titleWord.includes(queryWord))
        );
        score = exactWordMatches ? 3 : 4;
      }
    }

    if (score >= 0) ranked.push({ item, score });
  }

  ranked.sort((a, b) =>
    a.score - b.score || a.item.title.localeCompare(b.item.title, "es")
  );
  return ranked.map(entry => entry.item);
}

// Caché de resultados de búsqueda exactos para acelerar consultas repetidas.
const SEARCH_RESULT_CACHE_MS = 10 * 60 * 1000;
const searchResultCache = new Map<string, { results: ZonaTMOResult[]; savedAt: number }>();

export async function searchZonaTMO(
  query: string,
  onPartialResults?: (results: ZonaTMOResult[]) => void,
  options: { signal?: AbortSignal } = {},
): Promise<ZonaTMOResult[]> {
  const cleanQuery = normalizeSearch(query);
  if (cleanQuery.length < 2) return [];

  // Devuelve resultados recientes de inmediato, pero mantiene la actualización
  // para validar y refrescar el catálogo.
  const cached = searchResultCache.get(cleanQuery);
  if (cached && Date.now() - cached.savedAt < SEARCH_RESULT_CACHE_MS) {
    searchResultCache.delete(cleanQuery);
    searchResultCache.set(cleanQuery, cached);
    onPartialResults?.(cached.results);
  } else if (cached) {
    searchResultCache.delete(cleanQuery);
  }

  // Muestra coincidencias progresivas sin recalcular más de 4 veces por segundo.
  let lastProgressAt = 0;
  const listener = (items: ZonaTMOResult[]) => {
    if (options.signal?.aborted) return;
    const now = Date.now();
    if (now - lastProgressAt < 250) return;
    lastProgressAt = now;
    onPartialResults?.(matchLibraryItems(items, cleanQuery));
  };

  const unsubscribe = onPartialResults ? subscribeToLibraryProgress(listener, options.signal) : () => undefined;
  try {
    const catalog = await getLibraryPages(LIBRARY_MAX_PAGES, options.signal);
    if (options.signal?.aborted) return [];
    const results = matchLibraryItems(catalog, cleanQuery);
    onPartialResults?.(results);
    searchResultCache.set(cleanQuery, { results, savedAt: Date.now() });
    // LRU: limita memoria a 80 búsquedas recientes.
    while (searchResultCache.size > 80) {
      const oldestKey = searchResultCache.keys().next().value;
      if (oldestKey === undefined) break;
      searchResultCache.delete(oldestKey);
    }
    return results;
  } finally {
    unsubscribe();
  }
}

// Toma las obras destacadas directamente de la portada pública de ZonaTMO.
// La portada presenta primero sus listas populares/tendencia y luego otros bloques.
export async function getZonaTMORecommendations(): Promise<ZonaTMOResult[]> {
  const html = await getHtml(`${BASE_URL}/`);
  const featured = parseLibraryPage(html);
  if (featured.length > 0) return featured.slice(0, 16);

  // Respaldo: si el HTML de portada cambia, usamos el catálogo público.
  const catalog = await getLibraryPages(3);
  return catalog.slice(0, 16);
}

// Selección aleatoria para llenar la biblioteca inicial sin repetir títulos.
// Se actualiza cada vez que se vuelve a cargar la pantalla de inicio.
export async function getZonaTMORandomPicks(count = 18): Promise<ZonaTMOResult[]> {
  const [homeHtml, catalog] = await Promise.all([
    getHtml(`${BASE_URL}/`),
    getLibraryPages(2),
  ]);
  const combined = new Map<string, ZonaTMOResult>();
  parseLibraryPage(homeHtml).forEach(item => combined.set(item.id, item));
  catalog.forEach(item => {
    if (!combined.has(item.id)) combined.set(item.id, item);
  });

  const items = Array.from(combined.values());
  // Fisher-Yates: selección aleatoria real dentro de las obras públicas detectadas.
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items.slice(0, Math.min(count, items.length));
}


function isGenericMangaTitle(value: string): boolean {
  const normalized = value.trim().toLocaleLowerCase();
  return !normalized || /^(manga|manhwa|manhua|comic|webtoon|manga de zonatmo|zona ?tmo)(?:\s*[-|:].*)?$/i.test(normalized);
}

function cleanMangaTitle(value: string): string {
  return decodeHtml(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s*[|–—-]\s*(?:ZonaTMO|MangaBox).*$/i, "")
    .replace(/^\s*(?:(?:ver|leer)(?:\s+online)?|ver\s+online)\s+/i, "")
    .replace(/\s+(?:(?:ver|leer)\s+)?online(?:\s+gratis)?\s*$/i, "")
    .replace(/\s+gratis\s*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s:|–—-]+|[\s:|–—-]+$/g, "")
    .trim();
}

function titleSearchFromUrl(url: string): string {
  const slug = url.match(/\/library\/([^/]+)\//i)?.[1] || "";
  return decodeURIComponent(slug)
    .replace(/[-_]+/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function getZonaTMOManga(
  url: string,
  fallbackTitle?: string,
  options: { signal?: AbortSignal } = {},
): Promise<ZonaTMOManga> {
  if (!/^https:\/\/zonatmo\.org\/library\/[^/]+\/\d+/i.test(url)) {
    throw new Error("La dirección no es una ficha pública válida de ZonaTMO.");
  }
  const html = await getHtml(url, options.signal);
  const id = url.match(/\/library\/[^/]+\/(\d+)/)?.[1];
  if (!id) throw new Error("No pude identificar el número de la obra.");

  const titleCandidates = [
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1],
    html.match(/<meta\b[^>]*(?:property|name)=["'](?:og:title|twitter:title)["'][^>]*content=["']([^"']+)["'][^>]*>/i)?.[1],
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1],
  ].filter((value): value is string => Boolean(value));
  const titleFromTMO = titleCandidates
    .map(value => cleanMangaTitle(value))
    .find(value => !isGenericMangaTitle(value)) || "";
  const description = cleanSynopsisText(extractSynopsisFromHtml(html));
  const ogImage = html.match(/<meta\b[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)["'][^>]*>/i)
    || html.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*>/i);
  const coverTag = html.match(/<(?:img|source)\b[^>]*>/i)?.[0] || "";
  const coverRaw = ogImage?.[1]
    || extractAttr(coverTag, "data-src")
    || extractAttr(coverTag, "data-lazy-src")
    || extractAttr(coverTag, "data-original")
    || extractAttr(coverTag, "src");
  const coverUrl = coverRaw ? absoluteUrl(coverRaw) : null;

  const chapters = new Map<string, ZonaTMOChapter>();
  // La ficha pública enlaza al visor mediante /view_uploads/{id}.
  const regex = /<a\b[^>]*href=["']([^"']*\/view_uploads\/\d+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const chapterUrl = absoluteUrl(decodeHtml(match[1]));
    const chapterId = chapterUrl.match(/\/view_uploads\/(\d+)/)?.[1];
    if (!chapterId) continue;
    // El número aparece en el encabezado inmediatamente anterior al enlace
    // "Leer online", no necesariamente dentro del propio enlace.
    const precedingHtml = html.slice(Math.max(0, match.index - 700), match.index);
    const numberMatches = Array.from(
      precedingHtml.matchAll(/Cap[ií]tulo\s*([0-9]+(?:\.[0-9]+)?)/gi),
    );
    const chapterNumber = numberMatches.length
      ? numberMatches[numberMatches.length - 1][1]
      : "";
    const linkLabel = stripTags(match[2]);
    const title = chapterNumber
      ? `Capítulo ${chapterNumber}`
      : (linkLabel || "Capítulo");
    chapters.set(chapterId, {
      id: chapterId,
      title,
      chapterNumber,
      url: chapterUrl,
    });
  }

  if (chapters.size === 0) {
    throw new Error("La ficha abrió, pero no pude detectar sus capítulos. Puede que ZonaTMO haya cambiado su página o bloquee la consulta desde Expo.");
  }

  let resolvedTitle = titleFromTMO;
  if (isGenericMangaTitle(resolvedTitle) && fallbackTitle) {
    resolvedTitle = cleanMangaTitle(fallbackTitle);
  }
  // No sustituimos el título de ZonaTMO por uno de AniList: AniList no
  // ofrece un campo de título español y podría cambiarlo por otro idioma.
  if (isGenericMangaTitle(resolvedTitle)) {
    resolvedTitle = cleanMangaTitle(titleSearchFromUrl(url)) || "Obra de ZonaTMO";
  }

  return {
    id,
    title: resolvedTitle,
    description,
    sourceUrl: url,
    coverUrl,
    chapters: Array.from(chapters.values()),
  };
}

function normalizeImageUrl(rawValue: string, pageUrl: string): string | null {
  let raw = decodeHtml(rawValue.trim())
    .replace(/\\\//g, "/")
    .replace(/^['"`]|['"`]$/g, "");
  if (!raw || /^(data:|blob:|javascript:)/i.test(raw)) return null;
  if (raw.startsWith("//")) raw = `https:${raw}`;
  try {
    const parsed = new URL(raw, pageUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    // Aceptamos los hosts de imagen referenciados por el HTML público del visor,
    // no URLs inventadas ni endpoints privados.
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// Caché pequeña de páginas de capítulos: conserva solo URLs, no imágenes en memoria.
const CHAPTER_PAGES_CACHE_MS = 10 * 60 * 1000;
const CHAPTER_PAGES_CACHE_LIMIT = 30;
const chapterPagesCache = new Map<
  string,
  { pages: { id: number; uri: string }[]; savedAt: number }
>();
const chapterPagesRequests = new Map<
  string,
  Promise<{ id: number; uri: string }[]>
>();

function rememberChapterPages(
  chapterUrl: string,
  pages: { id: number; uri: string }[],
): void {
  chapterPagesCache.delete(chapterUrl);
  chapterPagesCache.set(chapterUrl, { pages, savedAt: Date.now() });

  while (chapterPagesCache.size > CHAPTER_PAGES_CACHE_LIMIT) {
    const oldestKey = chapterPagesCache.keys().next().value;
    if (!oldestKey) break;
    chapterPagesCache.delete(oldestKey);
  }
}

export async function getZonaTMOChapterPages(
  chapterUrl: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ id: number; uri: string }[]> {
  if (options.signal?.aborted) throw createAbortError();
  if (!/^https:\/\/zonatmo\.org\/view_uploads\/\d+/i.test(chapterUrl)) {
    throw new Error("El enlace del capítulo no es válido.");
  }

  const cached = chapterPagesCache.get(chapterUrl);
  if (cached && Date.now() - cached.savedAt < CHAPTER_PAGES_CACHE_MS) {
    // Actualiza su posición para mantener primero los capítulos usados recientemente.
    chapterPagesCache.delete(chapterUrl);
    chapterPagesCache.set(chapterUrl, cached);
    const pages = await waitForSignal(Promise.resolve(cached.pages), options.signal);
    return pages.map(page => ({ ...page }));
  }

  const existingRequest = chapterPagesRequests.get(chapterUrl);
  if (existingRequest) {
    const pages = await waitForSignal(existingRequest, options.signal);
    return pages.map(page => ({ ...page }));
  }

  const request = (async () => {
    // La extracción se comparte: cancelar una pantalla no cancela el trabajo
    // que otra solicitud simultánea para este capítulo todavía necesita.
    const html = await getHtml(chapterUrl);
  const found = new Set<string>();
  const addCandidate = (value: string) => {
    const url = normalizeImageUrl(value, chapterUrl);
    if (!url) return;
    const host = new URL(url).hostname.toLowerCase();
    const isZonaStorage = host === "storage.zonatmo.org" || host.endsWith(".storage.zonatmo.org");
    const looksLikeImage = /\.(?:jpe?g|png|webp|avif|gif)(?:$|[?#])/i.test(url);
    // El lector de TMO suele usar storage.zonatmo.org; también aceptamos
    // otros hosts solo si el HTML del visor los marca como recurso de imagen.
    if (isZonaStorage || looksLikeImage) found.add(url);
  };

  // 1) Atributos de imágenes, incluyendo variantes habituales de lazy loading.
  const tagRegex = /<(?:img|source)\b[^>]*>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    const tag = tagMatch[0];
    const attrRegex = /(?:src|data-src|data-original|data-lazy-src|data-url|data-image|data-full|content)\s*=\s*(["'])(.*?)\1/gi;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(tag)) !== null) addCandidate(attrMatch[2]);
    const srcset = extractAttr(tag, "srcset") || extractAttr(tag, "data-srcset");
    if (srcset) {
      srcset.split(",").forEach(item => addCandidate(item.trim().split(/\s+/)[0]));
    }
  }

  // 2) Algunas versiones insertan las URLs en estilos o en JSON del propio HTML.
  const normalizedHtml = html.replace(/\\\//g, "/");
  const storageRegex = /https?:\/\/storage\.zonatmo\.org\/[^\s"'<>\\]+/gi;
  let storageMatch: RegExpExecArray | null;
  while ((storageMatch = storageRegex.exec(normalizedHtml)) !== null) {
    addCandidate(storageMatch[0]);
  }
  const cssRegex = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  let cssMatch: RegExpExecArray | null;
  while ((cssMatch = cssRegex.exec(html)) !== null) addCandidate(cssMatch[1]);

  const pages = Array.from(found);
  if (pages.length === 0) {
    throw new Error(
      "ZonaTMO abrió el capítulo, pero no entregó direcciones de imágenes públicas que MangaBox pueda reconocer. Puede ser un fallo temporal o un cambio del visor. Prueba de nuevo más tarde; no se intentará saltar un inicio de sesión ni otra restricción."
    );
  }
    const result = pages.map((uri, index) => ({ id: index + 1, uri }));
    rememberChapterPages(chapterUrl, result);
    return result;
  })();

  chapterPagesRequests.set(chapterUrl, request);
  try {
    const pages = await waitForSignal(request, options.signal);
    return pages.map(page => ({ ...page }));
  } finally {
    if (chapterPagesRequests.get(chapterUrl) === request) {
      chapterPagesRequests.delete(chapterUrl);
    }
  }
}

export const ZONATMO_TEST_MANGA_URL =
  "https://zonatmo.org";
