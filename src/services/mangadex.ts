import { cleanSynopsisText } from "../utils/synopsis";
// Conexión de solo lectura al catálogo público de MangaDex.
const API_BASE = "https://api.mangadex.org";
const SEARCH_TIMEOUT_MS = 12_000;
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const SEARCH_CACHE_LIMIT = 40;

export type MangaDexManga = {
  id: string;
  title: string;
  description: string;
  coverUrl: string | null;
  status: string;
};

type ApiResponse = {
  data: Array<{
    id: string;
    attributes: {
      title: Record<string, string>;
      description?: Record<string, string>;
      status?: string;
    };
    relationships?: Array<{
      type: string;
      attributes?: { fileName?: string };
    }>;
  }>;
};


function normalizeComparableTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type MangaSearchRequest = {
  key: string;
  controller: AbortController;
  promise: Promise<MangaDexManga[]>;
  consumers: number;
  settled: boolean;
};

const mangaSearchCache = new Map<string, { items: MangaDexManga[]; savedAt: number }>();
const mangaSearchRequests = new Map<string, MangaSearchRequest>();

function consumeMangaSearch(
  request: MangaSearchRequest,
  signal: AbortSignal | undefined,
): Promise<MangaDexManga[]> {
  if (signal?.aborted) return Promise.resolve([]);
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
        if (mangaSearchRequests.get(request.key) === request) mangaSearchRequests.delete(request.key);
      }
    };
    const onAbort = () => {
      finish(true);
      resolve([]);
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    request.promise.then(
      items => { finish(false); resolve(items); },
      error => { finish(false); reject(error); },
    );
  });
}

/**
 * Busca una sinopsis española en MangaDex solo cuando el título traducido
 * coincide exactamente. Si hay cero o varias coincidencias, no adivina.
 */
export async function getMangaDexSpanishSynopsis(
  title: string,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const query = title.trim();
  if (!query || options.signal?.aborted) return "";

  try {
    const normalizedQuery = normalizeComparableTitle(query);
    const matches = await searchManga(query, options);
    const exactMatches = matches.filter(item =>
      normalizeComparableTitle(item.title) === normalizedQuery
    );

    // Si hay varias obras con el mismo título, no elegimos una al azar.
    return exactMatches.length === 1
      ? cleanSynopsisText(exactMatches[0].description)
      : "";
  } catch {
    // MangaDex es un respaldo opcional: un fallo no debe bloquear la ficha.
    return "";
  }
}

export async function searchManga(
  query: string,
  options: { signal?: AbortSignal } = {},
): Promise<MangaDexManga[]> {
  const cleanQuery = query.trim();
  const key = cleanQuery.toLocaleLowerCase();
  if (options.signal?.aborted) return [];
  const cached = mangaSearchCache.get(key);
  if (cached && Date.now() - cached.savedAt < SEARCH_CACHE_MS) {
    mangaSearchCache.delete(key);
    mangaSearchCache.set(key, cached);
    return cached.items;
  }
  if (cached) mangaSearchCache.delete(key);

  const existing = mangaSearchRequests.get(key);
  if (existing) return consumeMangaSearch(existing, options.signal);

  const request: MangaSearchRequest = {
    key,
    controller: new AbortController(),
    promise: Promise.resolve([]),
    consumers: 0,
    settled: false,
  };
  const timeout = setTimeout(() => request.controller.abort(), SEARCH_TIMEOUT_MS);
  request.promise = fetchSearchManga(cleanQuery, request.controller.signal)
    .then(items => {
      mangaSearchCache.delete(key);
      mangaSearchCache.set(key, { items, savedAt: Date.now() });
      while (mangaSearchCache.size > SEARCH_CACHE_LIMIT) {
        const oldestKey = mangaSearchCache.keys().next().value;
        if (!oldestKey) break;
        mangaSearchCache.delete(oldestKey);
      }
      return items;
    })
    .finally(() => {
      clearTimeout(timeout);
      request.settled = true;
      if (mangaSearchRequests.get(key) === request) mangaSearchRequests.delete(key);
    });
  mangaSearchRequests.set(key, request);
  return consumeMangaSearch(request, options.signal);
}

async function fetchSearchManga(query: string, signal: AbortSignal): Promise<MangaDexManga[]> {
  const params = new URLSearchParams();
  params.set("limit", "100");
  params.set("offset", "0");
  params.append("contentRating[]", "safe");
  params.append("contentRating[]", "suggestive");
  params.append("includes[]", "cover_art");
  params.set("order[followedCount]", "desc");

  if (query) {
    params.set("title", query);
  }

  const response = await fetch(`${API_BASE}/manga?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": "MangaBox/1.0",
    },
    signal,
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error("MangaDex está recibiendo muchas solicitudes. Espera un momento e inténtalo de nuevo.");
    }
    throw new Error(`No se pudo conectar con MangaDex (código ${response.status}).`);
  }

  const json = (await response.json()) as ApiResponse;

  return json.data.map((item) => {
    // Solo mostramos títulos publicados en español. Si MangaDex no tiene
    // traducción española, evitamos sustituirla silenciosamente por inglés.
    const title =
      item.attributes.title["es-la"] ??
      item.attributes.title.es ??
      "Título no disponible en español";

    const cover = item.relationships?.find((relation) => relation.type === "cover_art");
    const fileName = cover?.attributes?.fileName;

    return {
      id: item.id,
      title,
      // Las sinopsis también deben proceder de una traducción española.
      description: cleanSynopsisText(
        item.attributes.description?.["es-la"] ??
        item.attributes.description?.es ??
        ""
      ),
      coverUrl: fileName
        ? `https://uploads.mangadex.org/covers/${item.id}/${fileName}.256.jpg`
        : null,
      status: item.attributes.status ?? "unknown",
    };
  });
}


export type MangaDexChapter = {
  id: string;
  chapter: string;
  title: string;
  volume: string;
  pages: number;
  language: string;
};

type FeedResponse = {
  data: Array<{
    id: string;
    attributes: {
      chapter?: string | null;
      title?: string | null;
      volume?: string | null;
      pages: number;
      translatedLanguage: string;
    };
  }>;
  total: number;
};

export async function getMangaChapters(mangaId: string): Promise<MangaDexChapter[]> {
  const params = new URLSearchParams();
  params.set("limit", "100");
  params.set("offset", "0");
  params.append("translatedLanguage[]", "es");
  params.append("contentRating[]", "safe");
  params.append("contentRating[]", "suggestive");
  params.set("order[volume]", "asc");
  params.set("order[chapter]", "asc");

  const response = await fetch(
    `${API_BASE}/manga/${mangaId}/feed?${params.toString()}`,
    { headers: { Accept: "application/json", "User-Agent": "MangaBox/1.0" } }
  );

  if (!response.ok) {
    if (response.status === 429) throw new Error("MangaDex está limitando las consultas. Espera un momento.");
    throw new Error(`No se pudieron cargar los capítulos (código ${response.status}).`);
  }

  const json = (await response.json()) as FeedResponse;
  return json.data.map((item) => ({
    id: item.id,
    chapter: item.attributes.chapter ?? "Sin número",
    title: item.attributes.title ?? "",
    volume: item.attributes.volume ?? "",
    pages: item.attributes.pages,
    language: item.attributes.translatedLanguage,
  }));
}

type AtHomeResponse = {
  baseUrl: string;
  chapter: {
    hash: string;
    data: string[];
    dataSaver: string[];
  };
};

export async function getChapterPages(chapterId: string): Promise<{ id: number; uri: string }[]> {
  const response = await fetch(`${API_BASE}/at-home/server/${chapterId}`, {
    headers: { Accept: "application/json", "User-Agent": "MangaBox/1.0" },
  });

  if (!response.ok) {
    if (response.status === 429) throw new Error("MangaDex está limitando las solicitudes de páginas. Inténtalo más tarde.");
    throw new Error(`No se pudieron cargar las páginas (código ${response.status}).`);
  }

  const json = (await response.json()) as AtHomeResponse;
  const filenames = json.chapter.dataSaver?.length
    ? json.chapter.dataSaver
    : json.chapter.data;

  return filenames.map((filename, index) => ({
    id: index + 1,
    uri: `${json.baseUrl}/data-saver/${json.chapter.hash}/${filename}`,
  }));
}


// Recomendaciones basadas en las obras más seguidas del catálogo público.
export async function getMangaDexRecommendations(): Promise<MangaDexManga[]> {
  return searchManga("");
}
