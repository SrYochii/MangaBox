import { getAppCache, getAppCacheMany, setAppCacheMany } from "../database/db";

export type AniListMangaDetails = {
  title: string;
  description: string;
  genres: string[];
  year: number | null;
  status: string | null;
};

type AniListResponse = {
  data?: {
    Media?: {
      title?: { romaji?: string | null; native?: string | null } | null;
      genres?: string[] | null;
      startDate?: { year?: number | null } | null;
      status?: string | null;
    } | null;
  } | null;
  errors?: Array<{ message?: string; status?: number }>;
};

type CacheState = "complete" | "incomplete" | "not-found";
type CacheEntry = {
  state: CacheState;
  value: AniListMangaDetails | null;
  savedAt: number;
  loadedAt: number;
};
type CacheEnvelope = {
  schema: 1;
  state: CacheState;
  value: AniListMangaDetails | null;
};
type QueueWaiter = {
  resolve: (value: AniListMangaDetails | null) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};
type QueueJob = {
  key: string;
  title: string;
  priority: number;
  order: number;
  waiters: Set<QueueWaiter>;
  controller: AbortController;
  started: boolean;
};
type FetchResult =
  | { kind: "complete"; value: AniListMangaDetails }
  | { kind: "incomplete"; value: AniListMangaDetails }
  | { kind: "not-found" }
  | { kind: "failure"; retryable: boolean; retryAfterMs?: number };

const API_URL = "https://graphql.anilist.co";
const MEMORY_CACHE_MS = 24 * 60 * 60 * 1000;
const COMPLETE_CACHE_MS = 30 * 24 * 60 * 60 * 1000;
const INCOMPLETE_CACHE_MS = 6 * 60 * 60 * 1000;
const NOT_FOUND_CACHE_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 9000;
const MAX_CONCURRENCY = 3;
const MAX_MEMORY_ENTRIES = 1200;
// AniList currently documents a temporary limit of 30 requests per minute.
const MIN_REQUEST_INTERVAL_MS = 2100;
const MAX_RETRIES = 2;

const cache = new Map<string, CacheEntry>();
const jobs = new Map<string, QueueJob>();
const queue: QueueJob[] = [];
let activeRequests = 0;
let nextRequestAt = 0;
let rateLimitUntil = 0;
let queueOrder = 0;
let queueTimer: ReturnType<typeof setTimeout> | null = null;
const pendingCacheWrites = new Map<string, { value: string; savedAt: number }>();
let cacheWriteTimer: ReturnType<typeof setTimeout> | null = null;

export function normalizeAniListTitle(title: string): string {
  return title.trim().normalize("NFKC").toLocaleLowerCase();
}

function cacheKey(normalizedTitle: string): string {
  return `anilist-es-v2:${normalizedTitle}`;
}

function cacheTtl(state: CacheState): number {
  if (state === "complete") return COMPLETE_CACHE_MS;
  return state === "incomplete" ? INCOMPLETE_CACHE_MS : NOT_FOUND_CACHE_MS;
}

function isComplete(value: AniListMangaDetails): boolean {
  return value.genres.length > 0 && value.year !== null && value.status !== null;
}

function parseDetails(value: unknown): AniListMangaDetails | null {
  if (!value || typeof value !== "object") return null;
  const details = value as Partial<AniListMangaDetails>;
  if (typeof details.title !== "string" || !Array.isArray(details.genres)) return null;
  if (details.year !== null && typeof details.year !== "number") return null;
  if (details.status !== null && typeof details.status !== "string") return null;
  return {
    title: details.title,
    description: typeof details.description === "string" ? details.description : "",
    genres: details.genres.filter((genre): genre is string => typeof genre === "string"),
    year: details.year ?? null,
    status: details.status ?? null,
  };
}

function decodeCache(rawValue: string, savedAt: number): CacheEntry | null {
  try {
    const parsed: unknown = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Partial<CacheEnvelope>;

    if (record.schema === 1 && record.state === "not-found") {
      return { state: "not-found", value: null, savedAt, loadedAt: Date.now() };
    }
    if (record.schema === 1 && (record.state === "complete" || record.state === "incomplete")) {
      const value = parseDetails(record.value);
      if (!value) return null;
      return {
        state: record.state,
        value,
        savedAt,
        loadedAt: Date.now(),
      };
    }

    // Keep reusing the AniList records written by earlier app versions.
    const legacyValue = parseDetails(parsed);
    if (!legacyValue) return null;
    return {
      state: isComplete(legacyValue) ? "complete" : "incomplete",
      value: legacyValue,
      savedAt,
      loadedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

function isPersistentEntryFresh(entry: CacheEntry): boolean {
  return Date.now() - entry.savedAt < cacheTtl(entry.state);
}

function readFreshMemory(key: string): CacheEntry | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.loadedAt >= MEMORY_CACHE_MS || !isPersistentEntryFresh(entry)) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function valueFromEntry(entry: CacheEntry): AniListMangaDetails | null {
  return entry.state === "not-found" ? null : entry.value;
}

function rememberEntry(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, { ...entry, loadedAt: Date.now() });
  while (cache.size > MAX_MEMORY_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
}

async function readPersistentEntry(key: string): Promise<CacheEntry | null> {
  const stored = await getAppCache(cacheKey(key)).catch(() => null);
  if (!stored) return null;
  const entry = decodeCache(stored.value, stored.savedAt);
  if (!entry || !isPersistentEntryFresh(entry)) return null;
  rememberEntry(key, entry);
  return entry;
}

/** Loads all cached title records with one bounded set of SQLite queries. */
export async function getCachedAniListMangaDetails(
  titles: string[],
): Promise<Map<string, AniListMangaDetails | null>> {
  const normalizedTitles = Array.from(new Set(titles.map(normalizeAniListTitle).filter(Boolean)));
  const result = new Map<string, AniListMangaDetails | null>();
  const missingFromMemory: string[] = [];

  for (const title of normalizedTitles) {
    const entry = readFreshMemory(title);
    if (entry) result.set(title, valueFromEntry(entry));
    else missingFromMemory.push(title);
  }

  if (missingFromMemory.length === 0) return result;
  const keys = missingFromMemory.map(cacheKey);
  const storedRows = await getAppCacheMany(keys).catch(() => new Map());
  for (const title of missingFromMemory) {
    const stored = storedRows.get(cacheKey(title));
    if (!stored) continue;
    const entry = decodeCache(stored.value, stored.savedAt);
    if (!entry || !isPersistentEntryFresh(entry)) continue;
    rememberEntry(title, entry);
    result.set(title, valueFromEntry(entry));
  }
  return result;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMs(response: Response): number {
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  }
  const resetAt = Number(response.headers.get("X-RateLimit-Reset"));
  if (Number.isFinite(resetAt) && resetAt > 0) return Math.max(0, resetAt * 1000 - Date.now());
  return 60_000;
}

async function fetchAniListDetails(title: string, jobSignal: AbortSignal): Promise<FetchResult> {
  const controller = new AbortController();
  const abortRequest = () => controller.abort();
  jobSignal.addEventListener("abort", abortRequest, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: `query ($search: String) { Media(search: $search, type: MANGA) { title { romaji native } genres startDate { year } status } }`,
        variables: { search: title },
      }),
      signal: controller.signal,
    });

    if (response.status === 429) return { kind: "failure", retryable: true, retryAfterMs: retryAfterMs(response) };
    if (!response.ok) {
      return { kind: "failure", retryable: response.status === 408 || response.status >= 500 };
    }

    let json: AniListResponse;
    try {
      json = await response.json() as AniListResponse;
    } catch {
      return { kind: "failure", retryable: true };
    }
    const rateLimitError = json.errors?.find(error => error.status === 429 || /too many requests/i.test(error.message ?? ""));
    if (rateLimitError) {
      return { kind: "failure", retryable: true, retryAfterMs: 60_000 };
    }
    if (json.errors?.length) return { kind: "failure", retryable: false };

    const media = json.data?.Media;
    if (media === null) return { kind: "not-found" };
    if (!media) return { kind: "failure", retryable: true };

    const value: AniListMangaDetails = {
      title: media.title?.romaji || media.title?.native || "",
      // AniList does not guarantee Spanish descriptions, so synopsis is intentionally unused.
      description: "",
      genres: Array.isArray(media.genres) ? media.genres.filter(Boolean).slice(0, 8) : [],
      year: typeof media.startDate?.year === "number" ? media.startDate.year : null,
      status: typeof media.status === "string" ? media.status : null,
    };
    return { kind: isComplete(value) ? "complete" : "incomplete", value };
  } catch {
    return { kind: "failure", retryable: !jobSignal.aborted };
  } finally {
    clearTimeout(timeout);
    jobSignal.removeEventListener("abort", abortRequest);
  }
}

async function flushCacheWrites(): Promise<void> {
  cacheWriteTimer = null;
  if (pendingCacheWrites.size === 0) return;
  const entries = Array.from(pendingCacheWrites.entries());
  pendingCacheWrites.clear();
  try {
    await setAppCacheMany(entries.map(([key, row]) => ({ key, ...row })));
  } catch (error) {
    console.warn("No se pudo guardar la caché de AniList:", error);
  }
  if (pendingCacheWrites.size > 0 && !cacheWriteTimer) {
    cacheWriteTimer = setTimeout(() => { void flushCacheWrites(); }, 50);
  }
}

function persistEntry(title: string, state: CacheState, value: AniListMangaDetails | null): void {
  const savedAt = Date.now();
  const entry: CacheEntry = { state, value, savedAt, loadedAt: savedAt };
  rememberEntry(title, entry);
  const envelope: CacheEnvelope = { schema: 1, state, value };
  pendingCacheWrites.set(cacheKey(title), { value: JSON.stringify(envelope), savedAt });
  if (!cacheWriteTimer) cacheWriteTimer = setTimeout(() => { void flushCacheWrites(); }, 50);
}

function resolveWaiter(job: QueueJob, waiter: QueueWaiter, value: AniListMangaDetails | null): void {
  if (!job.waiters.delete(waiter)) return;
  if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
  waiter.resolve(value);
}

function removeUnobservedJob(job: QueueJob): void {
  if (job.waiters.size > 0) return;
  if (jobs.get(job.key) === job) jobs.delete(job.key);
  if (!job.started) {
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
  }
  job.controller.abort();
  pumpQueue();
}

function attachWaiter(
  job: QueueJob,
  signal: AbortSignal | undefined,
): Promise<AniListMangaDetails | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const waiter: QueueWaiter = { resolve, signal };
    waiter.onAbort = () => {
      resolveWaiter(job, waiter, null);
      removeUnobservedJob(job);
    };
    job.waiters.add(waiter);
    signal?.addEventListener("abort", waiter.onAbort, { once: true });
  });
}

async function runJob(job: QueueJob): Promise<void> {
  let finalValue: AniListMangaDetails | null = null;
  let cacheState: CacheState | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES && !job.controller.signal.aborted; attempt++) {
    const result = await fetchAniListDetails(job.title, job.controller.signal);
    if (job.controller.signal.aborted) break;
    if (result.kind === "complete" || result.kind === "incomplete") {
      finalValue = result.value;
      cacheState = result.kind;
      break;
    }
    if (result.kind === "not-found") {
      cacheState = "not-found";
      break;
    }
    if (!result.retryable || attempt >= MAX_RETRIES) break;

    let delayMs: number;
    if (result.retryAfterMs !== undefined) {
      rateLimitUntil = Math.max(rateLimitUntil, Date.now() + result.retryAfterMs);
      delayMs = Math.max(0, rateLimitUntil - Date.now());
    } else {
      const exponential = Math.min(8000, 700 * (2 ** attempt));
      delayMs = exponential + Math.random() * exponential * 0.35;
    }
    if (!await abortableDelay(delayMs, job.controller.signal)) break;
  }

  if (cacheState) persistEntry(job.key, cacheState, finalValue);
  for (const waiter of Array.from(job.waiters)) resolveWaiter(job, waiter, finalValue);
}

function pumpQueue(): void {
  if (queueTimer || queue.length === 0 || activeRequests >= MAX_CONCURRENCY) return;
  const now = Date.now();
  const nextAt = Math.max(nextRequestAt, rateLimitUntil);
  if (nextAt > now) {
    queueTimer = setTimeout(() => {
      queueTimer = null;
      pumpQueue();
    }, nextAt - now);
    return;
  }

  queue.sort((left, right) => right.priority - left.priority || left.order - right.order);
  const job = queue.shift();
  if (!job) return;
  if (job.waiters.size === 0 || job.controller.signal.aborted) {
    removeUnobservedJob(job);
    return;
  }

  job.started = true;
  activeRequests += 1;
  nextRequestAt = Date.now() + MIN_REQUEST_INTERVAL_MS;
  void runJob(job).catch(error => {
    console.warn("No se pudo completar la solicitud de AniList:", error);
  }).finally(() => {
    for (const waiter of Array.from(job.waiters)) resolveWaiter(job, waiter, null);
    if (jobs.get(job.key) === job) jobs.delete(job.key);
    activeRequests = Math.max(0, activeRequests - 1);
    pumpQueue();
  });

  if (activeRequests < MAX_CONCURRENCY && queue.length > 0) pumpQueue();
}

export type AniListRequestOptions = {
  priority?: number;
  signal?: AbortSignal;
  /** True when the caller already checked the persistent cache in a batch. */
  cacheChecked?: boolean;
};

export async function getAniListMangaDetails(
  title: string,
  options: AniListRequestOptions = {},
): Promise<AniListMangaDetails | null> {
  const query = title.trim();
  const key = normalizeAniListTitle(query);
  if (!key || options.signal?.aborted) return null;

  const memory = readFreshMemory(key);
  if (memory) return valueFromEntry(memory);

  const existing = jobs.get(key);
  if (existing) {
    existing.priority = Math.max(existing.priority, options.priority ?? 0);
    return attachWaiter(existing, options.signal);
  }

  if (!options.cacheChecked) {
    const persistent = await readPersistentEntry(key);
    if (options.signal?.aborted) return null;
    if (persistent) return valueFromEntry(persistent);
  }

  const pendingJob = jobs.get(key);
  if (pendingJob) {
    pendingJob.priority = Math.max(pendingJob.priority, options.priority ?? 0);
    return attachWaiter(pendingJob, options.signal);
  }

  const job: QueueJob = {
    key,
    title: query,
    priority: options.priority ?? 0,
    order: queueOrder++,
    waiters: new Set(),
    controller: new AbortController(),
    started: false,
  };
  jobs.set(key, job);
  const promise = attachWaiter(job, options.signal);
  queue.push(job);
  pumpQueue();
  return promise;
}
