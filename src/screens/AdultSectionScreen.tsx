import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, ScrollView, Pressable, StyleSheet, Modal, Alert, ActivityIndicator, Animated, Easing, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { COLORS } from "../theme";
import { getResponsiveScale, scaledSize } from "../utils/responsive";
import Flame from "lucide-react-native/icons/flame";
import Search from "lucide-react-native/icons/search";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import BookOpen from "lucide-react-native/icons/book-open";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import Heart from "lucide-react-native/icons/heart";
import Clock from "lucide-react-native/icons/clock";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal";
import X from "lucide-react-native/icons/x";
import Download from "lucide-react-native/icons/download";
import Check from "lucide-react-native/icons/check";
import { cancelChapterDownload, downloadChapterPages, getDownloadedChapterPages, deleteDownloadedChapter, OfflineDownloadCancelledError, type DownloadProgress } from "../services/offlineDownloads";
import ReaderScreen from "./ReaderScreen";
import { getAdultCatalogItemsByIds } from "../database/db";
import { ADULT_CATALOG_FILTERS, filterAdultCatalog, normalizeAdultCatalogTag, type AdultCatalogItem, type AdultCatalogFilter } from "../services/adultCatalog";
import { getTmoHentaiCatalogPage, getTmoHentaiDetails, getTmoHentaiPages, getTmoHentaiTagIndex, getTmoHentaiStoredCatalogPage, getTmoHentaiStoredGenres, TMOHENTAI_REFERER, type TmoCatalogSort } from "../services/tmoHentai";
import { adultCatalogProvider, isAdultCatalogSourceConfigured, type AdultChapter, type AdultReaderPage, type AdultCatalogSort } from "../services/adultCatalogProvider";
import { getAdultFavoriteIds, getAdultHistory, toggleAdultFavorite, recordAdultChapter, clearAdultHistory, type AdultHistoryEntry } from "../services/adultLibrary";

const ADULT_ITEMS_PER_PAGE = 26;
const HITOMI_TAG_DISCOVERY_PAGES_PER_BATCH = 20;
// TMO does not expose tag search; each candidate requires a source ficha request.
// Keep its automatic batch small and let the user continue when more results are needed.
const TMO_TAG_DISCOVERY_PAGES_PER_BATCH = 2;

function hitomiTagQuery(tag: string): string {
  const match = tag.trim().match(/^([♀♂])\s*(.+)$/u);
  if (!match) return `tag:${tag.trim()}`;
  return `${match[1] === "♀" ? "female" : "male"}:${match[2].trim()}`;
}

function combineCatalogSources(hitomiItems: AdultCatalogItem[], tmoItems: AdultCatalogItem[]): AdultCatalogItem[] {
  const combined: AdultCatalogItem[] = [];
  const count = Math.max(hitomiItems.length, tmoItems.length);
  for (let index = 0; index < count; index++) {
    if (hitomiItems[index]) combined.push(hitomiItems[index]);
    if (tmoItems[index]) combined.push(tmoItems[index]);
  }
  return combined;
}

type CatalogCardProps = {
  item: AdultCatalogItem;
  coverHeight: number;
  cardWidth: number;
  onOpen: (item: AdultCatalogItem) => void;
  isFavorite: boolean;
  onToggleFavorite: (item: AdultCatalogItem) => void;
};

const CatalogCard = React.memo(function CatalogCard({ item, coverHeight, cardWidth, onOpen, isFavorite, onToggleFavorite }: CatalogCardProps) {
  const initial = item.title.slice(0, 2).toUpperCase();
  const [coverAttempt, setCoverAttempt] = useState(0);
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => { setCoverAttempt(0); setCoverFailed(false); }, [item.coverUrl]);
  return (
    <View style={[styles.card, { width: cardWidth }]}>
      <View style={[styles.cover, { height: coverHeight }]}>
        <Pressable style={styles.coverOpen} onPress={() => onOpen(item)} accessibilityRole="button" accessibilityLabel={`Ver ficha de ${item.title}`}>
          {item.coverUrl && !coverFailed
            ? <Image
                key={`${item.coverUrl}-${coverAttempt}`}
                source={{ uri: item.coverUrl, cacheKey: `${item.provider ?? "hitomi"}-cover-${item.id}-v3`, headers: { Referer: item.provider === "tmohentai" ? TMOHENTAI_REFERER : "https://hitomi.la/" } }}
                style={styles.coverImage}
                contentFit="cover"
                cachePolicy="disk"
                onError={() => {
                  if (coverAttempt < 1) setCoverAttempt(attempt => attempt + 1);
                  else setCoverFailed(true);
                }}
              />
            : <View style={styles.coverPattern}><Text style={styles.coverNumber}>{initial}</Text></View>}
          <View style={styles.demoBadge}><Text style={styles.demoBadgeText}>{item.provider === "tmohentai" ? "TMOHENTAI" : "HITOMI"}</Text></View>
        </Pressable>
        <Pressable style={styles.cardFavorite} onPress={() => onToggleFavorite(item)} hitSlop={8} accessibilityRole="button" accessibilityLabel={isFavorite ? "Quitar de favoritos" : "Añadir a favoritos"}>
          <Heart size={17} color={isFavorite ? COLORS.primary : COLORS.textSecondary} fill={isFavorite ? COLORS.primary : "transparent"} />
        </Pressable>
      </View>
      <Pressable onPress={() => onOpen(item)} accessibilityRole="button"><Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text></Pressable>
      <Text style={styles.cardMeta}>{item.provider === "tmohentai" ? `${item.format} · TMOHentai` : `${item.format} · ${item.chapterCount} ${item.chapterCount === 1 ? "galería" : "galerías"}`}</Text>
    </View>
  );
});

type AdultSectionScreenProps = { onReaderVisibilityChange?: (visible: boolean) => void; onDownloadsChanged?: () => void; };

export default function AdultSectionScreen({ onReaderVisibilityChange, onDownloadsChanged }: AdultSectionScreenProps) {
  const { width: windowWidth } = useWindowDimensions();
  const uiScale = getResponsiveScale(windowWidth);
  const catalogColumns = windowWidth >= 720 ? 3 : 2;
  const catalogCardWidth = (windowWidth - 36 - (catalogColumns - 1) * 12) / catalogColumns;
  const catalogCoverHeight = Math.max(188, Math.min(252, catalogCardWidth * 1.32));
  const [query, setQuery] = useState("");
  const [catalogProviderFilter, setCatalogProviderFilter] = useState<"all" | "hitomi" | "tmohentai">("all");
  const [searchFocused, setSearchFocused] = useState(false);
  const [catalogSort, setCatalogSort] = useState<AdultCatalogSort>("spanish");
  const [category, setCategory] = useState<AdultCatalogFilter>("Todo");
  const [selectedHitomiTags, setSelectedHitomiTags] = useState<string[]>([]);
  const [filtersVisible, setFiltersVisible] = useState(false);
  const [isPageAdvanceLoading, setIsPageAdvanceLoading] = useState(false);
  const [selectedItem, setSelectedItem] = useState<AdultCatalogItem | null>(null);
  const [libraryMode, setLibraryMode] = useState<"catalog" | "favorites" | "history">("catalog");
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [history, setHistory] = useState<AdultHistoryEntry[]>([]);
  const [catalogItems, setCatalogItems] = useState<AdultCatalogItem[]>([]);
  const [tmoItems, setTmoItems] = useState<AdultCatalogItem[]>([]);
  const [tmoPageItems, setTmoPageItems] = useState<AdultCatalogItem[]>([]);
  const [tmoLoading, setTmoLoading] = useState(false);
  const [tmoLoadingMore, setTmoLoadingMore] = useState(false);
  const [tmoError, setTmoError] = useState<string | null>(null);
  const [tmoPage, setTmoPage] = useState(1);
  const [tmoHasMore, setTmoHasMore] = useState(false);
  const [tmoSort, setTmoSort] = useState<TmoCatalogSort>("latest");
  const [tmoTagsLoading, setTmoTagsLoading] = useState(false);
  const [persistedTmoGenres, setPersistedTmoGenres] = useState<string[]>([]);
  const [tmoTagSearch, setTmoTagSearch] = useState("");
  const [selectedTmoTags, setSelectedTmoTags] = useState<string[]>([]);
  const [tagDiscoveryContinueToken, setTagDiscoveryContinueToken] = useState(0);
  const [catalogSource, setCatalogSource] = useState<"remote" | "cached">("remote");
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogLoadingMore, setCatalogLoadingMore] = useState(false);
  const [catalogHasMore, setCatalogHasMore] = useState(false);
  const [catalogPage, setCatalogPage] = useState(1);
  const [displayPage, setDisplayPage] = useState(1);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [chapterItems, setChapterItems] = useState<AdultChapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);
  const [readerState, setReaderState] = useState<{ item: AdultCatalogItem; chapter: AdultChapter; pages: AdultReaderPage[] } | null>(null);
  const [downloadingAdultChapter, setDownloadingAdultChapter] = useState<string | null>(null);
  const [adultDownloadProgress, setAdultDownloadProgress] = useState<DownloadProgress | null>(null);
  useEffect(() => { onReaderVisibilityChange?.(!!readerState); }, [readerState, onReaderVisibilityChange]);
  const catalogControllers = useRef<Set<AbortController>>(new Set());
  const tmoControllers = useRef<Set<AbortController>>(new Set());
  const tmoLoadSequenceRef = useRef(0);
  const favoriteActions = useRef<Set<string>>(new Set());
  const openingChapter = useRef(false);
  const selectedTmoTagsRef = useRef<string[]>([]);
  selectedTmoTagsRef.current = selectedTmoTags;
  const catalogFilterRef = useRef({ category, selectedHitomiTags });
  catalogFilterRef.current = { category, selectedHitomiTags };
  const preloadingPageRef = useRef<number | null>(null);
  const tmoPreloadingPageRef = useRef<number | null>(null);
  const hitomiTagDiscoveryCountRef = useRef(0);
  const tmoAutoFetchCountRef = useRef(0);
  const tmoTagAttemptsRef = useRef(new Set<string>());
  const hitomiSearchQuery = selectedHitomiTags.length ? hitomiTagQuery(selectedHitomiTags[0]) : query;
  const hasSelectedTmoTags = selectedTmoTags.length > 0;
  const refreshRotation = useRef(new Animated.Value(0)).current;
  const selectedSourceLoading = (catalogProviderFilter !== "tmohentai" && catalogLoading) || (catalogProviderFilter !== "hitomi" && tmoLoading);
  useEffect(() => {
    if (!selectedSourceLoading) { refreshRotation.stopAnimation(); refreshRotation.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(refreshRotation, { toValue: 1, duration: 850, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [selectedSourceLoading, refreshRotation]);

  const loadCatalog = useCallback(async (forceRefresh = false, searchQuery = hitomiSearchQuery, sort = catalogSort, page = 1, append = false, signal?: AbortSignal): Promise<boolean> => {
    if (page === 1) {
      setCatalogLoading(true);
      setDisplayPage(1);
    }
    else setCatalogLoadingMore(true);
    try {
      const result = await adultCatalogProvider.getCatalog(searchQuery, forceRefresh, sort, page, signal);
      if (signal?.aborted) return false;
      setCatalogItems(current => {
        const preserveCachedMatches = !searchQuery.trim() &&
          (catalogFilterRef.current.category !== "Todo" || catalogFilterRef.current.selectedHitomiTags.length > 0);
        if (!append && !preserveCachedMatches) return result.items;
        const combined = new Map(current.map(item => [item.id, item]));
        result.items.forEach(item => combined.set(item.id, item));
        return [...combined.values()];
      });
      if (!append || result.items.length > 0) setCatalogPage(page);
      setCatalogHasMore(append && result.error && result.items.length === 0 ? true : result.hasMore);
      setCatalogSource(result.source);
      setCatalogError(result.error ?? null);
      return !append || result.items.length > 0;
    } catch (error) {
      if (signal?.aborted) return false;
      if (!append) setCatalogItems([]);
      setCatalogSource("remote");
      setCatalogError(error instanceof Error ? error.message : "No se pudo cargar el catálogo");
      return false;
    } finally {
      if (!signal?.aborted) {
        if (page === 1) setCatalogLoading(false);
        else setCatalogLoadingMore(false);
      } else if (page > 1) setCatalogLoadingMore(false);
    }
  }, [hitomiSearchQuery, catalogSort]);
  const loadTmoPage = useCallback(async (searchQuery: string, page = 1, append = false, sort = tmoSort, signal?: AbortSignal, forceRefresh = false): Promise<boolean> => {
    const requestId = ++tmoLoadSequenceRef.current;
    const ownedController = signal ? null : new AbortController();
    const requestSignal = signal ?? ownedController?.signal;
    if (ownedController) tmoControllers.current.add(ownedController);
    let hasStoredPage = false;
    try {
      // SQLite conserva las páginas entre cierres de la app. Pintamos primero
      // el contenido local y después lo actualizamos desde TMOHentai.
      const stored = await getTmoHentaiStoredCatalogPage(searchQuery, sort, page).catch(() => null);
      if (requestSignal?.aborted || requestId !== tmoLoadSequenceRef.current) return false;
      if (stored?.items?.length) {
        hasStoredPage = true;
        setTmoItems(current => {
          const merged = new Map((append ? current : []).map(item => [item.id, item]));
          stored.items.forEach(item => merged.set(item.id, item as AdultCatalogItem));
          return [...merged.values()];
        });
        setTmoPageItems(stored.items as AdultCatalogItem[]);
        setTmoPage(stored.page);
        setTmoHasMore(stored.hasMore);
        const storedIsFresh = Date.now() - stored.updatedAt < 6 * 60 * 60 * 1000;
        if (storedIsFresh && !forceRefresh) {
          if (ownedController) tmoControllers.current.delete(ownedController);
          if (requestId === tmoLoadSequenceRef.current) {
            if (append) setTmoLoadingMore(false); else setTmoLoading(false);
          }
          return stored.items.length > 0;
        }
      }
    } catch { /* El almacenamiento local no debe bloquear la red. */ }
    if (append) { if (!hasStoredPage) setTmoLoadingMore(true); }
    else { if (!hasStoredPage) setTmoLoading(true); setDisplayPage(1); if (!hasStoredPage) setTmoPageItems([]); }
    setTmoError(null);
    try {
      const result = await getTmoHentaiCatalogPage(searchQuery, sort, page, requestSignal);
      if (requestSignal?.aborted || requestId !== tmoLoadSequenceRef.current) return false;
      setTmoItems(current => {
        const merged = new Map((append ? current : []).map(item => [item.id, item]));
        result.items.forEach(item => merged.set(item.id, item));
        return [...merged.values()];
      });
      setTmoPageItems(result.items);
      setTmoPage(result.page);
      setTmoHasMore(result.hasMore);
      return result.items.length > 0;
    } catch (error) {
      if (requestSignal?.aborted || requestId !== tmoLoadSequenceRef.current) return false;
      setTmoError(error instanceof Error ? error.message : "No se pudo consultar TMOHentai.");
      if (!append && !hasStoredPage) setTmoItems([]);
      setTmoHasMore(append || hasStoredPage);
      return false;
    } finally {
      if (ownedController) tmoControllers.current.delete(ownedController);
      if (requestId === tmoLoadSequenceRef.current) {
        if (append) setTmoLoadingMore(false);
        else setTmoLoading(false);
      }
    }
  }, [tmoSort]);
  const toggleTmoTag = useCallback((tag: string) => {
    const current = selectedTmoTagsRef.current;
    const next = current.includes(tag) ? current.filter(value => value !== tag) : [...current, tag];
    selectedTmoTagsRef.current = next;
    setSelectedTmoTags(next);
    if (current.length === 0 && next.length > 0 && libraryMode === "catalog" && catalogProviderFilter !== "hitomi" && tmoPage > 1) {
      tmoLoadSequenceRef.current += 1;
      for (const pending of tmoControllers.current) pending.abort();
      tmoControllers.current.clear();
      setTmoLoading(false);
      setTmoLoadingMore(false);
      tmoTagAttemptsRef.current.clear();
      setTmoItems([]);
      setTmoPageItems([]);
      setTmoPage(1);
      setTmoHasMore(false);
      setDisplayPage(1);
      void loadTmoPage(query, 1, false, tmoSort);
    }
  }, [libraryMode, catalogProviderFilter, tmoPage, query, tmoSort, loadTmoPage]);
  const clearTmoTags = useCallback(() => {
    selectedTmoTagsRef.current = [];
    setSelectedTmoTags([]);
  }, []);
  const refreshLibrary = useCallback(async () => {
    try {
      const [favorites, historyItems] = await Promise.all([getAdultFavoriteIds(), getAdultHistory()]);
      setFavoriteIds(favorites);
      setHistory(historyItems);
    } catch (error) {
      console.warn("No se pudo cargar la biblioteca +18:", error);
    }
  }, []);

  useEffect(() => { void refreshLibrary(); }, [refreshLibrary]);
  useEffect(() => {
    let active = true;
    void getTmoHentaiStoredGenres().then(tags => { if (active && tags.length) setPersistedTmoGenres(tags); })
      .catch(error => console.warn("No se pudieron leer los géneros guardados de TMOHentai:", error));
    return () => { active = false; };
  }, []);
  useEffect(() => { setDisplayPage(1); }, [category, selectedHitomiTags.join("|"), selectedTmoTags.join("|")]);
  useEffect(() => {
    if (selectedItem || catalogProviderFilter === "hitomi" || (!filtersVisible && !hasSelectedTmoTags) || !tmoPageItems.length) return;
    let active = true;
    let completed = false;
    const controller = new AbortController();
    const unindexedItems = tmoPageItems.filter(item =>
      !tmoTagAttemptsRef.current.has(item.id) &&
      !(item.tags?.length),
    );
    if (!unindexedItems.length) return;
    unindexedItems.forEach(item => tmoTagAttemptsRef.current.add(item.id));
    setTmoTagsLoading(true);
    void getTmoHentaiTagIndex(unindexedItems, controller.signal).then(result => {
      if (!active) return;
      completed = true;
      const { tagsByItem, error } = result;
      setTmoItems(current => current.map(item => Object.prototype.hasOwnProperty.call(tagsByItem, item.id) ? { ...item, tags: tagsByItem[item.id] } : item));
      setTmoPageItems(current => current.map(item => Object.prototype.hasOwnProperty.call(tagsByItem, item.id) ? { ...item, tags: tagsByItem[item.id] } : item));
      const discoveredTags = Object.values(tagsByItem).flat();
      if (discoveredTags.length) setPersistedTmoGenres(current => [...new Map([...current, ...discoveredTags].map(tag => [normalizeAdultCatalogTag(tag), tag])).values()]);
      if (error) setTmoError(error);
    }).catch(error => {
      if (active && !controller.signal.aborted) {
        setTmoError(error instanceof Error ? error.message : "No se pudieron verificar las etiquetas de TMOHentai.");
        console.warn("No se pudieron consultar etiquetas de TMOHentai:", error);
      }
    }).finally(() => { if (active) setTmoTagsLoading(false); });
    return () => {
      active = false;
      controller.abort();
      if (!completed) unindexedItems.forEach(item => tmoTagAttemptsRef.current.delete(item.id));
      setTmoTagsLoading(false);
    };
  }, [filtersVisible, hasSelectedTmoTags, selectedItem, catalogProviderFilter, tmoPageItems]);

  useEffect(() => {
    if (libraryMode !== "catalog" || query.trim() || (category === "Todo" && selectedHitomiTags.length === 0)) return;
    let active = true;
    setCatalogPage(1);
    setDisplayPage(1);
    void adultCatalogProvider.getCachedItemsForFilters(catalogSort, category, selectedHitomiTags[0] ?? "")
      .then(items => {
        if (!active || !items) return;
        setCatalogItems(current => {
          const combined = new Map(current.map(item => [item.id, item]));
          items.forEach(item => combined.set(item.id, item));
          return [...combined.values()];
        });
        if (items.length >= 2000) setCatalogHasMore(true);
      });
    return () => { active = false; };
  }, [libraryMode, query, category, selectedHitomiTags, catalogSort]);

  useEffect(() => {
    if (libraryMode === "catalog") return;
    const ids = libraryMode === "favorites" ? favoriteIds : history.map(entry => entry.item_id);
    let active = true;
    if (!ids.length) {
      setCatalogItems([]);
      return;
    }
    void getAdultCatalogItemsByIds(ids)
      .then(items => { if (active) setCatalogItems(items as AdultCatalogItem[]); })
      .catch(error => console.warn("No se pudo recuperar el catálogo local de Zona H:", error));
    return () => { active = false; };
  }, [libraryMode, favoriteIds, history]);

  useEffect(() => {
    if (libraryMode !== "catalog" || catalogProviderFilter === "tmohentai") return;
    const controller = new AbortController();
    catalogControllers.current.add(controller);
    setCatalogItems([]);
    setCatalogError(null);
    setCatalogLoading(true);
    setCatalogPage(1);
    setDisplayPage(1);
    setCatalogHasMore(false);
    const timer = setTimeout(() => {
      void (async () => {
        const cached = await adultCatalogProvider.getCachedCatalog(hitomiSearchQuery, catalogSort, 1);
        if (controller.signal.aborted) return;
        if (cached) {
          setCatalogItems(cached.items);
          setCatalogHasMore(cached.hasMore);
          setCatalogSource("cached");
          setCatalogError(null);
          setCatalogPage(1);
          // La lista queda disponible mientras una caché antigua se actualiza.
          setCatalogLoading(!cached.isFresh);
        }
        await loadCatalog(!!cached && !cached.isFresh, hitomiSearchQuery, catalogSort, 1, false, controller.signal);
      })().finally(() => {
        catalogControllers.current.delete(controller);
      });
    }, query.trim() && selectedHitomiTags.length === 0 ? 550 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      catalogControllers.current.delete(controller);
      for (const activeController of catalogControllers.current) activeController.abort();
      catalogControllers.current.clear();
    };
  }, [hitomiSearchQuery, catalogSort, libraryMode, catalogProviderFilter, loadCatalog]);

  useEffect(() => {
    if (libraryMode !== "catalog" || catalogProviderFilter === "hitomi") return;
    const controller = new AbortController();
    tmoControllers.current.add(controller);
    tmoTagAttemptsRef.current.clear();
    setTmoItems([]);
    setTmoPageItems([]);
    setTmoPage(1);
    setDisplayPage(1);
    setTmoHasMore(false);
    const timer = setTimeout(() => { void loadTmoPage(query, 1, false, tmoSort, controller.signal).finally(() => tmoControllers.current.delete(controller)); }, query.trim() ? 450 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      tmoControllers.current.delete(controller);
      tmoLoadSequenceRef.current += 1;
      for (const pending of tmoControllers.current) pending.abort();
      tmoControllers.current.clear();
      setTmoLoading(false);
      setTmoLoadingMore(false);
      tmoPreloadingPageRef.current = null;
    };
  }, [libraryMode, catalogProviderFilter, query, tmoSort, loadTmoPage]);

  // Precarga una página en segundo plano sin mostrar animación ni cancelar
  // la petición cuando el usuario cambia de página.
  useEffect(() => {
    if (libraryMode !== "catalog" || catalogProviderFilter === "tmohentai" || query.trim() || selectedHitomiTags.length > 0 || catalogLoading || !catalogHasMore) return;
    if (displayPage !== catalogPage) return;
    const targetPage = catalogPage + 1;
    if (preloadingPageRef.current === targetPage) return;
    preloadingPageRef.current = targetPage;
    const controller = new AbortController();
    catalogControllers.current.add(controller);
    void loadCatalog(false, hitomiSearchQuery, catalogSort, targetPage, true, controller.signal)
      .finally(() => {
        catalogControllers.current.delete(controller);
        if (preloadingPageRef.current === targetPage) preloadingPageRef.current = null;
      });
  }, [libraryMode, catalogProviderFilter, query, selectedHitomiTags.length, catalogLoading, catalogHasMore, displayPage, catalogPage, catalogSort, hitomiSearchQuery, loadCatalog]);

  const filteredItems = useMemo(() => {
    // Hitomi ya devuelve coincidencias reales del índice remoto; no volver a
    // filtrarlas como una subcadena local (eso descartaba búsquedas AND/tags).
    const sourceItems = libraryMode === "catalog"
      ? catalogProviderFilter === "hitomi" ? catalogItems : catalogProviderFilter === "tmohentai" ? tmoItems : combineCatalogSources(catalogItems, tmoItems)
      : catalogItems;
    const base = sourceItems.filter(item => (item.provider as string | undefined) !== "novelcool")
      .flatMap(item => filterAdultCatalog(
        [item],
        libraryMode === "catalog"
          ? (selectedHitomiTags.length > 0 && item.provider !== "tmohentai" ? query : "")
          : query,
        category,
        item.provider === "hitomi" || !item.provider ? selectedHitomiTags : [],
      ))
      .filter(item => {
        if (libraryMode !== "catalog" || item.provider !== "tmohentai" || selectedTmoTags.length === 0) return true;
        const itemTags = new Set((item.tags ?? []).map(normalizeAdultCatalogTag));
        return selectedTmoTags.every(tag => itemTags.has(normalizeAdultCatalogTag(tag)));
      });
    if (libraryMode === "favorites") return base.filter(item => favoriteIds.includes(item.id));
    if (libraryMode === "history") {
      const historyIds = new Set(history.map(entry => entry.item_id));
      return base.filter(item => historyIds.has(item.id)).sort((a, b) => history.findIndex(entry => entry.item_id === a.id) - history.findIndex(entry => entry.item_id === b.id));
    }
    return base;
  }, [catalogItems, tmoItems, catalogProviderFilter, query, category, selectedHitomiTags, selectedTmoTags, libraryMode, favoriteIds, history]);

  const totalDisplayPages = Math.max(1, Math.ceil(filteredItems.length / ADULT_ITEMS_PER_PAGE));
  const safeDisplayPage = Math.min(displayPage, totalDisplayPages);
  const paginatedItems = filteredItems.slice((safeDisplayPage - 1) * ADULT_ITEMS_PER_PAGE, safeDisplayPage * ADULT_ITEMS_PER_PAGE);
  const hitomiInSelection = catalogProviderFilter !== "tmohentai";
  const tmoInSelection = catalogProviderFilter !== "hitomi";
  const hasMoreCatalog = (hitomiInSelection && catalogHasMore) || (tmoInSelection && tmoHasMore);
  const isCatalogLoadingMore = (hitomiInSelection && catalogLoadingMore) || (tmoInSelection && tmoLoadingMore);
  const hitomiTagDiscoveryActive = libraryMode === "catalog" && selectedHitomiTags.length > 0 && hitomiInSelection;
  const tmoTagDiscoveryActive = libraryMode === "catalog" && selectedTmoTags.length > 0 && tmoInSelection;
  const hitomiTagMatches = filteredItems.filter(item => item.provider !== "tmohentai").length;
  const tmoTagMatches = filteredItems.filter(item => item.provider === "tmohentai").length;
  const sourceTargetMatches = displayPage * (catalogProviderFilter === "all" ? Math.ceil(ADULT_ITEMS_PER_PAGE / 2) : ADULT_ITEMS_PER_PAGE);
  const tagDiscoveryActive = hitomiTagDiscoveryActive || tmoTagDiscoveryActive;
  const tagDiscoveryLoading = (hitomiTagDiscoveryActive && (catalogLoading || catalogLoadingMore)) ||
    (tmoTagDiscoveryActive && (tmoLoading || tmoLoadingMore || tmoTagsLoading));
  const tagDiscoveryHasMore = (hitomiTagDiscoveryActive && catalogHasMore) || (tmoTagDiscoveryActive && tmoHasMore);
  const tagDiscoveryEmptyPending = tagDiscoveryActive && filteredItems.length === 0 && tagDiscoveryHasMore;
  const hitomiTagDiscoveryPaused = hitomiTagDiscoveryActive && catalogHasMore && hitomiTagMatches < sourceTargetMatches && hitomiTagDiscoveryCountRef.current >= HITOMI_TAG_DISCOVERY_PAGES_PER_BATCH;
  const tmoTagDiscoveryPaused = tmoTagDiscoveryActive && tmoHasMore && tmoTagMatches < sourceTargetMatches && tmoAutoFetchCountRef.current >= TMO_TAG_DISCOVERY_PAGES_PER_BATCH;
  const tagDiscoveryPaused = !tagDiscoveryLoading && (hitomiTagDiscoveryPaused || tmoTagDiscoveryPaused);
  const tagDiscoveryPages = [
    hitomiTagDiscoveryActive ? `Hitomi ${catalogPage}` : "",
    tmoTagDiscoveryActive ? `TMOHentai ${tmoPage}` : "",
  ].filter(Boolean).join(" · ");
  const tagDiscoveryMessage = tagDiscoveryLoading
    ? "Buscando coincidencias en las fichas reales…"
    : tagDiscoveryPaused
      ? `Lote automático completado${hitomiTagDiscoveryPaused ? ` · Hitomi ${HITOMI_TAG_DISCOVERY_PAGES_PER_BATCH} páginas` : ""}${tmoTagDiscoveryPaused ? ` · TMOHentai ${TMO_TAG_DISCOVERY_PAGES_PER_BATCH} páginas` : ""}; continúa o modifica las etiquetas.`
    : filteredItems.length === 0 && tagDiscoveryHasMore
      ? "Aún sin coincidencias; hay más páginas por revisar. Pulsa Siguiente para continuar."
      : tagDiscoveryHasMore
        ? "Hay más páginas por revisar; usa Siguiente cuando quieras continuar."
        : "Se revisaron las páginas disponibles para esta búsqueda.";

  useEffect(() => {
    hitomiTagDiscoveryCountRef.current = 0;
    tmoAutoFetchCountRef.current = 0;
    tmoPreloadingPageRef.current = null;
  }, [query, catalogSort, tmoSort, hitomiSearchQuery, selectedHitomiTags.join("|"), selectedTmoTags.join("|"), catalogProviderFilter]);

  // TMOHentai pagina igual que Hitomi: al llegar a la última página disponible,
  // trae la siguiente en segundo plano y conserva los filtros activos.
  useEffect(() => {
    if (libraryMode !== "catalog" || selectedItem || catalogProviderFilter === "hitomi" || !tmoHasMore || tmoLoading || tmoLoadingMore || tmoTagsLoading || !!tmoError) return;
    if (selectedTmoTags.length === 0 && displayPage < totalDisplayPages) return;
    if (selectedTmoTags.length > 0 && tmoTagMatches >= sourceTargetMatches) return;
    // Evita recorrer todo el catálogo automáticamente cuando una etiqueta es poco frecuente.
    // El botón «Siguiente» permite seguir cargando bajo demanda.
    if (selectedTmoTags.length > 0 && tmoAutoFetchCountRef.current >= TMO_TAG_DISCOVERY_PAGES_PER_BATCH) return;
    const targetPage = tmoPage + 1;
    if (tmoPreloadingPageRef.current === targetPage) return;
    tmoPreloadingPageRef.current = targetPage;
    if (selectedTmoTags.length > 0) tmoAutoFetchCountRef.current += 1;
    void loadTmoPage(query, targetPage, true, tmoSort).finally(() => {
      if (tmoPreloadingPageRef.current === targetPage) tmoPreloadingPageRef.current = null;
    });
  }, [libraryMode, selectedItem, catalogProviderFilter, tmoHasMore, tmoLoading, tmoLoadingMore, tmoTagsLoading, tmoError, displayPage, totalDisplayPages, selectedTmoTags.length, tmoTagMatches, sourceTargetMatches, tmoPage, query, tmoSort, tagDiscoveryContinueToken, loadTmoPage]);

  // Hitomi publica índices NOZOMI por etiqueta. Usa el primer tag como índice remoto
  // y valida localmente que cada ficha contenga todos los tags seleccionados.
  useEffect(() => {
    if (libraryMode !== "catalog" || selectedItem || catalogProviderFilter === "tmohentai" || selectedHitomiTags.length === 0) return;
    if (catalogLoading || catalogLoadingMore || isPageAdvanceLoading || !catalogHasMore || !!catalogError) return;
    if (hitomiTagMatches >= sourceTargetMatches) return;
    if (hitomiTagDiscoveryCountRef.current >= HITOMI_TAG_DISCOVERY_PAGES_PER_BATCH) return;
    const targetPage = catalogPage + 1;
    if (preloadingPageRef.current === targetPage) return;
    preloadingPageRef.current = targetPage;
    hitomiTagDiscoveryCountRef.current += 1;
    const controller = new AbortController();
    catalogControllers.current.add(controller);
    void loadCatalog(false, hitomiSearchQuery, catalogSort, targetPage, true, controller.signal).finally(() => {
      catalogControllers.current.delete(controller);
      if (preloadingPageRef.current === targetPage) preloadingPageRef.current = null;
    });
  }, [libraryMode, selectedItem, catalogProviderFilter, selectedHitomiTags, catalogLoading, catalogLoadingMore, isPageAdvanceLoading, catalogHasMore, catalogError, hitomiTagMatches, sourceTargetMatches, displayPage, catalogPage, hitomiSearchQuery, catalogSort, tagDiscoveryContinueToken, loadCatalog]);

  const popularHitomiTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of catalogItems) for (const tag of item.hitomiTags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 18).map(([tag]) => tag);
  }, [catalogItems]);
  const popularTmoTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tag of persistedTmoGenres) counts.set(tag, 1);
    for (const item of tmoItems) for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
  }, [persistedTmoGenres, tmoItems]);
  const visibleTmoTags = useMemo(() => {
    const search = tmoTagSearch.trim().toLocaleLowerCase();
    return popularTmoTags.filter(tag => !search || tag.toLocaleLowerCase().includes(search)).slice(0, 80);
  }, [popularTmoTags, tmoTagSearch]);


  const openItem = useCallback(async (item: AdultCatalogItem) => {
    setSelectedItem(item);
    setChapterItems([]);
    setChaptersLoading(true);
    try {
      const details = item.provider === "tmohentai"
        ? await getTmoHentaiDetails(item)
        : await adultCatalogProvider.getDetails(item);
      setSelectedItem(details.item);
      setChapterItems(details.chapters);
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : "No se pudieron cargar los detalles");
      const chapters = item.provider === "tmohentai" ? [] : await adultCatalogProvider.getChapters(item).catch(() => []);
      setChapterItems(chapters);
    } finally {
      setChaptersLoading(false);
    }
  }, []);

  const handleToggleFavorite = useCallback(async (item: AdultCatalogItem) => {
    if (favoriteActions.current.has(item.id)) return;
    favoriteActions.current.add(item.id);
    try {
      await toggleAdultFavorite(item);
      await refreshLibrary();
    } catch (error) {
      Alert.alert("Error", "No se pudo actualizar Favoritos.");
      console.warn(error);
    } finally {
      favoriteActions.current.delete(item.id);
    }
  }, [refreshLibrary]);

  const openChapter = async (item: AdultCatalogItem, chapter: AdultChapter) => {
    if (openingChapter.current) return;
    if (!chapter.sourceUrl) {
      Alert.alert("Capítulo no disponible", "La fuente no proporcionó un enlace válido para este galería.");
      return;
    }
    openingChapter.current = true;
    try {
      const mangaId = `adult-${item.provider ?? "hitomi"}-${item.id}`;
      const offlinePages = getDownloadedChapterPages(mangaId, chapter.id);
      const pages = offlinePages?.length
        ? offlinePages
        : item.provider === "tmohentai"
          ? await getTmoHentaiPages(chapter)
          : await adultCatalogProvider.getPages(chapter);
      await recordAdultChapter(item, chapter.number);
      await refreshLibrary();
      setReaderState({ item, chapter, pages });
    } catch (error) {
      Alert.alert("No se pudo abrir la galería", error instanceof Error ? error.message : "La fuente no devolvió páginas.");
      console.warn("Adult reader error:", error);
    } finally {
      openingChapter.current = false;
    }
  };

  const handleAdultChapterDownload = async (item: AdultCatalogItem, chapter: AdultChapter) => {
    const mangaId = `adult-${item.provider ?? "hitomi"}-${item.id}`;
    const key = `${mangaId}:${chapter.id}`;
    if (downloadingAdultChapter) return;
    if (getDownloadedChapterPages(mangaId, chapter.id)) {
      Alert.alert("Capítulo descargado", "Este capítulo ya está guardado en tu dispositivo.", [
        { text: "Conservar", style: "cancel" },
        { text: "Eliminar descarga", style: "destructive", onPress: async () => { await deleteDownloadedChapter(mangaId, chapter.id); onDownloadsChanged?.(); } },
      ]);
      return;
    }
    if (!chapter.sourceUrl) { Alert.alert("No disponible", "No se encontró el enlace de este capítulo."); return; }
    setDownloadingAdultChapter(key);
    setAdultDownloadProgress({ completed: 0, total: 0 });
    try {
      const pages = item.provider === "tmohentai" ? await getTmoHentaiPages(chapter) : await adultCatalogProvider.getPages(chapter);
      await downloadChapterPages(mangaId, chapter.id, pages, setAdultDownloadProgress, {
        title: item.title, chapterTitle: chapter.title, coverUrl: item.coverUrl,
        sourceType: item.provider === "tmohentai" ? "adult-tmohentai" : "adult-hitomi",
        referer: item.provider === "tmohentai" ? (chapter.sourceUrl ?? TMOHENTAI_REFERER) : "https://hitomi.la/",
      });
      onDownloadsChanged?.();
      Alert.alert("Descarga completada", `“${item.title}” · ${chapter.title} ya está disponible sin conexión.`);
    } catch (error) {
      if (!(error instanceof OfflineDownloadCancelledError)) Alert.alert("No se pudo descargar", error instanceof Error ? error.message : "La descarga no se pudo completar.");
    } finally { setDownloadingAdultChapter(null); setAdultDownloadProgress(null); }
  };

  if (readerState) {
    return (
      <ReaderScreen
        key={`adult-${readerState.item.id}-${readerState.chapter.id}`}
        mangaId={`adult-${readerState.item.provider ?? "hitomi"}-${readerState.item.id}`}
        chapter={readerState.chapter.title}
        title={readerState.item.title}
        pages={readerState.pages}
        sourceUrl={readerState.chapter.sourceUrl}
        coverUrl={readerState.item.coverUrl ?? null}
        imageReferer={readerState.item.provider === "tmohentai" ? (readerState.chapter.sourceUrl ?? TMOHENTAI_REFERER) : "https://hitomi.la/"}
        performanceMode={readerState.item.provider === "tmohentai" ? "normal" : "hitomi"}
        onChapterCompleted={() => { void refreshLibrary(); }}
        onBack={() => setReaderState(null)}
      />
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <View style={styles.iconBadge}><Flame size={23} color={COLORS.primary} strokeWidth={2.4} /></View>
            <View style={styles.titleBlock}>
              <Text style={styles.title}>Hentai</Text>
              <Text style={styles.subtitle}>Catálogo +18 · {catalogProviderFilter === "all" ? "Hitomi + TMOHentai" : catalogProviderFilter === "hitomi" ? (catalogSource === "remote" ? "Hitomi.la" : "Hitomi en caché") : "TMOHentai"}</Text>
            </View>
            <Pressable
              style={({ pressed }) => [styles.headerRefresh, pressed && styles.buttonPressed]}
              onPress={() => {
                tmoTagAttemptsRef.current.clear();
                if (catalogProviderFilter !== "tmohentai") void loadCatalog(true, hitomiSearchQuery, catalogSort);
                if (catalogProviderFilter !== "hitomi") void loadTmoPage(query, 1, false, tmoSort, undefined, true);
              }}
              disabled={(catalogProviderFilter !== "tmohentai" && (catalogLoading || catalogLoadingMore)) || (catalogProviderFilter !== "hitomi" && (tmoLoading || tmoLoadingMore || tmoTagsLoading))}
              accessibilityRole="button"
              accessibilityLabel="Actualizar catálogo"
            >
              <Animated.View style={{ transform: [{ rotate: refreshRotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }}>
                <RefreshCw size={16} color={COLORS.primary} />
              </Animated.View>
            </Pressable>
            <View style={styles.ageBadge}><Text style={styles.ageText}>18+</Text></View>
          </View>
          <View style={styles.notice}>
            <ShieldCheck size={17} color={COLORS.primary} />
            <Text style={styles.noticeText}>Acceso restringido activado en esta instalación.</Text>
          </View>
        </View>

        <View style={styles.searchFilterRow}>
          <View style={[styles.searchBox, searchFocused && styles.searchBoxFocused]}>
            <Search size={17} color={COLORS.textSecondary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Buscar en este catálogo…"
              placeholderTextColor={COLORS.textSecondary}
              style={styles.searchInput}
              autoCorrect={false}
              returnKeyType="search"
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              accessibilityLabel="Buscar en el catálogo de Zona H"
            />
            {(catalogProviderFilter !== "tmohentai" && catalogLoading || catalogProviderFilter !== "hitomi" && tmoLoading) && query.trim().length > 0 && <ActivityIndicator size="small" color={COLORS.primary} />}
            {query.length > 0 && <Pressable style={styles.clearSearchButton} onPress={() => setQuery("")} hitSlop={8} accessibilityRole="button" accessibilityLabel="Limpiar búsqueda"><X size={16} color={COLORS.textSecondary} /></Pressable>}
          </View>
          <Pressable
            style={({ pressed }) => [styles.moreFiltersButton, (filtersVisible || selectedHitomiTags.length > 0 || selectedTmoTags.length > 0) && styles.moreFiltersButtonActive, pressed && styles.buttonPressed]}
            onPress={() => setFiltersVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="Abrir más filtros"
          >
            <SlidersHorizontal size={17} color={COLORS.primary} />
            <Text style={styles.moreFiltersText}>Más filtros</Text>
            <View style={styles.betaFilterBadge}><Text style={styles.betaFilterBadgeText}>BETA</Text></View>
            {selectedHitomiTags.length + selectedTmoTags.length > 0 ? <View style={styles.filterBadge}><Text style={styles.filterBadgeText}>{selectedHitomiTags.length + selectedTmoTags.length}</Text></View> : null}
          </Pressable>
        </View>

        <View style={styles.libraryModeRow}>
          <Pressable style={[styles.libraryModeChip, libraryMode === "catalog" && styles.libraryModeChipActive]} onPress={() => setLibraryMode("catalog")} accessibilityRole="button" accessibilityState={{ selected: libraryMode === "catalog" }}>
            <BookOpen size={14} color={libraryMode === "catalog" ? COLORS.primary : COLORS.textSecondary} /><Text numberOfLines={1} style={[styles.libraryModeText, libraryMode === "catalog" && styles.libraryModeTextActive]}>Catálogo</Text>
          </Pressable>
          <Pressable style={[styles.libraryModeChip, libraryMode === "favorites" && styles.libraryModeChipActive]} onPress={() => setLibraryMode("favorites")} accessibilityRole="button" accessibilityState={{ selected: libraryMode === "favorites" }}>
            <Heart size={14} color={libraryMode === "favorites" ? COLORS.primary : COLORS.textSecondary} /><Text numberOfLines={1} style={[styles.libraryModeText, libraryMode === "favorites" && styles.libraryModeTextActive]}>Favoritos ({favoriteIds.length})</Text>
          </Pressable>
          <Pressable style={[styles.libraryModeChip, libraryMode === "history" && styles.libraryModeChipActive]} onPress={() => setLibraryMode("history")} accessibilityRole="button" accessibilityState={{ selected: libraryMode === "history" }}>
            <Clock size={14} color={libraryMode === "history" ? COLORS.primary : COLORS.textSecondary} /><Text numberOfLines={1} style={[styles.libraryModeText, libraryMode === "history" && styles.libraryModeTextActive]}>Recientes</Text>
          </Pressable>
        </View>

        {libraryMode === "catalog" && <View style={styles.providerRow}>
          {([ ["all", "Todas"], ["hitomi", "Hitomi"], ["tmohentai", "TMOHentai"] ] as const).map(([provider, label]) => {
            const active = catalogProviderFilter === provider;
            return <Pressable key={provider} onPress={() => { setCatalogProviderFilter(provider); setDisplayPage(1); setCatalogPage(1); }} style={[styles.providerChip, active && styles.providerChipActive]} accessibilityRole="button" accessibilityState={{ selected: active }}>
              <Text style={[styles.providerText, active && styles.providerTextActive]}>{label}</Text>
            </Pressable>;
          })}
        </View>}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow}>
          {ADULT_CATALOG_FILTERS.map(item => {
            const selected = category === item;
            return <Pressable key={item} onPress={() => setCategory(item)} style={[styles.categoryChip, selected && styles.categoryChipActive]} accessibilityRole="button" accessibilityState={{ selected }}>
              <Text style={[styles.categoryText, selected && styles.categoryTextActive]}>{item}</Text>
            </Pressable>;
          })}
        </ScrollView>

        {selectedHitomiTags.length > 0 && catalogProviderFilter !== "tmohentai" ? (
          <View style={styles.activeTagRow}>
            <Text style={styles.activeTagCaption}>ETIQUETA</Text>
            {selectedHitomiTags.map((tag, index) => <Pressable key={`${tag}-${index}`} style={styles.activeTagChip} onPress={() => setSelectedHitomiTags(current => current.filter(value => value !== tag))} accessibilityRole="button" accessibilityLabel={`Quitar filtro ${tag}`}>
              <Text style={styles.activeTagText} numberOfLines={1}>{tag}</Text><X size={14} color={COLORS.primary} />
            </Pressable>)}
          </View>
        ) : null}


        <View style={styles.catalogHeader}>
          <Text style={styles.catalogTitle}>{libraryMode === "catalog" ? (catalogProviderFilter === "tmohentai" ? "TMOHentai · Adult" : catalogProviderFilter === "all" ? "Todas las fuentes" : catalogSource === "remote" ? (catalogSort === "spanish" ? "Listado en español" : "Listado general") : "Catálogo guardado") : libraryMode === "favorites" ? "Tus favoritos" : "Lecturas recientes"}</Text>
          <Text style={styles.catalogCount}>{filteredItems.length} obras</Text>
        </View>
        {tagDiscoveryActive && <View style={styles.tagDiscoveryStatus}>
          {tagDiscoveryLoading ? <ActivityIndicator size="small" color={COLORS.primary} /> : <Search size={14} color={COLORS.primary} />}
          <Text style={styles.tagDiscoveryText}>{[
            hitomiTagDiscoveryActive ? `Hitomi ${hitomiTagMatches}` : "",
            tmoTagDiscoveryActive ? `TMOHentai ${tmoTagMatches}` : "",
          ].filter(Boolean).join(" · ")} coincidencias · {tagDiscoveryPages} páginas consultadas. {tagDiscoveryMessage}</Text>
        </View>}
        {tagDiscoveryPaused && <Pressable style={styles.continueTagSearch} onPress={() => {
          hitomiTagDiscoveryCountRef.current = 0;
          tmoAutoFetchCountRef.current = 0;
          setTagDiscoveryContinueToken(value => value + 1);
        }} accessibilityRole="button">
          <RefreshCw size={14} color={COLORS.primary} /><Text style={styles.continueTagSearchText}>Continuar búsqueda por etiquetas</Text>
        </Pressable>}

        {(catalogProviderFilter !== "tmohentai" && catalogLoading || catalogProviderFilter !== "hitomi" && tmoLoading) && libraryMode === "catalog" && filteredItems.length === 0 ? (
          <View style={styles.loadingCard}><ActivityIndicator color={COLORS.primary} /><Text style={styles.emptyText}>Consultando catálogo…</Text></View>
        ) : filteredItems.length > 0 ? (
          <View key={`adult-grid-${catalogColumns}`} style={styles.grid}>
            {paginatedItems.map(item => <CatalogCard key={item.id} item={item} cardWidth={catalogCardWidth} coverHeight={catalogCoverHeight} onOpen={openItem} isFavorite={favoriteIds.includes(item.id)} onToggleFavorite={handleToggleFavorite} />)}
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Search size={28} color={COLORS.primary} />
            <Text style={styles.emptyTitle}>{tagDiscoveryEmptyPending ? "Buscando más coincidencias" : catalogProviderFilter === "tmohentai" && (tmoError?.includes("selector") || tmoError?.includes("estructura HTML")) ? "TMOHentai respondió, pero el parser no reconoció sus tarjetas" : (catalogError && !catalogItems.length && catalogProviderFilter !== "tmohentai") || (tmoError && !tmoItems.length && catalogProviderFilter !== "hitomi") ? "No se pudo conectar" : "No se encontraron mangas"}</Text>
            <Text style={styles.emptyText}>{tagDiscoveryActive ? (tagDiscoveryHasMore ? "No hay coincidencias en las páginas consultadas todavía. Pulsa Siguiente para continuar la búsqueda o cambia las etiquetas." : "Se revisaron las páginas disponibles y no hubo coincidencias. Prueba con otras etiquetas.") : catalogProviderFilter === "tmohentai" ? (tmoError ?? "No se recibieron resultados de TMOHentai.") : catalogProviderFilter === "hitomi" ? (catalogError ?? "No hubo coincidencias. Prueba otro título o ajusta los filtros.") : [catalogError ? `Hitomi: ${catalogError}` : "", tmoError ? `TMOHentai: ${tmoError}` : ""].filter(Boolean).join(" · ") || "No hubo coincidencias adultas verificables."}</Text>
            {(tmoError && catalogProviderFilter !== "hitomi" || catalogError && catalogProviderFilter !== "tmohentai") ? (
              <Pressable style={styles.retrySearchButton} onPress={() => {
                if (catalogProviderFilter !== "tmohentai") {
                  const continueHitomi = !!catalogError && catalogItems.length > 0 && catalogHasMore;
                  void loadCatalog(!continueHitomi, hitomiSearchQuery, catalogSort, continueHitomi ? catalogPage + 1 : 1, continueHitomi);
                }
                if (catalogProviderFilter !== "hitomi") {
                  const continueTmo = !!tmoError && tmoItems.length > 0 && tmoHasMore;
                  void loadTmoPage(query, continueTmo ? tmoPage + 1 : 1, continueTmo, tmoSort);
                }
              }} accessibilityRole="button">
                <RefreshCw size={15} color={COLORS.background} />
                <Text style={styles.retrySearchText}>Reintentar conexión</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        {libraryMode === "catalog" && (filteredItems.length > 0 || hasMoreCatalog) && (
          <View style={styles.paginationRow}>
            <Pressable
              style={[styles.pageButton, safeDisplayPage <= 1 && styles.pageButtonDisabled]}
              disabled={safeDisplayPage <= 1}
              onPress={() => setDisplayPage(page => Math.max(1, page - 1))}
            >
              <Text style={styles.pageButtonText}>‹ Anterior</Text>
            </Pressable>
            <Text style={styles.pageInfo}>{(isPageAdvanceLoading || (safeDisplayPage >= totalDisplayPages && isCatalogLoadingMore)) ? "Cargando página…" : `Página ${safeDisplayPage} / ${totalDisplayPages}`}</Text>
            <Pressable
              style={[styles.pageButton, safeDisplayPage >= totalDisplayPages && !hasMoreCatalog && styles.pageButtonDisabled]}
              disabled={isPageAdvanceLoading || (safeDisplayPage >= totalDisplayPages && (isCatalogLoadingMore || !hasMoreCatalog))}
              onPress={() => {
                if (safeDisplayPage < totalDisplayPages) {
                  setDisplayPage(page => page + 1);
                } else if (hasMoreCatalog && !isCatalogLoadingMore) {
                  setIsPageAdvanceLoading(true);
                  void (async () => {
                    const requests: Promise<boolean>[] = [];
                    if (hitomiInSelection && catalogHasMore && preloadingPageRef.current !== catalogPage + 1) {
                      const controller = new AbortController();
                      catalogControllers.current.add(controller);
                      preloadingPageRef.current = catalogPage + 1;
                      hitomiTagDiscoveryCountRef.current = 0;
                      requests.push(loadCatalog(false, hitomiSearchQuery, catalogSort, catalogPage + 1, true, controller.signal).finally(() => {
                        catalogControllers.current.delete(controller);
                        if (preloadingPageRef.current === catalogPage + 1) preloadingPageRef.current = null;
                      }));
                    }
                    if (tmoInSelection && tmoHasMore) {
                      tmoAutoFetchCountRef.current = 0;
                      requests.push(loadTmoPage(query, tmoPage + 1, true, tmoSort));
                    }
                    const results = await Promise.all(requests);
                    if (results.some(Boolean)) setDisplayPage(page => page + 1);
                  })().finally(() => setIsPageAdvanceLoading(false));
                }
              }}
            >
              <Text style={styles.pageButtonText}>Siguiente ›</Text>
            </Pressable>
          </View>
        )}

        {libraryMode === "history" && history.length > 0 && (
          <Pressable style={styles.clearHistoryButton} onPress={() => Alert.alert("Borrar historial", "¿Quieres borrar el historial de esta sección?", [{ text: "Cancelar", style: "cancel" }, { text: "Borrar", style: "destructive", onPress: async () => { await clearAdultHistory(); await refreshLibrary(); } }])}>
            <Text style={styles.clearHistoryText}>Borrar historial</Text>
          </Pressable>
        )}

        {catalogError && catalogProviderFilter !== "tmohentai" && <View style={styles.demoNotice}><ShieldCheck size={16} color={COLORS.primary} /><Text style={styles.demoNoticeText}>La conexión con Hitomi.la falló: {catalogError}. {catalogSource === "cached" ? "Se muestran los datos guardados." : "No se muestran mangas de prueba."}</Text></View>}
        {tmoError && catalogProviderFilter !== "hitomi" && <View style={styles.demoNotice}><ShieldCheck size={16} color={COLORS.primary} /><Text style={styles.demoNoticeText}>La conexión con TMOHentai falló: {tmoError}</Text></View>}
        {!isAdultCatalogSourceConfigured() && libraryMode === "catalog" && <View style={styles.demoNotice}><BookOpen size={16} color={COLORS.primary} /><Text style={styles.demoNoticeText}>Fuente sin configurar.</Text></View>}
      </ScrollView>

      <Modal visible={filtersVisible} animationType="slide" transparent onRequestClose={() => setFiltersVisible(false)}>
        <View style={styles.filterModalBackdrop}>
          <Pressable style={styles.filterModalDismiss} onPress={() => setFiltersVisible(false)} />
          <View style={styles.filterModalSheet}>
            <View style={styles.filterModalHeader}>
              <View><Text style={styles.filterModalTitle}>Más filtros</Text><Text style={styles.filterModalSubtitle}>Tus selecciones se mantienen al cerrar</Text></View>
              <Pressable onPress={() => setFiltersVisible(false)} style={styles.filterCloseButton}><Text style={styles.filterCloseText}>Cerrar</Text></Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.filterModalContent} showsVerticalScrollIndicator={false}>
              <View style={styles.filterProviderSection}>
                <View style={styles.filterProviderHeadingRow}>
                  <Text style={styles.filterProviderHeading}>HITOMI · FILTROS</Text>
                  <Pressable onPress={() => { setSelectedHitomiTags([]); setCatalogSort("spanish"); }}><Text style={styles.filterClearText}>Limpiar</Text></Pressable>
                </View>
                <View style={styles.filterSelectedRow}>
                  <Text style={styles.filterSectionTitle}>Géneros y etiquetas populares</Text>
                </View>
                <View style={styles.filterTagGrid}>
                  <Pressable onPress={() => setSelectedHitomiTags([])} style={[styles.filterTag, selectedHitomiTags.length === 0 && styles.filterTagSelected]}><Text style={[styles.filterTagText, selectedHitomiTags.length === 0 && styles.filterTagTextSelected]}>Todas</Text></Pressable>
                  {popularHitomiTags.map((tag, index) => { const active = selectedHitomiTags.includes(tag); return <Pressable key={`${tag}-${index}`} onPress={() => setSelectedHitomiTags(current => current.includes(tag) ? current.filter(value => value !== tag) : [...current, tag])} style={[styles.filterTag, active && styles.filterTagSelected]}><Text style={[styles.filterTagText, active && styles.filterTagTextSelected]}>{tag}</Text></Pressable>; })}
                </View>
                {libraryMode === "catalog" && !query.trim() && <View style={styles.filterSortSection}>
                  <Text style={styles.filterSectionTitle}>Idioma y listado</Text>
                  <View style={styles.filterSortRow}>
                    <Pressable style={[styles.sortChip, catalogSort === "spanish" && styles.sortChipActive]} onPress={() => setCatalogSort("spanish")}><Flame size={14} color={catalogSort === "spanish" ? COLORS.primary : COLORS.textSecondary} /><Text style={[styles.sortText, catalogSort === "spanish" && styles.sortTextActive]}>Español</Text></Pressable>
                    <Pressable style={[styles.sortChip, catalogSort === "all" && styles.sortChipActive]} onPress={() => setCatalogSort("all")}><Clock size={14} color={catalogSort === "all" ? COLORS.primary : COLORS.textSecondary} /><Text style={[styles.sortText, catalogSort === "all" && styles.sortTextActive]}>Todos</Text></Pressable>
                  </View>
                </View>}
              </View>

              <View style={styles.filterProviderDivider} />

              <View style={styles.filterProviderSection}>
                <View style={styles.filterProviderHeadingRow}>
                  <Text style={styles.filterProviderHeading}>TMO HENTAI · FILTROS</Text>
                  <Pressable onPress={() => { setTmoSort("latest"); clearTmoTags(); setTmoTagSearch(""); }}><Text style={styles.filterClearText}>Restablecer</Text></Pressable>
                </View>
                {libraryMode === "catalog" && !query.trim() ? <View style={styles.filterSortSection}>
                  <Text style={styles.filterSectionTitle}>Orden del catálogo</Text>
                  <View style={styles.filterSortRow}>
                    <Pressable style={[styles.sortChip, tmoSort === "latest" && styles.sortChipActive]} onPress={() => setTmoSort("latest")}><Flame size={14} color={tmoSort === "latest" ? COLORS.primary : COLORS.textSecondary} /><Text style={[styles.sortText, tmoSort === "latest" && styles.sortTextActive]}>Últimas</Text></Pressable>
                    <Pressable style={[styles.sortChip, tmoSort === "popular" && styles.sortChipActive]} onPress={() => setTmoSort("popular")}><Clock size={14} color={tmoSort === "popular" ? COLORS.primary : COLORS.textSecondary} /><Text style={[styles.sortText, tmoSort === "popular" && styles.sortTextActive]}>Populares</Text></Pressable>
                  </View>
                </View> : <Text style={styles.filterProviderHint}>El orden se puede cambiar cuando no hay una búsqueda activa.</Text>}
                <View style={styles.filterSortSection}>
                  <View style={styles.filterSelectedRow}>
                    <Text style={styles.filterSectionTitle}>Géneros y etiquetas populares</Text>
                    <Text style={styles.filterProviderHint}>{selectedTmoTags.length} seleccionadas</Text>
                  </View>
                  <TextInput
                    value={tmoTagSearch}
                    onChangeText={setTmoTagSearch}
                    placeholder="Buscar etiquetas (NTR, MILF, Romance...)"
                    placeholderTextColor={COLORS.textSecondary}
                    style={styles.tmoTagSearchInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                  {tmoTagsLoading && <View style={styles.tmoTagLoadingRow}><ActivityIndicator size="small" color={COLORS.primary} /><Text style={styles.filterProviderHint}>Cargando géneros y etiquetas de las obras disponibles…</Text></View>}
                  {!tmoTagsLoading && popularTmoTags.length === 0 && <Text style={styles.filterProviderHint}>Las etiquetas se irán cargando junto con los mangas de TMOHentai.</Text>}
                  <View style={styles.filterTagGrid}>
                    {visibleTmoTags.map((tag, index) => {
                      const active = selectedTmoTags.includes(tag);
                      return <Pressable key={`${normalizeAdultCatalogTag(tag)}-${index}`} onPress={() => toggleTmoTag(tag)} style={[styles.filterTag, active && styles.filterTagSelected]}>
                        <Text style={[styles.filterTagText, active && styles.filterTagTextSelected]}>{tag}</Text>
                      </Pressable>;
                    })}
                  </View>
                  {selectedTmoTags.length > 0 && <Pressable onPress={clearTmoTags} style={styles.tmoTagClearButton}><Text style={styles.filterClearText}>Limpiar etiquetas</Text></Pressable>}
                  <Text style={styles.filterProviderHint}>Selecciona una o varias etiquetas para encontrar mangas según tus gustos. Los resultados se actualizan mientras se cargan más obras de TMOHentai; al combinar etiquetas se muestran mangas que contienen todas las seleccionadas.</Text>
                </View>
              </View>
            </ScrollView>
            <Pressable style={styles.applyFiltersButton} onPress={() => setFiltersVisible(false)}><Text style={styles.applyFiltersText}>Aplicar y cerrar</Text></Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={selectedItem !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSelectedItem(null)}>
        {selectedItem && (
          <View style={styles.detailContainer}>
            <ScrollView contentContainerStyle={styles.detailContent}>
              <Pressable style={styles.backButton} onPress={() => setSelectedItem(null)}>
                <ChevronLeft size={19} color={COLORS.textPrimary} /><Text style={styles.backText}>Volver al catálogo</Text>
              </Pressable>
              <View style={styles.detailHero}>
                <View style={styles.detailCover}>{selectedItem.coverUrl ? <Image source={{ uri: selectedItem.coverUrl, cacheKey: `${selectedItem.provider ?? "hitomi"}-cover-${selectedItem.id}-v3`, headers: { Referer: selectedItem.provider === "tmohentai" ? TMOHENTAI_REFERER : "https://hitomi.la/" } }} style={styles.detailCoverImage} contentFit="cover" /> : <><Text style={styles.detailCoverNumber}>{selectedItem.id.slice(-3)}</Text><Text style={styles.detailCoverDemo}>{selectedItem.provider === "tmohentai" ? "TMOHENTAI" : "HITOMI"}</Text></>}</View>
                <View style={styles.detailHeroInfo}>
                  <Text style={styles.detailTitle}>{selectedItem.title}</Text>
                  <Text style={styles.detailMeta}>{selectedItem.format} · {selectedItem.year ?? (selectedItem.provider === "tmohentai" ? "TMOHentai" : "—")}</Text>
                  <View style={styles.detailBadgeRow}>
                    <View style={styles.detailStatus}><Text style={styles.detailStatusText}>{selectedItem.status}</Text></View>
                    <View style={styles.detailSource}><Text style={styles.detailSourceText}>{selectedItem.provider === "tmohentai" ? "TMOHENTAI" : "HITOMI.LA"}</Text></View>
                  </View>
                  <Text style={styles.detailChapterCount}>{selectedItem.provider === "tmohentai" ? `${chaptersLoading ? selectedItem.chapterCount : chapterItems.length} capítulos` : `${selectedItem.chapterCount} ${selectedItem.chapterCount === 1 ? "galería" : "galerías"}`}</Text>
                </View>
              </View>
              <Pressable style={styles.detailFavoriteButton} onPress={() => void handleToggleFavorite(selectedItem)}>
                <Heart size={17} color={favoriteIds.includes(selectedItem.id) ? COLORS.primary : COLORS.primary} fill={favoriteIds.includes(selectedItem.id) ? COLORS.primary : "transparent"} />
                <Text style={styles.detailFavoriteText}>{favoriteIds.includes(selectedItem.id) ? "Quitar de favoritos" : "Añadir a favoritos"}</Text>
              </Pressable>
              <Text style={styles.sectionTitle}>Descripción</Text>
              <Text style={styles.description}>{selectedItem.description}</Text>
              {!!selectedItem.tags.length && <>
              <Text style={styles.sectionTitle}>Etiquetas</Text>
              <View style={styles.tagRow}>{selectedItem.tags.map((tag, index) => <View key={`${normalizeAdultCatalogTag(tag)}-${index}`} style={styles.tag}><Text style={styles.tagText}>{tag}</Text></View>)}</View>
              </>}
              <View style={styles.chaptersHeader}><Text style={styles.sectionTitle}>{selectedItem.provider === "tmohentai" ? "Capítulos" : "Galería"}</Text><Text style={styles.chapterDemoLabel}>{selectedItem.provider === "tmohentai" ? "TMOHENTAI" : "GALERÍA"}</Text></View>
              {chaptersLoading ? <View style={styles.loadingCard}><ActivityIndicator color={COLORS.primary} /><Text style={styles.emptyText}>{selectedItem.provider === "tmohentai" ? "Cargando capítulos…" : "Cargando galerías…"}</Text></View> : chapterItems.map(chapter => {
                const mangaId = `adult-${selectedItem.provider ?? "hitomi"}-${selectedItem.id}`;
                const isDownloaded = !!getDownloadedChapterPages(mangaId, chapter.id);
                const downloadKey = `${mangaId}:${chapter.id}`;
                const isDownloading = downloadingAdultChapter === downloadKey;
                return (
                  <View key={chapter.id} style={styles.chapterRow}>
                    <Pressable style={styles.chapterOpen} onPress={() => void openChapter(selectedItem, chapter)}>
                      <View style={styles.chapterIcon}><BookOpen size={17} color={COLORS.primary} /></View>
                      <View style={styles.chapterInfo}><Text style={[styles.chapterTitle, { fontSize: scaledSize(12, uiScale, 11, 13) }]}>{chapter.title}</Text><Text style={styles.chapterSub}>{isDownloading && adultDownloadProgress ? `Descargando ${adultDownloadProgress.completed}/${adultDownloadProgress.total || "…"}` : chapter.sourceUrl ? "Abrir lector" : "Enlace no disponible"}</Text></View>
                      <ChevronRight size={18} color={COLORS.textSecondary} />
                    </Pressable>
                    <Pressable style={[styles.chapterDownloadButton, { width: Math.max(38, 38 * uiScale), height: Math.max(38, 38 * uiScale) }, isDownloaded && styles.chapterDownloadedButton]} disabled={!isDownloading && !isDownloaded && !chapter.sourceUrl} onPress={() => isDownloading ? void cancelChapterDownload(mangaId, chapter.id) : void handleAdultChapterDownload(selectedItem, chapter)} accessibilityRole="button" accessibilityLabel={isDownloading ? "Cancelar descarga" : isDownloaded ? "Administrar descarga" : "Descargar capítulo"}>
                      {isDownloading ? <X size={17} color={COLORS.danger} /> : isDownloaded ? <Check size={17} color={COLORS.background} /> : <Download size={17} color={COLORS.primary} />}
                    </Pressable>
                  </View>
                );
              })}
              <Text style={styles.readerNotice}>{selectedItem.provider === "tmohentai" ? "Fuente: TMOHentai. Las páginas se obtienen al abrir cada capítulo y se muestran en el lector nativo de MangaBox." : "Fuente: Hitomi.la. La app consulta índices y metadatos públicos de Hitomi.la; no intenta resolver verificaciones ni evadir restricciones."}</Text>
            </ScrollView>
          </View>
        )}
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  searchFilterRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 9 },
  moreFiltersButton: { width: 128, minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 8, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  moreFiltersButtonActive: { borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft },
  moreFiltersText: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  betaFilterBadge: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder, borderWidth: 1, borderRadius: 5, paddingHorizontal: 4, paddingVertical: 2 },
  betaFilterBadgeText: { color: COLORS.primary, fontSize: 7, fontWeight: "900", letterSpacing: 0.4 },
  headerRefresh: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 11, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border },
  filterBadge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: COLORS.primary, alignItems: "center", justifyContent: "center", paddingHorizontal: 5 },
  filterBadgeText: { color: COLORS.card, fontSize: 11, fontWeight: "900" },
  filterModalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" },
  filterModalDismiss: { flex: 1 },
  filterModalSheet: { maxHeight: "78%", backgroundColor: COLORS.background, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 17, paddingBottom: 18, borderWidth: 1, borderColor: COLORS.border },
  filterModalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  filterModalTitle: { color: COLORS.textPrimary, fontSize: 20, fontWeight: "900" },
  filterModalSubtitle: { color: COLORS.textSecondary, fontSize: 11, marginTop: 3 },
  filterModalContent: { gap: 14, paddingBottom: 8 },
  filterProviderSection: { gap: 9 },
  filterProviderHeadingRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 7, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  filterProviderHeading: { color: COLORS.primary, fontSize: 12, fontWeight: "900", letterSpacing: 1 },
  filterProviderDivider: { height: 1, backgroundColor: COLORS.border, marginVertical: 3 },
  tmoTagSearchInput: { backgroundColor: COLORS.surface, borderColor: COLORS.border, borderWidth: 1, borderRadius: 11, color: COLORS.textPrimary, fontSize: 13, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10 },
  tmoTagLoadingRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  tmoTagClearButton: { alignSelf: "flex-start", paddingVertical: 6, marginBottom: 6 },
  filterProviderHint: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 16 },
  filterCloseButton: { backgroundColor: COLORS.elevated, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  filterCloseText: { color: COLORS.primary, fontWeight: "800" },
  filterSelectedRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  filterSectionTitle: { color: COLORS.textSecondary, fontWeight: "800", fontSize: 13 },
  filterSortSection: { gap: 8 },
  filterSortRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  filterClearText: { color: COLORS.primary, fontSize: 12, fontWeight: "700" },
  filterTagGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9, paddingBottom: 12 },
  filterTag: { borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.elevated, paddingHorizontal: 12, paddingVertical: 10 },
  filterTagSelected: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  filterTagText: { color: "#C8C3CF", fontSize: 12, fontWeight: "700" },
  filterTagTextSelected: { color: COLORS.background },
  applyFiltersButton: { backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center", marginTop: 6 },
  applyFiltersText: { color: COLORS.card, fontWeight: "900", fontSize: 13 },

  paginationRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginVertical: 18, gap: 8, padding: 8, backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border },
  pageButton: { backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11 },
  pageButtonDisabled: { opacity: 0.35 },
  pageButtonText: { color: COLORS.primary, fontSize: 12, fontWeight: "800" },
  pageInfo: { color: COLORS.textSecondary, fontSize: 12, fontWeight: "800", textAlign: "center", flex: 1 },

  content: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 20 },
  header: { marginBottom: 9 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBadge: { width: 38, height: 38, borderRadius: 12, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder, alignItems: "center", justifyContent: "center" },
  titleBlock: { flex: 1 },
  title: { color: COLORS.textPrimary, fontSize: 21, fontWeight: "900" },
  subtitle: { color: COLORS.textSecondary, fontSize: 10, marginTop: 1 },
  ageBadge: { borderRadius: 8, paddingHorizontal: 9, paddingVertical: 5, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  ageText: { color: COLORS.primary, fontSize: 11, fontWeight: "900" },
  notice: { marginTop: 8, flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: "#4B402A", borderRadius: 10, paddingHorizontal: 9, paddingVertical: 7 },
  noticeText: { color: COLORS.primary, fontSize: 10, fontWeight: "700", flex: 1 },
  searchBox: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, borderRadius: 14, paddingHorizontal: 11, minHeight: 48 },
  searchBoxFocused: { borderColor: COLORS.primary, backgroundColor: COLORS.card },
  searchInput: { flex: 1, color: COLORS.textPrimary, fontSize: 14, paddingVertical: 0 },
  clearSearch: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  clearSearchButton: { width: 31, height: 31, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface },
  categoryRow: { gap: 7, paddingVertical: 6, marginBottom: 3 },
  activeTagRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-start", gap: 8, marginBottom: 5 },
  activeTagCaption: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "900", letterSpacing: 1 },
  activeTagChip: { maxWidth: "75%", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 10, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  activeTagText: { color: COLORS.primary, fontSize: 10, fontWeight: "800", flexShrink: 1 },
  categoryChip: { borderRadius: 16, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 11, paddingVertical: 7 },
  categoryChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder },
  categoryText: { color: "#9C99A6", fontSize: 11, fontWeight: "700" },
  categoryTextActive: { color: COLORS.primary },
  sortChip: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 18, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 11, paddingVertical: 8 },
  sortChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder },
  sortText: { color: "#9C99A6", fontSize: 10, fontWeight: "700" },
  sortTextActive: { color: COLORS.primary },
  catalogHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 2, marginBottom: 11 },
  catalogTitle: { color: COLORS.textPrimary, fontSize: 17, fontWeight: "900" },
  catalogCount: { color: COLORS.textSecondary, fontSize: 11, fontWeight: "700" },
  tagDiscoveryStatus: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 11 },
  tagDiscoveryText: { flex: 1, color: COLORS.textSecondary, fontSize: 10, lineHeight: 15, fontWeight: "600" },
  continueTagSearch: { minHeight: 38, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 10, borderWidth: 1, borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft, paddingHorizontal: 12, marginBottom: 11 },
  continueTagSearchText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 17 },
  card: { width: "48.2%" },
  cover: { height: 194, borderRadius: 15, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  coverOpen: { flex: 1, width: "100%", alignItems: "center", justifyContent: "center" },
  coverImage: { width: "100%", height: "100%" },
  detailCoverImage: { width: "100%", height: "100%", borderRadius: 13 },
  buttonPressed: { opacity: 0.82, transform: [{ scale: 0.96 }] },
  loadingCard: { padding: 22, alignItems: "center", justifyContent: "center", gap: 10, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  cardFavorite: { position: "absolute", right: 8, top: 8, width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(15,15,15,0.82)", borderWidth: 1, borderColor: COLORS.primaryBorder, alignItems: "center", justifyContent: "center" },
  libraryModeRow: { flexDirection: "row", gap: 6, marginBottom: 7 },
  providerRow: { flexDirection: "row", gap: 7, marginBottom: 4 },
  providerChip: { flex: 1, minHeight: 34, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 8 },
  providerChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder },
  providerText: { color: COLORS.textSecondary, fontSize: 11, fontWeight: "800" },
  providerTextActive: { color: COLORS.primary },
  libraryModeChip: { flex: 1, minHeight: 37, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: 12, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 6, paddingVertical: 7 },
  libraryModeChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder },
  libraryModeText: { color: "#9C99A6", fontSize: 10, fontWeight: "700" },
  libraryModeTextActive: { color: COLORS.primary },
  detailFavoriteButton: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", borderRadius: 12, borderWidth: 1, borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 18 },
  detailFavoriteText: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  clearHistoryButton: { alignSelf: "center", marginTop: 10, borderWidth: 1, borderColor: "#554040", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 8 },
  clearHistoryText: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  coverPattern: { width: 112, height: 112, borderRadius: 56, borderWidth: 1, borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft, alignItems: "center", justifyContent: "center" },
  coverNumber: { color: COLORS.primary, fontSize: 32, fontWeight: "900", letterSpacing: 1 },
  demoBadge: { position: "absolute", left: 8, top: 8, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 4 },
  demoBadgeText: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 1 },
  cardTitle: { color: COLORS.textPrimary, fontSize: 13, fontWeight: "800", marginTop: 8 },
  cardMeta: { color: COLORS.textSecondary, fontSize: 10, marginTop: 4 },
  emptyCard: { backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, borderRadius: 18, padding: 22, alignItems: "center", gap: 10 },
  retrySearchButton: { minHeight: 40, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 14, borderRadius: 11, backgroundColor: COLORS.primary, marginTop: 3 },
  retrySearchText: { color: COLORS.background, fontSize: 10, fontWeight: "900" },
  loadMoreButton: { minHeight: 44, marginTop: 14, marginBottom: 6, borderRadius: 12, borderWidth: 1, borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9 },
  loadMoreText: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  emptyTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: "900", textAlign: "center" },
  emptyText: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 19, textAlign: "center" },
  demoNotice: { flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: 12, borderWidth: 1, borderColor: "#4B402A", backgroundColor: COLORS.surface, padding: 11, marginTop: 20 },
  demoNoticeText: { color: COLORS.primary, fontSize: 10, lineHeight: 16, flex: 1 },
  detailContainer: { flex: 1, backgroundColor: COLORS.background },
  detailContent: { padding: 18, paddingBottom: 32 },
  backButton: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 9, alignSelf: "flex-start" },
  backText: { color: COLORS.textSecondary, fontSize: 12, fontWeight: "700" },
  detailHero: { flexDirection: "row", gap: 15, marginTop: 13, marginBottom: 22, padding: 12, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  detailCover: { width: 126, height: 178, borderRadius: 15, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  detailCoverNumber: { color: COLORS.primary, fontSize: 30, fontWeight: "900" },
  detailCoverDemo: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "900", letterSpacing: 2, marginTop: 8 },
  detailHeroInfo: { flex: 1, justifyContent: "center", gap: 8 },
  detailTitle: { color: COLORS.textPrimary, fontSize: 20, fontWeight: "900" },
  detailMeta: { color: COLORS.textSecondary, fontSize: 12 },
  detailBadgeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  detailStatus: { alignSelf: "flex-start", backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  detailStatusText: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 0.8 },
  detailSource: { alignSelf: "flex-start", backgroundColor: COLORS.elevated, borderColor: COLORS.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  detailSourceText: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "900", letterSpacing: 0.7 },
  detailChapterCount: { color: COLORS.textSecondary, fontSize: 12, fontWeight: "700" },
  sectionTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: "900", marginBottom: 9 },
  description: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 19, marginBottom: 20 },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginBottom: 22 },
  tag: { backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 6 },
  tagText: { color: COLORS.textSecondary, fontSize: 10, fontWeight: "700" },
  chaptersHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  chapterDemoLabel: { color: COLORS.primary, fontSize: 9, fontWeight: "900", letterSpacing: 1 },
  chapterRow: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, borderRadius: 14, padding: 9, marginBottom: 8 },
  chapterOpen: { minHeight: 42, flex: 1, flexDirection: "row", alignItems: "center", gap: 11 },
  chapterDownloadButton: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder },
  chapterDownloadedButton: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chapterIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: COLORS.primarySoft, alignItems: "center", justifyContent: "center" },
  chapterInfo: { flex: 1 },
  chapterTitle: { color: COLORS.textPrimary, fontSize: 12, fontWeight: "800" },
  chapterSub: { color: COLORS.textSecondary, fontSize: 10, marginTop: 4 },
  readerNotice: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 16, textAlign: "center", marginTop: 14 },
});
