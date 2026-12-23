export type AdultCatalogFormat = "Manga" | "Manhwa" | "Manhua" | "One-shot" | "Series";
export type AdultCatalogStatus = "En publicación" | "Finalizado" | "Desconocido";

export type AdultCatalogItem = {
  id: string;
  /** Provider identity is explicit for catalogs that share this view; legacy Hitomi rows omit it. */
  provider?: "hitomi" | "tmohentai";
  title: string;
  alternateTitle?: string;
  format: AdultCatalogFormat;
  status: AdultCatalogStatus;
  chapterCount: number;
  description: string;
  tags: string[];
  hitomiTags?: string[];
  year?: number;
  language?: string;
  category?: string;
  source: "Remote";
  coverUrl?: string;
  sourceUrl?: string;
};

/** Normaliza diferencias de mayúsculas, acentos y espacios sin hacer coincidencias aproximadas. */
export function normalizeAdultCatalogTag(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[_\s]+/g, " ").trim().toLocaleLowerCase();
}

/** Modelo de catálogo remoto de Hitomi.la. No contiene obras ficticias. */

export const ADULT_CATALOG_FILTERS = ["Todo", "Manga", "Manhwa", "Manhua", "One-shot", "Series"] as const;
export type AdultCatalogFilter = typeof ADULT_CATALOG_FILTERS[number];

export function filterAdultCatalog(items: AdultCatalogItem[], query: string, category: AdultCatalogFilter, selectedTags: string | string[] = ""): AdultCatalogItem[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const requiredTags = (Array.isArray(selectedTags) ? selectedTags : [selectedTags])
    .map(normalizeAdultCatalogTag).filter(Boolean);
  return items.filter(item => {
    const matchesCategory = category === "Todo" || item.format === category;
    const itemTags = new Set((item.hitomiTags ?? []).map(normalizeAdultCatalogTag));
    const matchesTag = requiredTags.every(tag => itemTags.has(tag));
    const searchable = [item.title, item.alternateTitle ?? "", item.format, item.status, ...item.tags].join(" ").toLocaleLowerCase();
    return matchesCategory && matchesTag && (!normalizedQuery || searchable.includes(normalizedQuery));
  });
}
