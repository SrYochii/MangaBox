/**
 * Adaptador del lector de ZonaTMO para MangaBox.
 *
 * Contrato confirmado en el app.js entregado por el usuario:
 * - API base: https://zonatmo.net/wp-api/api
 * - búsqueda pública de capítulos: GET /chapters/search?q=...&limit=...
 * - las páginas del lector llegan dentro de chapter.images[] con image_url
 * - cada capítulo incluye jit y el CDN se construye como
 *   https://cdn.zonatmo.to/manga/{jit}/{image_url}
 *
 * El bundle no declara un endpoint GET /chapters/{id} para obtener el lector;
 * por eso este módulo no inventa esa ruta. mapZonaTMOReaderPages recibe el
 * objeto de capítulo cuando la respuesta/página ya lo incluye.
 */

export type ZonaTMOApiImage = {
  page_number?: number | string | null;
  image_url?: string | null;
};

export type ZonaTMOApiChapter = {
  id?: number | string;
  _id?: number | string;
  title?: string | null;
  name?: string | null;
  number?: number | string | null;
  chapter_number?: number | string | null;
  jit?: string | null;
  images?: ZonaTMOApiImage[] | null;
  [key: string]: unknown;
};

export type ZonaTMOReaderPage = {
  id: number;
  uri: string;
};

export type ZonaTMOChapterSearchOptions = {
  limit?: number;
  mangaId?: string | number;
  groupId?: string | number;
  signal?: AbortSignal;
};

const API_BASE_URL = "https://zonatmo.net/wp-api/api";
const CDN_BASE_URL = "https://cdn.zonatmo.to";
const REQUEST_TIMEOUT_MS = 15_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function unwrapApiData(value: unknown): unknown {
  let current = value;
  // La API puede envolver la respuesta en { data: ... }.
  for (let depth = 0; depth < 3; depth += 1) {
    const record = asRecord(current);
    if (!record || !("data" in record)) break;
    current = record.data;
  }
  return current;
}

function getSearchItems(value: unknown): ZonaTMOApiChapter[] {
  const unwrapped = unwrapApiData(value);
  if (Array.isArray(unwrapped)) return unwrapped as ZonaTMOApiChapter[];

  const record = asRecord(unwrapped);
  if (!record) return [];

  for (const key of ["items", "results", "chapters"]) {
    if (Array.isArray(record[key])) return record[key] as ZonaTMOApiChapter[];
  }

  return [];
}

/** Busca capítulos usando el endpoint que aparece explícitamente en app.js. */
export async function searchZonaTMOApiChapters(
  query: string,
  options: ZonaTMOChapterSearchOptions = {},
): Promise<ZonaTMOApiChapter[]> {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length < 2) return [];

  const params = new URLSearchParams({
    q: normalizedQuery,
    limit: String(Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)))),
  });
  if (options.mangaId !== undefined && String(options.mangaId).trim()) {
    params.set("manga_id", String(options.mangaId));
  }
  if (options.groupId !== undefined && String(options.groupId).trim()) {
    params.set("group_id", String(options.groupId));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });

  try {
    const response = await fetch(`${API_BASE_URL}/chapters/search?${params.toString()}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-App": "manga",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`ZonaTMO API respondió ${response.status} al buscar capítulos.`);
    }

    const payload: unknown = await response.json();
    return getSearchItems(payload);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("La búsqueda de capítulos en ZonaTMO tardó demasiado o fue cancelada.");
    }
    throw error instanceof Error
      ? error
      : new Error("No se pudieron consultar los capítulos de ZonaTMO.");
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}

/**
 * Convierte el objeto que usa el lector web de ZonaTMO al formato ReaderPage
 * que ya consume MangaBox. Respeta page_number y ordena las páginas.
 */
export function mapZonaTMOReaderPages(
  chapter: ZonaTMOApiChapter,
): ZonaTMOReaderPage[] {
  const jit = String(chapter.jit ?? "").trim().replace(/^\/+|\/+$/g, "");
  const images = Array.isArray(chapter.images) ? chapter.images : [];

  if (!jit) {
    throw new Error("El capítulo de ZonaTMO no incluye el identificador JIT del lector.");
  }
  if (images.length === 0) {
    throw new Error("La respuesta del capítulo no incluye chapter.images[].");
  }

  const pages = images
    .map((image, index) => {
      const imagePath = String(image?.image_url ?? "").trim();
      if (!imagePath) return null;

      const rawPageNumber = Number(image.page_number);
      const pageNumber = Number.isFinite(rawPageNumber) && rawPageNumber > 0
        ? Math.floor(rawPageNumber)
        : index + 1;

      // Si el backend entrega una URL absoluta, se conserva; normalmente
      // entrega el nombre/ruta relativa y se concatena con el CDN y jit.
      const uri = /^https?:\/\//i.test(imagePath)
        ? imagePath
        : `${CDN_BASE_URL}/manga/${jit}/${imagePath.replace(/^\/+/, "")}`;

      return { id: pageNumber, uri };
    })
    .filter((page): page is ZonaTMOReaderPage => page !== null)
    .sort((a, b) => a.id - b.id);

  const uniquePages = new Map<number, ZonaTMOReaderPage>();
  pages.forEach(page => {
    if (!uniquePages.has(page.id)) uniquePages.set(page.id, page);
  });

  if (uniquePages.size === 0) {
    throw new Error("ZonaTMO no entregó direcciones de imágenes válidas para este capítulo.");
  }

  return Array.from(uniquePages.values());
}

/** Extrae el objeto de capítulo de envolturas comunes de la respuesta API. */
export function getZonaTMOApiChapter(value: unknown): ZonaTMOApiChapter | null {
  let current = unwrapApiData(value);
  const record = asRecord(current);
  if (!record) return null;

  if (asRecord(record.chapter)) current = record.chapter;
  else if (asRecord(record.item)) current = record.item;

  const chapter = asRecord(current);
  if (!chapter || !Array.isArray(chapter.images) || !chapter.jit) return null;
  return chapter as ZonaTMOApiChapter;
}

/** Busca el capítulo correspondiente y devuelve páginas solo si la identidad
 * coincide con suficiente certeza. Si la API no devuelve el capítulo completo
 * o no se puede identificar sin ambigüedad, devuelve null para usar el respaldo. */
export async function getZonaTMOApiPagesForChapter(
  chapterId: string,
  chapterNumber: string,
  mangaTitle: string,
  signal?: AbortSignal,
): Promise<ZonaTMOReaderPage[] | null> {
  const normalizedNumber = chapterNumber.trim().replace(/^0+(?=\d)/, "");
  if (!normalizedNumber || !mangaTitle.trim()) return null;

  const results = await searchZonaTMOApiChapters(
    `${mangaTitle} ${chapterNumber}`,
    { limit: 50, signal },
  );
  const normalizedTitle = normalizeComparableText(mangaTitle);

  const match = results.find((candidate) => {
    const candidateId = String(candidate.id ?? candidate._id ?? "").trim();
    if (candidateId && candidateId === chapterId) return true;

    const candidateNumber = String(
      candidate.chapter_number ?? candidate.number ?? "",
    ).trim().replace(/^0+(?=\d)/, "");
    if (!candidateNumber || candidateNumber !== normalizedNumber) return false;

    const mangaRecord = asRecord(candidate.manga) ?? asRecord(candidate.series);
    const candidateMangaTitle = String(
      candidate.manga_title ?? candidate.manga_name ?? candidate.series_title ??
      mangaRecord?.title ?? mangaRecord?.name ?? "",
    );
    return Boolean(candidateMangaTitle) &&
      normalizeComparableText(candidateMangaTitle) === normalizedTitle;
  });

  if (!match) return null;
  const completeChapter = getZonaTMOApiChapter(match);
  if (!completeChapter) return null;
  return mapZonaTMOReaderPages(completeChapter);
}

function normalizeComparableText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
