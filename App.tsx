import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image } from "expo-image";
import {
  View, Text, TextInput, ScrollView, FlatList,
  Pressable, StyleSheet, StatusBar, Modal, BackHandler, Alert,
  Animated, Easing, useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { COLORS } from "./src/theme";
import { getResponsiveScale, scaledSize } from "./src/utils/responsive";
import House from "lucide-react-native/icons/house";
import Heart from "lucide-react-native/icons/heart";
import Info from "lucide-react-native/icons/info";
import Download from "lucide-react-native/icons/download";
import Trash2 from "lucide-react-native/icons/trash-2";
import HardDrive from "lucide-react-native/icons/hard-drive";
import FlaskConical from "lucide-react-native/icons/flask-conical";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Bell from "lucide-react-native/icons/bell";
import Flame from "lucide-react-native/icons/flame";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import ReaderScreen from "./src/screens/ReaderScreen";
import AdultSectionScreen from "./src/screens/AdultSectionScreen";
import MangaLoadingIndicator from "./src/components/MangaLoadingIndicator";
import {
  getAniListMangaDetails,
  getCachedAniListMangaDetails,
  normalizeAniListTitle,
  type AniListMangaDetails,
} from "./src/services/anilist";
import ZonaTMOChapterScreen, { getSortedZonaTMOChapters } from "./src/screens/ZonaTMOChapterScreen";
import {
  getZonaTMOManga,
  getZonaTMOChapterPages,
  type ZonaTMOChapter,
  type ZonaTMOManga,
  type ZonaTMOResult,
  searchZonaTMO,
  getZonaTMOCatalog,
  getZonaTMORecommendations,
  getZonaTMORandomPicks,
} from "./src/services/zonatmo";
import { getZonaTMOApiPagesForChapter } from "./src/services/zonatmoReader";
import { validateAdultActivationCode } from "./src/services/adultAccess";
import { cancelChapterDownload, downloadChapterPages, getDownloadedChapterPages, getDownloadedChapterKeys, deleteDownloadedChapter, getAllDownloadedChapters, deleteAllDownloadedChapters, OfflineDownloadCancelledError, type DownloadProgress, type DownloadedChapterRecord } from "./src/services/offlineDownloads";
import {
  getFavorites,
  saveFavorite,
  getReadingHistory,
  getMangaLibrary,
  saveMangaLibraryItem,
  saveFavoriteAndLibrary,
  saveMangaLibraryCollectionAndFavorite,
  getReadChapterIds,
  markChapterRead,
  getFollowedManga, followManga, unfollowManga, updateFollowedMangaCheck, isMangaFollowed,
  type FollowedManga,
  type FavoriteItem,
  type ReadingProgress,
  type MangaLibraryItem,
  type CollectionStatus,
  getAdultAccessSettings,
  setAdultAccessEnabled,
} from "./src/database/db";

const FILTER_GENRES: { value: string; label: string }[] = [
  { value: "Action", label: "Acción" },
  { value: "Adventure", label: "Aventura" },
  { value: "Comedy", label: "Comedia" },
  { value: "Drama", label: "Drama" },
  { value: "Ecchi", label: "Ecchi" },
  { value: "Fantasy", label: "Fantasía" },
  { value: "Horror", label: "Terror" },
  { value: "Mahou Shoujo", label: "Chicas mágicas" },
  { value: "Mecha", label: "Mecha" },
  { value: "Music", label: "Música" },
  { value: "Mystery", label: "Misterio" },
  { value: "Psychological", label: "Psicológico" },
  { value: "Romance", label: "Romance" },
  { value: "Sci-Fi", label: "Ciencia ficción" },
  { value: "Slice of Life", label: "Vida cotidiana" },
  { value: "Sports", label: "Deportes" },
  { value: "Supernatural", label: "Sobrenatural" },
  { value: "Thriller", label: "Suspenso" },
];

const RESULTS_PER_PAGE = 24;

function catalogKeyExtractor(item: ZonaTMOResult): string {
  return item.id;
}

function hasCompleteMetadata(value: AniListMangaDetails | null | undefined): value is AniListMangaDetails {
  return !!value && value.genres.length > 0 && value.year !== null && value.status !== null;
}

type CatalogCardProps = {
  item: ZonaTMOResult;
  coverHeight: number;
  cardWidth: string;
  saved: boolean;
  unverified: boolean;
  onOpen: (item: ZonaTMOResult) => void;
  onToggleFavorite: (item: ZonaTMOResult) => void;
};

const CatalogCard = React.memo(function CatalogCard({
  item, coverHeight, cardWidth, saved, unverified, onOpen, onToggleFavorite,
}: CatalogCardProps) {
  return (
    <Pressable
      style={[styles.mangaCard, { width: cardWidth }]}
      hitSlop={4}
      onPress={() => onOpen(item)}
    >
      <View style={[styles.cover, { height: coverHeight }]}>
        {item.coverUrl
          ? <Image source={{ uri: item.coverUrl }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory-disk" transition={120} />
          : <Text style={styles.coverBigLetter}>{item.title.charAt(0)}</Text>}
        <View style={styles.coverBottom}><Text style={styles.coverTitle}>{item.title}</Text></View>
        <Pressable
          style={styles.heart}
          hitSlop={8}
          pressRetentionOffset={12}
          onPress={event => { event.stopPropagation(); onToggleFavorite(item); }}
        >
          <Heart size={18} strokeWidth={2.2} color={saved ? COLORS.primary : COLORS.textPrimary} fill={saved ? COLORS.primary : "transparent"} />
        </Pressable>
      </View>
      <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
      <Text style={styles.cardGenre}>{unverified ? "Información no disponible" : "ZonaTMO · Español"}</Text>
    </Pressable>
  );
});

function AppContent() {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const catalogColumns = windowWidth >= 720 ? 3 : 2;
  const [search, setSearch] = useState("");
  const [homeSearchFocused, setHomeSearchFocused] = useState(false);
  const [searchRetry, setSearchRetry] = useState(0);
  const [tab, setTab] = useState<"Inicio" | "Favoritos" | "Descargas" | "Seguidos" | "Acerca" | "Hentai">("Inicio");
  const [adultReaderOpen, setAdultReaderOpen] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [adultAccessEnabled, setAdultAccessEnabledState] = useState(false);
  const [adultActivationModalVisible, setAdultActivationModalVisible] = useState(false);
  const [adultAgeInput, setAdultAgeInput] = useState("");
  const [adultCodeInput, setAdultCodeInput] = useState("");
  const [adultActivationBusy, setAdultActivationBusy] = useState(false);
  useEffect(() => {
    void getAdultAccessSettings().then(settings => setAdultAccessEnabledState(settings.enabled)).catch(() => {});
  }, []);
  const [homeScrollRequest, setHomeScrollRequest] = useState(0);
  const homeListRef = useRef<FlatList<ZonaTMOResult>>(null);
  const coverRecoveryAttempted = useRef<Set<string>>(new Set());
  // Identifica la petición de obra vigente para ignorar respuestas antiguas.
  const activeMangaRequest = useRef(0);
  const activeMangaController = useRef<AbortController | null>(null);
  const favoriteActionsInFlight = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      // Invalida cualquier petición pendiente si la pantalla se desmonta.
      activeMangaRequest.current += 1;
      activeMangaController.current?.abort();
    };
  }, []);
  const shuffleRotation = useRef(new Animated.Value(0)).current;
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [followedItems, setFollowedItems] = useState<FollowedManga[]>([]);
  const [followedLoading, setFollowedLoading] = useState(true);
  const [followCheckBusy, setFollowCheckBusy] = useState(false);
  const followRefreshRotation = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!followCheckBusy) { followRefreshRotation.stopAnimation(); followRefreshRotation.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(followRefreshRotation, { toValue: 1, duration: 850, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [followCheckBusy, followRefreshRotation]);
  useEffect(() => { void refreshFollowedList(); }, []);
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const [favoritesLoading, setFavoritesLoading] = useState(false);
  const [zonaManga, setZonaManga] = useState<ZonaTMOManga | null>(null);
  const [zonaLoading, setZonaLoading] = useState(false);
  const [zonaError, setZonaError] = useState<string | null>(null);
  const [zonaChapter, setZonaChapter] = useState<ZonaTMOChapter | null>(null);
  const [zonaPages, setZonaPages] = useState<{ id: number; uri: string }[]>([]);
  const [zonaPagesLoading, setZonaPagesLoading] = useState(false);
  const [zonaPagesError, setZonaPagesError] = useState<string | null>(null);
  const [downloadedChapterKeys, setDownloadedChapterKeys] = useState<string[]>([]);
  const [downloadingChapterKey, setDownloadingChapterKey] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [downloadRecords, setDownloadRecords] = useState<DownloadedChapterRecord[]>([]);
  const [downloadsRefreshing, setDownloadsRefreshing] = useState(false);
  const [offlineDownloadReader, setOfflineDownloadReader] = useState<{ mangaId: string; title: string; chapter: string; pages: { id: number; uri: string }[]; coverUrl: string | null; sourceType: DownloadedChapterRecord["source_type"] } | null>(null);
  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{ current: number; total: number; chapter: string } | null>(null);
  const batchDownloadCancelRef = useRef(false);
  const [searchResults, setSearchResults] = useState<ZonaTMOResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [recommendations, setRecommendations] = useState<ZonaTMOResult[]>([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(true);
  const [recommendationsError, setRecommendationsError] = useState<string | null>(null);
  const [discoverItems, setDiscoverItems] = useState<ZonaTMOResult[]>([]);
  const [discoverLoading, setDiscoverLoading] = useState(true);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [readingHistory, setReadingHistory] = useState<ReadingProgress[]>([]);
  // La lectura de Hitomi tiene historial/favoritos propios y no debe mezclarse aquí.
  const normalReadingHistory = readingHistory.filter(progress => !progress.manga_id.startsWith("adult-"));
  const [mangaLibrary, setMangaLibrary] = useState<MangaLibraryItem[]>([]);
  const [typeFilter, setTypeFilter] = useState<"all" | "manga" | "manhwa" | "manhua">("all");
  const [collectionFilter, setCollectionFilter] = useState<"all" | CollectionStatus>("all");
  const [sortOrder, setSortOrder] = useState<"source" | "az" | "za">("source");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterDraftGenres, setFilterDraftGenres] = useState<string[]>([]);
  const [filterDraftType, setFilterDraftType] = useState<"all" | "manga" | "manhwa" | "manhua">("all");
  const [filterDraftStatus, setFilterDraftStatus] = useState("all");
  const [filterDraftYear, setFilterDraftYear] = useState("all");
  const [activeGenres, setActiveGenres] = useState<string[]>([]);
  const [activeStatus, setActiveStatus] = useState("all");
  const [activeYear, setActiveYear] = useState("all");
  const [metadataById, setMetadataById] = useState<Record<string, AniListMangaDetails | null>>({});
  const [metadataLoading, setMetadataLoading] = useState(false);
  const metadataByIdRef = useRef(metadataById);
  metadataByIdRef.current = metadataById;
  const [filterCatalogItems, setFilterCatalogItems] = useState<ZonaTMOResult[]>([]);
  const [filterCatalogLoading, setFilterCatalogLoading] = useState(false);
  const [resultsPage, setResultsPage] = useState(1);
  const [readChapterIds, setReadChapterIds] = useState<string[]>([]);

  useEffect(() => {
    if (tab !== "Inicio") return;
    const frame = requestAnimationFrame(() => {
      homeListRef.current?.scrollToOffset({ offset: 0, animated: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, homeScrollRequest]);

  function goToHome() {
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    activeMangaController.current = null;
    setZonaError(null);
    setZonaChapter(null);
    setZonaManga(null);
    setTab("Inicio");
    setHomeScrollRequest(request => request + 1);
  }

  function goToFavorites() {
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    activeMangaController.current = null;
    setZonaError(null);
    setZonaChapter(null);
    setZonaManga(null);
    setTab("Favoritos");
    refreshFavorites();
  }

  async function refreshFollowedList() {
    setFollowedLoading(true);
    try {
      setFollowedItems(await getFollowedManga());
    } finally {
      setFollowedLoading(false);
    }
  }

  async function toggleFollowCurrentManga() {
    if (!zonaManga) return;
    const mangaId = `zonatmo-${zonaManga.id}`;
    if (await isMangaFollowed(mangaId)) {
      await unfollowManga(mangaId);
    } else {
      const latest = getSortedZonaTMOChapters(zonaManga.chapters, "desc")[0];
      await followManga({
        manga_id: mangaId,
        title: zonaManga.title,
        source_url: zonaManga.sourceUrl,
        cover_url: zonaManga.coverUrl,
        latest_chapter_id: latest?.id ?? null,
        latest_chapter_label: latest?.chapterNumber || latest?.title || null,
      });
    }
    await refreshFollowedList();
  }

  async function openFollowedManga(item: FollowedManga) {
    const requestId = ++activeMangaRequest.current;
    const controller = new AbortController();
    activeMangaController.current?.abort();
    activeMangaController.current = controller;
    setZonaLoading(true);
    setZonaError(null);
    try {
      const manga = await getZonaTMOManga(item.source_url, item.title, { signal: controller.signal });
      if (requestId === activeMangaRequest.current) {
        setZonaManga(manga);
        setZonaChapter(null);
        setTab("Inicio");
      }
    } catch (error) {
      if (requestId === activeMangaRequest.current) setZonaError(error instanceof Error ? error.message : "No se pudo abrir el manga.");
    } finally {
      if (requestId === activeMangaRequest.current) setZonaLoading(false);
    }
  }

  async function checkFollowedUpdates() {
    setFollowCheckBusy(true);
    try {
      const followed = await getFollowedManga();
      for (const item of followed) {
        try {
          const manga = await getZonaTMOManga(item.source_url, item.title);
          const sorted = getSortedZonaTMOChapters(manga.chapters, "desc");
          const latest = sorted[0];
          const oldIds = item.latest_chapter_id ? new Set([item.latest_chapter_id]) : new Set<string>();
          const knownNew = JSON.parse(item.new_chapters_json || "[]") as string[];
          const newIds = latest && item.latest_chapter_id && latest.id !== item.latest_chapter_id
            ? sorted.slice(0, sorted.findIndex(ch => ch.id === item.latest_chapter_id)).map(ch => ch.id)
            : knownNew;
          await updateFollowedMangaCheck(item.manga_id, latest?.id ?? item.latest_chapter_id, latest?.chapterNumber || latest?.title || item.latest_chapter_label, Array.from(new Set(newIds)));
        } catch { /* Una obra con error no interrumpe las demás comprobaciones. */ }
      }
      await refreshFollowedList();
    } finally { setFollowCheckBusy(false); }
  }

  function goToFollowed() {
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    setZonaChapter(null);
    setZonaManga(null);
    setTab("Seguidos");
    void refreshFollowedList();
  }

  async function activateAdultAccess() {
    const age = Number(adultAgeInput.trim());
    if (!Number.isInteger(age) || age < 18 || age > 120) { Alert.alert("Acceso restringido", "Debes confirmar que tienes 18 años o más."); return; }
    if (!adultCodeInput.trim()) { Alert.alert("Código requerido", "Introduce el código de activación."); return; }
    setAdultActivationBusy(true);
    try {
      const valid = validateAdultActivationCode(age, adultCodeInput);
      if (!valid) { Alert.alert("Código no válido", "La edad debe ser 18+ y el código debe tener un formato y checksum válidos."); return; }
      await setAdultAccessEnabled(true); setAdultAccessEnabledState(true); setAdultActivationModalVisible(false); setAdultAgeInput(""); setAdultCodeInput("");
      Alert.alert("Activado", "El acceso restringido se habilitó en esta instalación.");
    } catch (error) { Alert.alert("No se pudo activar", error instanceof Error ? error.message : "Error de validación."); }
    finally { setAdultActivationBusy(false); }
  }

  async function deactivateAdultAccess() {
    await setAdultAccessEnabled(false);
    setAdultAccessEnabledState(false);
    if (tabRef.current === "Hentai") setTab("Inicio");
    Alert.alert("Acceso desactivado", "La sección restringida volverá a quedar oculta.");
  }

  function goToAbout() {
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    activeMangaController.current = null;
    setZonaChapter(null);
    setZonaManga(null);
    setTab("Acerca");
  }

  function goToAdultSection() {
    if (!adultAccessEnabled) {
      Alert.alert("Acceso restringido", "Primero debes activar el contenido +18 desde Versión.");
      return;
    }
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    activeMangaController.current = null;
    setZonaChapter(null);
    setZonaManga(null);
    setZonaError(null);
    setSearch("");
    setTab("Hentai");
  }

  async function refreshDownloadsList() {
    setDownloadsRefreshing(true);
    try { setDownloadRecords(await getAllDownloadedChapters()); }
    finally { setDownloadsRefreshing(false); }
  }

  function goToDownloads() {
    activeMangaRequest.current += 1;
    activeMangaController.current?.abort();
    activeMangaController.current = null;
    setZonaError(null);
    setZonaChapter(null);
    setZonaManga(null);
    setTab("Descargas");
    void refreshDownloadsList();
  }


  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    setSearchResults([]);
    setResultsPage(1);
    // Limpia el estado anterior y evita mostrar resultados de otra consulta.
    setSearchError(null);
    setSearchLoading(tabRef.current === "Inicio" && value.trim().length >= 2);
  }, []);

  const retryZonaTmoSearch = useCallback(() => {
    setSearchError(null);
    setSearchLoading(tabRef.current === "Inicio" && search.trim().length >= 2);
    setSearchRetry(value => value + 1);
  }, [search]);

  async function refreshFavorites() {
    setFavoritesLoading(true);
    try {
      const items = await getFavorites();
      setFavorites(items);

    } catch (error) {
      console.error("No se pudieron cargar los favoritos:", error);
    } finally {
      setFavoritesLoading(false);
    }
  }

  useEffect(() => {
    refreshFavorites();
  }, []);

  useEffect(() => {
    if (tab !== "Favoritos") return;
    const controller = new AbortController();
    const missingCovers = favorites.filter(item =>
      item.manga_id.startsWith("zonatmo-") && item.source_url && !item.cover_url &&
      !coverRecoveryAttempted.current.has(item.manga_id)
    );
    if (missingCovers.length === 0) return;

    let nextIndex = 0;
    let recoveredAny = false;
    const recoverNext = async () => {
      while (!controller.signal.aborted) {
        const item = missingCovers[nextIndex++];
        if (!item) return;
        try {
          const manga = await getZonaTMOManga(item.source_url as string, item.title, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (manga.coverUrl) {
            await saveFavorite(item.manga_id, item.title, true, item.source_url as string, manga.coverUrl);
            recoveredAny = true;
          }
          coverRecoveryAttempted.current.add(item.manga_id);
        } catch {
          if (!controller.signal.aborted) coverRecoveryAttempted.current.add(item.manga_id);
        }
      }
    };
    const workerCount = Math.min(3, missingCovers.length);
    void Promise.all(Array.from({ length: workerCount }, () => recoverNext()))
      .then(async () => {
        if (!controller.signal.aborted && recoveredAny) setFavorites(await getFavorites());
      })
      .catch(error => console.warn("No se pudieron recuperar algunas portadas:", error));

    return () => controller.abort();
  }, [tab, favorites]);

  async function refreshPersonalLibrary() {
    try {
      const [history, items] = await Promise.all([getReadingHistory(), getMangaLibrary()]);
      setReadingHistory(history);
      setMangaLibrary(items);
    } catch (error) {
      console.error("No se pudo cargar tu biblioteca personal:", error);
    }
  }

  useEffect(() => {
    refreshPersonalLibrary();
  }, []);

  async function resumeReading(progress: ReadingProgress) {
    const requestId = ++activeMangaRequest.current;
    const savedSourceUrl = progress.source_url
      || mangaLibrary.find(item => item.manga_id === progress.manga_id)?.source_url
      || favorites.find(item => item.manga_id === progress.manga_id)?.source_url;
    if (!savedSourceUrl) {
      setZonaError("Esta lectura antigua no tiene guardado el enlace de la obra. Abre la obra desde la biblioteca una vez para actualizarlo.");
      return;
    }
    activeMangaController.current?.abort();
    const controller = new AbortController();
    activeMangaController.current = controller;
    setZonaLoading(true);
    setZonaError(null);
    try {
      const manga = await getZonaTMOManga(savedSourceUrl, progress.title ?? undefined, { signal: controller.signal });
      if (requestId !== activeMangaRequest.current) return;
      const chapter = manga.chapters.find(item =>
        (item.chapterNumber || item.title) === progress.chapter
      );
      setZonaManga(manga);
      if (chapter) {
        setZonaChapter(chapter);
      } else {
        setZonaChapter(null);
        setZonaError("La obra se abrió, pero ese capítulo ya no aparece en la lista pública de ZonaTMO.");
      }
    } catch (error) {
      if (requestId === activeMangaRequest.current && !controller.signal.aborted) {
        setZonaError(error instanceof Error ? error.message : "No se pudo recuperar tu lectura.");
      }
    } finally {
      if (requestId === activeMangaRequest.current) setZonaLoading(false);
      if (activeMangaController.current === controller) activeMangaController.current = null;
    }
  }

  useEffect(() => {
    let cancelled = false;

    // Cada bloque se actualiza por separado: un fallo en recomendaciones
    // no retrasa ni borra la sección aleatoria, y viceversa.
    getZonaTMORecommendations()
      .then(items => { if (!cancelled) setRecommendations(items.slice(0, 16)); })
      .catch(error => {
        if (!cancelled) setRecommendationsError(
          error instanceof Error ? error.message : "No se pudieron cargar las recomendaciones."
        );
      })
      .finally(() => { if (!cancelled) setRecommendationsLoading(false); });

    getZonaTMORandomPicks(18)
      .then(items => { if (!cancelled) setDiscoverItems(items); })
      .catch(error => {
        if (!cancelled) setDiscoverError(
          error instanceof Error ? error.message : "No se pudo preparar la biblioteca."
        );
      })
      .finally(() => { if (!cancelled) setDiscoverLoading(false); });

    return () => { cancelled = true; };
  }, []);

  function shuffleLibrary() {
    // Mezcla inmediatamente las obras que ya están en memoria: no depende
    // de una nueva respuesta de ZonaTMO para que el botón produzca un cambio.
    if (discoverLoading || discoverItems.length < 2) return;

    const shuffled = [...discoverItems];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const randomIndex = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
    }

    // Garantiza que la lista no conserve exactamente el mismo orden.
    const sameOrder = shuffled.every((item, index) => item.id === discoverItems[index]?.id);
    if (sameOrder) shuffled.push(shuffled.shift() as ZonaTMOResult);

    setSortOrder("source");
    setDiscoverItems(shuffled);
    setSearchError(null);

    // Animación breve del icono y del botón al mezclar.
    shuffleRotation.stopAnimation();
    shuffleRotation.setValue(0);
    Animated.timing(shuffleRotation, {
      toValue: 1,
      duration: 520,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }

  useEffect(() => {
    if (tab !== "Inicio" || search.trim().length < 2) {
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearchLoading(true);
      try {
        const results = await searchZonaTMO(search, partialResults => {
          if (!cancelled) setSearchResults(partialResults);
        }, { signal: controller.signal });
        if (!cancelled) {
          setSearchError(null);
          setSearchResults(results);
        }
      } catch (error) {
        if (!cancelled) setSearchError(
          error instanceof Error ? error.message : "No se pudo buscar en ZonaTMO."
        );
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, tab, searchRetry]);

  useEffect(() => {
    if (!zonaManga || !zonaChapter) return;
    let cancelled = false;
    const controller = new AbortController();
    setZonaPagesLoading(true);
    setZonaPagesError(null);
    setZonaPages([]);
    (async () => {
      try {
        const offlineMangaId = `zonatmo-${zonaManga.id}`;
        const offlineChapterKey = zonaChapter.chapterNumber || zonaChapter.title;
        const offlinePages = getDownloadedChapterPages(offlineMangaId, offlineChapterKey);
        if (offlinePages?.length) {
          if (!cancelled) setZonaPages(offlinePages);
          return;
        }
        // Nueva API como fuente principal. Solo acepta resultados identificados
        // con certeza y que ya incluyan jit + images; en otro caso usa el lector
        // público anterior como respaldo.
        let pages: { id: number; uri: string }[] | null = null;
        try {
          pages = await getZonaTMOApiPagesForChapter(
            zonaChapter.id,
            zonaChapter.chapterNumber || zonaChapter.title.replace(/^Capítulo\s*/i, ""),
            zonaManga.title,
            controller.signal,
          );
        } catch {
          // Un fallo de la API no impide intentar la fuente de respaldo.
        }
        if (!pages?.length) {
          pages = await getZonaTMOChapterPages(zonaChapter.url, { signal: controller.signal });
        }
        if (!cancelled) setZonaPages(pages);
      } catch (error) {
        if (!cancelled) setZonaPagesError(
          error instanceof Error ? error.message : "No se pudieron cargar las páginas."
        );
      } finally {
        if (!cancelled) setZonaPagesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [zonaManga, zonaChapter]);

  const openZonaResult = useCallback(async (item: ZonaTMOResult) => {
    activeMangaController.current?.abort();
    const controller = new AbortController();
    activeMangaController.current = controller;
    const requestId = ++activeMangaRequest.current;
    setZonaLoading(true);
    setZonaError(null);
    setZonaManga(null);
    setZonaChapter(null);
    setZonaPages([]);
    setZonaPagesError(null);
    try {
      const manga = await getZonaTMOManga(item.url, item.title, { signal: controller.signal });
      if (requestId !== activeMangaRequest.current) return;

      await saveMangaLibraryItem(`zonatmo-${item.id}`, manga.title, item.url, manga.coverUrl || item.coverUrl);
      if (requestId !== activeMangaRequest.current) return;

      setMangaLibrary(await getMangaLibrary());
      if (requestId !== activeMangaRequest.current) return;

      setZonaManga(manga);
      setReadChapterIds(await getReadChapterIds(`zonatmo-${manga.id}`));
      if (requestId !== activeMangaRequest.current) return;
      // Mantiene actualizada la portada si la obra ya está en favoritos.
      const favoriteId = `zonatmo-${item.id}`;
      if (favoritesRef.current.some(f => f.manga_id === favoriteId)) {
        await saveFavorite(favoriteId, manga.title, true, item.url, manga.coverUrl);
        if (requestId !== activeMangaRequest.current) return;
        setFavorites(await getFavorites());
      }
    } catch (error) {
      if (requestId === activeMangaRequest.current && !controller.signal.aborted) {
        setZonaError(error instanceof Error ? error.message : "No se pudo abrir esta obra de ZonaTMO.");
      }
    } finally {
      if (requestId === activeMangaRequest.current) setZonaLoading(false);
      if (activeMangaController.current === controller) activeMangaController.current = null;
    }
  }, []);

  const toggleFavorite = useCallback(async (item: ZonaTMOResult) => {
    const id = `zonatmo-${item.id}`;
    if (favoriteActionsInFlight.current.has(id)) return;
    favoriteActionsInFlight.current.add(id);

    const alreadySaved = favoritesRef.current.some(f => f.manga_id === id);
    try {
      await saveFavoriteAndLibrary(id, item.title, !alreadySaved, item.url, item.coverUrl);
      const [updatedFavorites, updatedLibrary] = await Promise.all([
        getFavorites(),
        getMangaLibrary(),
      ]);
      setFavorites(updatedFavorites);
      setMangaLibrary(updatedLibrary);
    } catch (error) {
      setZonaError(error instanceof Error ? error.message : "No se pudo actualizar el favorito.");
    } finally {
      favoriteActionsInFlight.current.delete(id);
    }
  }, []);

  const openFavorite = useCallback(async (item: FavoriteItem) => {
    if (!item.source_url) {
      setZonaError("Este favorito no tiene guardado su enlace. Búscalo otra vez en ZonaTMO y vuelve a guardarlo.");
      return;
    }
    await openZonaResult({
      id: item.manga_id.replace("zonatmo-", ""),
      title: item.title,
      url: item.source_url,
      coverUrl: item.cover_url,
    });
  }, [openZonaResult]);


  const isBusy = zonaLoading || searchLoading || favoritesLoading || (tab === "Inicio" && search.trim().length === 0 && discoverLoading);
  const displayedFavorites = useMemo(
    () => favorites.filter(item => item.manga_id.startsWith("zonatmo-")),
    [favorites],
  );
  const favoriteByMangaId = useMemo(
    () => new Map(favorites.map(item => [item.manga_id, item])),
    [favorites],
  );
  const collectionStatusByMangaId = useMemo(
    () => new Map(mangaLibrary.map(item => [item.manga_id, item.collection_status])),
    [mangaLibrary],
  );
  const baseItems: ZonaTMOResult[] = useMemo(
    () => tab === "Favoritos"
      ? displayedFavorites.map(item => ({
          id: item.manga_id.replace("zonatmo-", ""),
          title: item.title,
          url: item.source_url || "",
          coverUrl: item.cover_url,
        }))
      : search.trim().length === 0 ? (filterCatalogItems.length > 0 ? filterCatalogItems : discoverItems) : searchResults,
    [tab, displayedFavorites, search, discoverItems, searchResults, filterCatalogItems],
  );
  const typeAndCollectionItems = useMemo(() => {
    const filtered = baseItems.filter(item => {
      if (typeFilter !== "all") {
        const category = item.url.match(/\/library\/([^/]+)\//i)?.[1]?.toLowerCase() || "";
        if (category !== typeFilter) return false;
      }
      // Las colecciones personales solo filtran la pestaña Favoritos.
      // Inicio queda como catálogo general, sin filtros de biblioteca personal.
      return tab !== "Favoritos" || collectionFilter === "all" ||
        (collectionStatusByMangaId.get(`zonatmo-${item.id}`) || "none") === collectionFilter;
    });
    if (sortOrder === "source") return filtered;
    return filtered.sort((a, b) => sortOrder === "az"
      ? a.title.localeCompare(b.title, "es")
      : b.title.localeCompare(a.title, "es"));
  }, [baseItems, tab, typeFilter, collectionFilter, collectionStatusByMangaId, sortOrder]);

  const metadataGenres = useMemo(() => Array.from(new Set(
    Object.values(metadataById).flatMap(value => value?.genres || [])
  )).sort((a, b) => a.localeCompare(b, "es")), [metadataById]);
  const metadataYears = useMemo(() => Array.from(new Set(
    Object.values(metadataById).map(value => value?.year).filter((value): value is number => typeof value === "number")
  )).sort((a, b) => b - a), [metadataById]);
  const hasMetadataFilters = activeGenres.length > 0 || activeStatus !== "all" || activeYear !== "all";
  const hasAdvancedFilters = typeFilter !== "all" || hasMetadataFilters;
  const { visibleItems, unknownItems, filterResultItems } = useMemo(() => {
    if (!hasMetadataFilters) {
      return { visibleItems: typeAndCollectionItems, unknownItems: [], filterResultItems: typeAndCollectionItems };
    }

    const visible: ZonaTMOResult[] = [];
    const unknown: ZonaTMOResult[] = [];
    for (const item of typeAndCollectionItems) {
      const metadata = metadataById[item.id];
      const matches = !!metadata &&
        (!activeGenres.length || activeGenres.every(genre => metadata.genres.includes(genre))) &&
        (activeStatus === "all" || metadata.status === activeStatus) &&
        (activeYear === "all" || metadata.year === Number(activeYear));
      if (matches) visible.push(item);

      if (item.id in metadataById && (!metadata ||
        (activeGenres.length > 0 && (!metadata.genres || metadata.genres.length === 0)) ||
        (activeYear !== "all" && metadata.year == null) ||
        (activeStatus !== "all" && metadata.status == null))) {
        unknown.push(item);
      }
    }

    return {
      visibleItems: visible,
      unknownItems: unknown,
      filterResultItems: visible.concat(unknown),
    };
  }, [typeAndCollectionItems, hasMetadataFilters, metadataById, activeGenres, activeStatus, activeYear]);
  const verifiedResultIds = useMemo(() => new Set(visibleItems.map(item => item.id)), [visibleItems]);
  const totalResultPages = Math.max(1, Math.ceil(filterResultItems.length / RESULTS_PER_PAGE));
  const currentResultsPage = Math.min(resultsPage, totalResultPages);
  const paginatedItems = useMemo(() => {
    const start = (currentResultsPage - 1) * RESULTS_PER_PAGE;
    return filterResultItems.slice(start, start + RESULTS_PER_PAGE);
  }, [filterResultItems, currentResultsPage]);
  const metadataPriorityIds = useRef<Set<string>>(new Set());
  metadataPriorityIds.current = new Set(
    (paginatedItems.length > 0 ? paginatedItems : typeAndCollectionItems.slice(0, RESULTS_PER_PAGE))
      .map(item => item.id),
  );

  const handleCatalogOpen = useCallback((item: ZonaTMOResult) => {
    if (tabRef.current === "Favoritos") {
      const favorite = favoritesRef.current.find(entry => entry.manga_id === `zonatmo-${item.id}`);
      if (favorite) void openFavorite(favorite);
      return;
    }
    void openZonaResult(item);
  }, [openFavorite, openZonaResult]);
  const handleCatalogToggleFavorite = useCallback((item: ZonaTMOResult) => {
    void toggleFavorite(item);
  }, [toggleFavorite]);
  const renderCatalogCard = useCallback(({ item }: { item: ZonaTMOResult }) => {
    const favoriteItem = favoriteByMangaId.get(`zonatmo-${item.id}`);
    return (
      <CatalogCard
        item={item}
        coverHeight={Math.max(168, Math.min(246, ((windowWidth - 56) / catalogColumns) * 1.28))}
        cardWidth={catalogColumns === 3 ? "31.5%" : "48%"}
        saved={!!favoriteItem}
        unverified={hasAdvancedFilters && !verifiedResultIds.has(item.id)}
        onOpen={handleCatalogOpen}
        onToggleFavorite={handleCatalogToggleFavorite}
      />
    );
  }, [favoriteByMangaId, hasAdvancedFilters, verifiedResultIds,
    handleCatalogOpen, handleCatalogToggleFavorite, windowWidth]);

  useEffect(() => {
    if (resultsPage !== currentResultsPage) setResultsPage(currentResultsPage);
  }, [resultsPage, currentResultsPage]);

  const similarItems = useMemo(() => {
    if (!hasAdvancedFilters || visibleItems.length > 0 || activeGenres.length === 0) return [];
    return typeAndCollectionItems.filter(item => {
      const metadata = metadataById[item.id];
      return !!metadata && activeGenres.some(genre => metadata.genres.includes(genre));
    }).sort((a, b) => {
      const score = (item: ZonaTMOResult) => metadataById[item.id]?.genres.filter(genre => activeGenres.includes(genre)).length || 0;
      return score(b) - score(a);
    }).slice(0, 6);
  }, [hasAdvancedFilters, visibleItems.length, activeGenres, typeAndCollectionItems, metadataById]);

  useEffect(() => {
    if (!filtersOpen || tab !== "Inicio" || search.trim().length > 0 || filterCatalogItems.length > 0) return;
    let cancelled = false;
    const controller = new AbortController();
    setFilterCatalogLoading(true);
    getZonaTMOCatalog(partial => { if (!cancelled) setFilterCatalogItems(partial); }, { signal: controller.signal })
      .then(items => { if (!cancelled) setFilterCatalogItems(items); })
      .catch(error => { if (!cancelled) setSearchError(error instanceof Error ? error.message : "No se pudo cargar el catálogo para filtrar."); })
      .finally(() => { if (!cancelled) setFilterCatalogLoading(false); });
    return () => {
      cancelled = true;
      controller.abort();
      setFilterCatalogLoading(false);
    };
  }, [filtersOpen, tab, search]);

  useEffect(() => {
    if (tab !== "Inicio" || search.trim().length > 0 || (!filtersOpen && !hasMetadataFilters) || filterCatalogLoading) {
      setMetadataLoading(false);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const pendingUpdates = new Map<string, AniListMangaDetails | null>();
    let updateTimer: ReturnType<typeof setTimeout> | null = null;
    const flushMetadataUpdates = () => {
      if (updateTimer) {
        clearTimeout(updateTimer);
        updateTimer = null;
      }
      if (pendingUpdates.size === 0) return;
      const updates = Array.from(pendingUpdates.entries());
      pendingUpdates.clear();
      setMetadataById(current => {
        let next = current;
        for (const [id, details] of updates) {
          if (Object.prototype.hasOwnProperty.call(next, id) && next[id] === details) continue;
          if (next === current) next = { ...current };
          next[id] = details;
        }
        return next;
      });
    };
    const queueMetadataUpdate = (id: string, details: AniListMangaDetails | null) => {
      pendingUpdates.set(id, details);
      if (!updateTimer) updateTimer = setTimeout(flushMetadataUpdates, 120);
    };

    setMetadataLoading(true);
    void (async () => {
      const cached = await getCachedAniListMangaDetails(baseItems.map(item => item.title));
      if (cancelled) return;

      const cachedById = new Map<string, AniListMangaDetails | null>();
      for (const item of baseItems) {
        const key = normalizeAniListTitle(item.title);
        if (cached.has(key)) cachedById.set(item.id, cached.get(key) ?? null);
      }
      if (cachedById.size > 0) {
        setMetadataById(current => {
          let next = current;
          for (const [id, details] of cachedById) {
            if (Object.prototype.hasOwnProperty.call(next, id) && next[id] === details) continue;
            if (next === current) next = { ...current };
            next[id] = details;
          }
          return next;
        });
      }

      const requests = baseItems.filter(item => {
        const key = normalizeAniListTitle(item.title);
        if (cached.has(key)) return false;
        return !hasCompleteMetadata(metadataByIdRef.current[item.id]);
      });

      await Promise.all(requests.map(item => getAniListMangaDetails(item.title, {
        cacheChecked: true,
        priority: metadataPriorityIds.current.has(item.id) ? 100 : 10,
        signal: controller.signal,
      }).then(details => {
        if (!cancelled) queueMetadataUpdate(item.id, details);
      })));
    })().catch(error => {
      if (!cancelled) console.warn("No se pudo actualizar los metadatos de filtros:", error);
    }).finally(() => {
      if (!cancelled) {
        flushMetadataUpdates();
        setMetadataLoading(false);
      }
    });

    return () => {
      cancelled = true;
      controller.abort();
      flushMetadataUpdates();
    };
  // Al cambiar de criterios, la cola cancela solicitudes sin consumidores y
  // descarta respuestas tardías de esta vista.
  }, [filtersOpen, hasMetadataFilters, tab, search, filterCatalogLoading, baseItems, activeGenres, activeStatus, activeYear, typeFilter]);

  useEffect(() => {
    setResultsPage(1);
  }, [tab, search, typeFilter, activeGenres, activeStatus, activeYear, collectionFilter, sortOrder]);

  // El botón físico/gestual de Android recorre la navegación local de MangaBox
    const refreshDownloadedChapters = useCallback(() => {
  if (zonaManga) setDownloadedChapterKeys(getDownloadedChapterKeys(`zonatmo-${zonaManga.id}`));
}, [zonaManga]);

useEffect(() => {
  refreshDownloadedChapters();
}, [refreshDownloadedChapters]);

const handleDownloadChapter = useCallback(async (chapter: ZonaTMOChapter) => {
  if (!zonaManga || downloadingChapterKey || batchDownloadProgress) return;
  const key = chapter.chapterNumber || chapter.title;
  setDownloadingChapterKey(key);
  setDownloadProgress({ completed: 0, total: 0 });
  try {
    let pages: { id: number; uri: string }[] | null = null;
    try {
      pages = await getZonaTMOApiPagesForChapter(
        chapter.id,
        chapter.chapterNumber || chapter.title.replace(/^Capítulo\s*/i, ""),
        zonaManga.title,
      );
    } catch { /* fallback público */ }
    if (!pages?.length) pages = await getZonaTMOChapterPages(chapter.url);
    await downloadChapterPages(`zonatmo-${zonaManga.id}`, key, pages, setDownloadProgress);
    setDownloadedChapterKeys(getDownloadedChapterKeys(`zonatmo-${zonaManga.id}`));
  } catch (error) {
    if (!(error instanceof OfflineDownloadCancelledError)) setZonaPagesError(error instanceof Error ? error.message : "No se pudo descargar el capítulo.");
  } finally {
    setDownloadingChapterKey(null);
    setDownloadProgress(null);
  }
}, [zonaManga, downloadingChapterKey, batchDownloadProgress]);

const handleDownloadSelectedChapters = useCallback(async (chapters: ZonaTMOChapter[]) => {
  if (!zonaManga || !chapters.length || downloadingChapterKey || batchDownloadProgress) return;
  const mangaId = `zonatmo-${zonaManga.id}`;
  const downloadedKeys = new Set(getDownloadedChapterKeys(mangaId));
  const queue = chapters.filter(chapter => !downloadedKeys.has(chapter.chapterNumber || chapter.title));
  if (!queue.length) return;
  batchDownloadCancelRef.current = false;
  let completed = 0;
  try {
    for (const chapter of queue) {
      if (batchDownloadCancelRef.current) break;
      const key = chapter.chapterNumber || chapter.title;
      setDownloadingChapterKey(key);
      setDownloadProgress({ completed: 0, total: 0 });
      setBatchDownloadProgress({ current: completed + 1, total: queue.length, chapter: key });
      let pages: { id: number; uri: string }[] | null = null;
      try {
        pages = await getZonaTMOApiPagesForChapter(chapter.id, chapter.chapterNumber || chapter.title.replace(/^Capítulo\s*/i, ""), zonaManga.title);
      } catch { /* fallback público */ }
      if (!pages?.length) pages = await getZonaTMOChapterPages(chapter.url);
      await downloadChapterPages(mangaId, key, pages, setDownloadProgress);
      completed += 1;
      setDownloadedChapterKeys(getDownloadedChapterKeys(mangaId));
    }
  } catch (error) {
    if (!(error instanceof OfflineDownloadCancelledError)) setZonaPagesError(error instanceof Error ? error.message : "La cola de descargas se detuvo por un error.");
  } finally {
    setDownloadingChapterKey(null);
    setDownloadProgress(null);
    setBatchDownloadProgress(null);
    batchDownloadCancelRef.current = false;
    setDownloadedChapterKeys(getDownloadedChapterKeys(mangaId));
  }
}, [zonaManga, downloadingChapterKey, batchDownloadProgress]);

const cancelBatchDownloads = useCallback(() => {
  batchDownloadCancelRef.current = true;
  if (zonaManga && downloadingChapterKey) {
    void cancelChapterDownload(`zonatmo-${zonaManga.id}`, downloadingChapterKey);
  }
}, [zonaManga, downloadingChapterKey]);

const handleCancelChapterDownload = useCallback((chapter: ZonaTMOChapter) => {
  if (!zonaManga) return;
  void cancelChapterDownload(`zonatmo-${zonaManga.id}`, chapter.chapterNumber || chapter.title);
}, [zonaManga]);

const handleDeleteDownload = useCallback(async (chapter: ZonaTMOChapter) => {
  if (!zonaManga) return;
  const key = chapter.chapterNumber || chapter.title;
  await deleteDownloadedChapter(`zonatmo-${zonaManga.id}`, key);
  setDownloadedChapterKeys(getDownloadedChapterKeys(`zonatmo-${zonaManga.id}`));
}, [zonaManga]);


  // antes de permitir que el sistema cierre la aplicación.
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (filtersOpen) {
        setFiltersOpen(false);
        return true;
      }

      if (showVersionHistory) {
        setShowVersionHistory(false);
        return true;
      }

      // Desde el lector se vuelve a la lista de capítulos de la misma obra.
  if (zonaChapter && zonaManga) {
        setZonaChapter(null);
        void refreshPersonalLibrary();
        return true;
      }

      // Desde la ficha se vuelve a la pestaña desde la que se abrió la obra.
      if (zonaManga) {
        setZonaManga(null);
        setZonaChapter(null);
        setZonaError(null);
        return true;
      }

      // Si una obra todavía está cargando, cancelar esa navegación pendiente.
      if (zonaLoading) {
        activeMangaRequest.current += 1;
        setZonaLoading(false);
        setZonaError(null);
        return true;
      }

      if (tab !== "Inicio") {
        setTab("Inicio");
        setZonaError(null);
        setHomeScrollRequest(request => request + 1);
        return true;
      }

      if (search.trim()) {
        handleSearchChange("");
        return true;
      }

      if (zonaError) {
        setZonaError(null);
        return true;
      }

      // En la pantalla principal, sin historial interno, Android conserva
      // su comportamiento normal y puede salir de la aplicación.
      return false;
    });

    return () => subscription.remove();
  }, [
    filtersOpen,
    showVersionHistory,
    zonaChapter,
    zonaManga,
    zonaLoading,
    zonaError,
    tab,
    search,
  ]);

  if (zonaChapter && zonaManga) {
    // La navegación del lector usa el mismo orden numérico ascendente
    // que aparece por defecto en la lista de capítulos.
    const orderedChapters = getSortedZonaTMOChapters(zonaManga.chapters, "asc");
    if (zonaPagesLoading) {
      return (
        <SafeAreaView style={styles.container}>
          <View style={styles.loadingScreen}>
            <MangaLoadingIndicator size={48} />
            <Text style={styles.empty}>Cargando páginas del capítulo…</Text>
          </View>
        </SafeAreaView>
      );
    }
    if (zonaPagesError) {
      return (
        <SafeAreaView style={styles.container}>
          <Text style={styles.empty}>{zonaPagesError}</Text>
          <Pressable onPress={() => setZonaChapter(null)}><Text style={styles.backText}>‹ Volver a capítulos</Text></Pressable>
        </SafeAreaView>
      );
    }
    if (zonaPages.length > 0) {
      const chapterIndex = orderedChapters.findIndex(c => c.id === zonaChapter.id);
      return (
        <ReaderScreen
          key={`zonatmo-${zonaManga.id}-${zonaChapter.id}`}
          mangaId={`zonatmo-${zonaManga.id}`}
          chapter={zonaChapter.chapterNumber || zonaChapter.title}
          title={zonaManga.title}
          pages={zonaPages}
          sourceUrl={zonaManga.sourceUrl}
          coverUrl={zonaManga.coverUrl}
          onChapterCompleted={async () => {
            setReadChapterIds(await getReadChapterIds(`zonatmo-${zonaManga.id}`));
            await refreshPersonalLibrary();
          }}
          onBack={() => { setZonaChapter(null); refreshPersonalLibrary(); }}
          hasPreviousChapter={chapterIndex > 0}
          hasNextChapter={chapterIndex >= 0 && chapterIndex < orderedChapters.length - 1}
          onPreviousChapter={() => {
            if (chapterIndex > 0) setZonaChapter(orderedChapters[chapterIndex - 1]);
          }}
          onNextChapter={async () => {
            if (chapterIndex >= 0 && chapterIndex < orderedChapters.length - 1) {
              // Avanzar confirma como leído el capítulo que se está dejando.
              // Volver al capítulo anterior nunca elimina esta marca.
              await markChapterRead(
                `zonatmo-${zonaManga.id}`,
                zonaChapter.chapterNumber || zonaChapter.title,
              );
              setReadChapterIds(await getReadChapterIds(`zonatmo-${zonaManga.id}`));
              setZonaChapter(orderedChapters[chapterIndex + 1]);
              await refreshPersonalLibrary();
            }
          }}
        />
      );
    }
  }

  if (zonaManga && !zonaChapter) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ZonaTMOChapterScreen
          mangaTitle={zonaManga.title}
          coverUrl={zonaManga.coverUrl}
          description={zonaManga.description}
          chapters={zonaManga.chapters}
          readChapterIds={readChapterIds}
          loading={false}
          error={null}
          onSelectChapter={setZonaChapter}
          downloadedChapterKeys={downloadedChapterKeys}
          downloadingChapterKey={downloadingChapterKey}
          downloadProgress={downloadProgress}
          onDownloadChapter={handleDownloadChapter}
          onCancelDownload={handleCancelChapterDownload}
          onDownloadSelectedChapters={handleDownloadSelectedChapters}
          batchDownloadProgress={batchDownloadProgress}
          onCancelBatchDownloads={cancelBatchDownloads}
          onDeleteDownload={handleDeleteDownload}
          onBack={() => setZonaManga(null)}
          isFavorite={favorites.some(item => item.manga_id === `zonatmo-${zonaManga.id}`)}
          onToggleFavorite={() => {
            void toggleFavorite({
              id: zonaManga.id,
              title: zonaManga.title,
              url: zonaManga.sourceUrl,
              coverUrl: zonaManga.coverUrl,
            });
          }}
          isFollowed={followedItems.some(item => item.manga_id === `zonatmo-${zonaManga.id}`)}
          onToggleFollow={() => { void toggleFollowCurrentManga(); }}
        />
        <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />
      </SafeAreaView>
    );
  }

  if (tab === "Hentai") {
    if (!adultAccessEnabled) {
      return (
        <SafeAreaView style={styles.container}>
          <StatusBar barStyle="light-content" />
          <View style={styles.loadingScreen}><Text style={styles.empty}>El acceso +18 está desactivado.</Text></View>
        </SafeAreaView>
      );
    }
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <AdultSectionScreen onReaderVisibilityChange={setAdultReaderOpen} onDownloadsChanged={() => { void refreshDownloadsList(); }} />
        {!adultReaderOpen && <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />}
      </SafeAreaView>
    );
  }

  if (tab === "Seguidos") {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.followedContent} showsVerticalScrollIndicator={false}>
          <View style={styles.followedHeader}>
            <View style={styles.followedHeadingCopy}>
              <Text style={styles.followedKicker}>TU BIBLIOTECA</Text>
              <Text style={styles.followedTitle}>Mangas seguidos</Text>
              <Text style={styles.followedSubtitle}>Novedades de las obras que sigues</Text>
            </View>
            <Pressable onPress={() => void checkFollowedUpdates()} disabled={followCheckBusy || followedItems.length === 0} style={({ pressed }) => [styles.followCheckButton, (pressed && !followCheckBusy) && { opacity: 0.82, transform: [{ scale: 0.96 }] }, (followCheckBusy || followedItems.length === 0) && styles.actionDisabled]} accessibilityRole="button" accessibilityLabel="Buscar novedades de mangas seguidos">
              <Animated.View style={{ transform: [{ rotate: followRefreshRotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }}>
                <RefreshCw size={17} color={COLORS.primary} />
              </Animated.View>
              <Text style={styles.followCheckText}>{followCheckBusy ? "Comprobando…" : "Actualizar"}</Text>
            </Pressable>
          </View>
          {followCheckBusy && <View style={styles.followStatus}><MangaLoadingIndicator size={18} /><Text style={styles.followStatusText}>Revisando novedades…</Text></View>}
          {followedLoading ? (
            <View style={styles.followEmptyCard}><MangaLoadingIndicator size={28} /><Text style={styles.followEmptyTitle}>Cargando tus seguidos</Text><Text style={styles.followEmptyText}>Estamos preparando tu lista.</Text></View>
          ) : followedItems.length === 0 ? (
            <View style={styles.followEmptyCard}>
              <View style={styles.followEmptyIcon}><Bell size={27} color={COLORS.primary} /></View>
              <Text style={styles.followEmptyTitle}>Aún no sigues ninguna obra</Text>
              <Text style={styles.followEmptyText}>Sigue un manga desde su ficha para consultar aquí los capítulos nuevos que se detecten.</Text>
              <Pressable style={styles.followEmptyAction} onPress={goToHome}><Text style={styles.followEmptyActionText}>Explorar mangas</Text></Pressable>
            </View>
          ) : followedItems.map(item => {
            let newIds: string[] = [];
            try { newIds = JSON.parse(item.new_chapters_json || "[]"); } catch {}
            return <View key={item.manga_id} style={styles.followCard}>
              <View style={styles.followCover}>
                {item.cover_url ? <Image source={{ uri: item.cover_url }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Bell size={24} color="#77717E" />}
              </View>
              <View style={styles.followCardInfo}>
                <Text style={styles.followCardTitle} numberOfLines={2}>{item.title}</Text>
                <Text style={styles.followLatest} numberOfLines={1}>Último capítulo: {item.latest_chapter_label || "Sin datos"}</Text>
                <View style={[styles.followUpdateBadge, newIds.length ? styles.followUpdateBadgeNew : styles.followUpdateBadgeQuiet]}>
                  <Text style={[styles.followUpdateText, newIds.length ? styles.followUpdateTextNew : styles.followUpdateTextQuiet]} numberOfLines={1}>{newIds.length ? `${newIds.length} capítulo(s) nuevo(s)` : "Sin novedades detectadas"}</Text>
                </View>
                <View style={styles.followActions}>
                  <Pressable style={styles.followOpenButton} onPress={() => void openFollowedManga(item)}><Text style={styles.followOpenText}>Ver capítulos</Text></Pressable>
                  <Pressable style={styles.followRemoveButton} onPress={() => Alert.alert("Dejar de seguir", `¿Dejar de seguir ${item.title}?`, [{ text: "Cancelar", style: "cancel" }, { text: "Dejar de seguir", style: "destructive", onPress: async () => { await unfollowManga(item.manga_id); await refreshFollowedList(); } }])} accessibilityRole="button" accessibilityLabel={`Dejar de seguir ${item.title}`}><Text style={styles.followRemoveText}>Quitar</Text></Pressable>
                </View>
              </View>
            </View>;
          })}
        </ScrollView>
        <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />
      </SafeAreaView>
    );
  }

  if (offlineDownloadReader) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ReaderScreen
          key={`offline-${offlineDownloadReader.mangaId}-${offlineDownloadReader.chapter}`}
          mangaId={offlineDownloadReader.mangaId}
          title={offlineDownloadReader.title}
          chapter={offlineDownloadReader.chapter}
          pages={offlineDownloadReader.pages}
          coverUrl={offlineDownloadReader.coverUrl}
          imageReferer={offlineDownloadReader.sourceType === "adult-tmohentai" ? "https://zonatmo.net/" : offlineDownloadReader.sourceType === "adult-hitomi" ? "https://hitomi.la/" : "https://zonatmo.org/"}
          performanceMode={offlineDownloadReader.sourceType === "adult-hitomi" ? "hitomi" : "normal"}
          onBack={() => setOfflineDownloadReader(null)}
        />
      </SafeAreaView>
    );
  }

  if (tab === "Descargas") {
    const libraryById = new Map(mangaLibrary.map(item => [item.manga_id, item]));
    const favoritesById = new Map(favorites.map(item => [item.manga_id, item]));
    const totalBytes = downloadRecords.reduce((sum, item) => sum + item.size_bytes, 0);
    const formatBytes = (bytes: number) => bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.downloadsContent} showsVerticalScrollIndicator={false}>
          <View style={styles.downloadsHeader}>
            <View style={styles.downloadsIcon}><Download size={25} color={COLORS.primary} /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.downloadsKicker}>BIBLIOTECA OFFLINE</Text>
              <Text style={styles.downloadsTitle}>Mis descargas</Text>
            </View>
            <Pressable onPress={() => void refreshDownloadsList()} style={styles.downloadRefreshButton} accessibilityLabel="Actualizar descargas">
              <RefreshCw size={18} color={COLORS.primary} />
            </Pressable>
          </View>
          <View style={styles.storageCard}>
            <HardDrive size={19} color={COLORS.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.storageLabel}>ALMACENAMIENTO UTILIZADO</Text>
              <Text style={styles.storageValue}>{formatBytes(totalBytes)}</Text>
              <Text style={styles.storageSub}>{downloadRecords.length} capítulos · {downloadRecords.reduce((sum, item) => sum + item.page_count, 0)} páginas</Text>
            </View>
            {downloadRecords.length > 0 && <Pressable onPress={() => Alert.alert("Eliminar todas las descargas", "Se eliminarán todos los capítulos guardados en este dispositivo. Esta acción no se puede deshacer.", [{ text: "Cancelar", style: "cancel" }, { text: "Eliminar todo", style: "destructive", onPress: async () => { await deleteAllDownloadedChapters(); setDownloadRecords([]); } }])} style={styles.deleteAllButton}><Trash2 size={16} color="#FF7777" /><Text style={styles.deleteAllText}>Vaciar</Text></Pressable>}
          </View>
          {downloadsRefreshing && <Text style={styles.downloadsHint}>Actualizando descargas…</Text>}
          {downloadRecords.length === 0 ? (
            <View style={styles.downloadsEmpty}>
              {downloadsRefreshing ? <MangaLoadingIndicator size={30} /> : <View style={styles.downloadEmptyIcon}><Download size={28} color={COLORS.primary} /></View>}
              <Text style={styles.downloadsEmptyTitle}>{downloadsRefreshing ? "Revisando tus descargas" : "Todavía no tienes capítulos"}</Text>
              <Text style={styles.downloadsEmptyText}>{downloadsRefreshing ? "Cargando los capítulos guardados en este dispositivo…" : "Descarga capítulos desde la lista de capítulos de cualquier manga y aparecerán aquí para leerlos sin internet."}</Text>
              {!downloadsRefreshing && <Pressable style={styles.downloadsGoHome} onPress={goToHome}><Text style={styles.downloadsGoHomeText}>Explorar mangas</Text></Pressable>}
            </View>
          ) : downloadRecords.map((record, index) => {
            const library = libraryById.get(record.manga_id);
            const favorite = favoritesById.get(record.manga_id);
            const title = record.title || library?.title || favorite?.title || record.manga_id.replace(/^zonatmo-/, "Manga");
            const cover = record.cover_url || library?.cover_url || favorite?.cover_url;
            const isAdultDownload = record.source_type === "adult-hitomi" || record.source_type === "adult-tmohentai";
            const downloadScale = getResponsiveScale(windowWidth);
            return (
              <View key={`${record.manga_id}-${record.chapter}-${index}`} style={styles.downloadItem}>
                <Pressable style={styles.downloadItemOpen} onPress={() => {
                  const pages = getDownloadedChapterPages(record.manga_id, record.chapter);
                  if (!pages?.length) { Alert.alert("Descarga incompleta", "No se encontraron las páginas guardadas de este capítulo."); return; }
                  setOfflineDownloadReader({ mangaId: record.manga_id, title, chapter: record.chapter_title || record.chapter, pages, coverUrl: cover ?? null, sourceType: record.source_type });
                }} accessibilityRole="button" accessibilityLabel={`Leer ${title} sin conexión`}>
                  <View style={styles.downloadCover}>
                    {cover ? <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Text style={styles.downloadCoverLetter}>{title.charAt(0)}</Text>}
                  </View>
                  <View style={styles.downloadItemInfo}>
                    <Text style={[styles.downloadMangaTitle, { fontSize: scaledSize(12, downloadScale, 11, 13), lineHeight: scaledSize(16, downloadScale, 15, 18) }]} numberOfLines={2}>{title}</Text>
                    <Text style={[styles.downloadChapterTitle, { fontSize: scaledSize(10, downloadScale, 9, 11) }]}>{record.chapter_title || `Capítulo ${record.chapter}`}</Text>
                    {isAdultDownload && <View style={styles.downloadAdultBadge}><Flame size={10} color={COLORS.primary} /><Text style={styles.downloadAdultBadgeText}>18+ · {record.source_type === "adult-tmohentai" ? "TMOHENTAI" : "HITOMI"}</Text></View>}
                    <Text style={styles.downloadMeta}>{record.page_count} páginas · {formatBytes(record.size_bytes)}</Text>
                    <View style={styles.downloadOfflineBadge}><Text style={styles.downloadOfflineText}>✓ DISPONIBLE SIN INTERNET</Text></View>
                  </View>
                </Pressable>
                <Pressable style={styles.downloadDeleteButton} onPress={() => Alert.alert("Eliminar capítulo", `¿Eliminar ${record.chapter_title || `Capítulo ${record.chapter}`} de tus descargas?`, [{ text: "Cancelar", style: "cancel" }, { text: "Eliminar", style: "destructive", onPress: async () => { await deleteDownloadedChapter(record.manga_id, record.chapter); await refreshDownloadsList(); } }])} accessibilityLabel={`Eliminar capítulo ${record.chapter}`}>
                  <Trash2 size={18} color="#FF7777" />
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />
      </SafeAreaView>
    );
  }

  if (tab === "Acerca") {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.aboutContent}>
          <BrandHeader width={windowWidth} height={windowHeight} />
          <View style={styles.aboutHero}>
            <View style={styles.aboutHeroTop}>
              <View style={styles.aboutLogoMark}><FlaskConical size={23} color={COLORS.primary} /></View>
              <View style={styles.aboutHeroText}>
                <Text style={styles.aboutEyebrow}>TU BIBLIOTECA DE MANGA</Text>
                <Text style={styles.aboutTitle}>Acerca de MangaBox</Text>
              </View>
            </View>
            <View style={styles.aboutVersionPill}>
              <Text style={styles.aboutVersion}>VERSIÓN 2.6.17  ·  BUILD 36</Text>
              <View style={styles.aboutCurrentDot} />
              <Text style={styles.aboutCurrentLabel}>ACTUAL</Text>
            </View>
            <Text style={styles.aboutHeroCaption}>Una experiencia de lectura organizada, personal y siempre a mano.</Text>
          </View>
          <View style={styles.aboutCard}>
            <View style={styles.aboutCardHeading}>
              <View style={styles.aboutHeadingIcon}><Download size={17} color={COLORS.primary} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.aboutSectionTitle}>Novedades de esta compilación</Text>
                <Text style={styles.aboutSectionCaption}>Versión 2.6.17 · Compilación 36</Text>
              </View>
              <View style={styles.aboutNewPill}><Text style={styles.aboutNewPillText}>NUEVO</Text></View>
            </View>
            <View style={styles.aboutFeatureRow}><Text style={styles.aboutFeatureBullet}>01</Text><Text style={styles.aboutFeatureText}>Se corrige la inicialización de SQLite: ahora se crean las tablas de páginas y géneros de TMOHentai que faltaban.</Text></View>
            <View style={styles.aboutFeatureDivider} />
            <View style={styles.aboutFeatureRow}><Text style={styles.aboutFeatureBullet}>02</Text><Text style={styles.aboutFeatureText}>Se agregan índices para acelerar la consulta de páginas guardadas y la lista de géneros.</Text></View>
            <View style={styles.aboutFeatureDivider} />
            <View style={styles.aboutFeatureRow}><Text style={styles.aboutFeatureBullet}>03</Text><Text style={styles.aboutFeatureText}>Se valida la caché JSON del catálogo y se descartan entradas dañadas o incompatibles sin interrumpir la pantalla.</Text></View>
            <View style={styles.aboutFeatureDivider} />
            <View style={styles.aboutFeatureRow}><Text style={styles.aboutFeatureBullet}>04</Text><Text style={styles.aboutFeatureText}>La migración es repetible y conserva los datos existentes; se actualiza la compilación a Build 36.</Text></View>
          </View>
          <View style={styles.aboutCard}>
            <View style={styles.aboutCardHeading}>
              <View style={styles.aboutHeadingIcon}><Flame size={17} color={COLORS.primary} /></View>
              <View style={{ flex: 1 }}><Text style={styles.aboutSectionTitle}>Contenido restringido +18</Text><Text style={styles.aboutSectionCaption}>Control de acceso de esta instalación</Text></View>
            </View>
            <Text style={styles.aboutBody}>Esta opción permanece oculta y desactivada por defecto. Para habilitarla se requiere confirmar una edad de 18+ y validar un código local de activación. La sección Hentai se muestra únicamente después de activar el acceso.</Text>
            <View style={styles.adultAccessStatus}><Text style={styles.adultAccessStatusText}>{adultAccessEnabled ? "ACTIVADO EN ESTA INSTALACIÓN" : "DESACTIVADO · OCULTO"}</Text></View>
            {adultAccessEnabled ? (
              <Pressable style={styles.adultAccessButtonSecondary} onPress={() => { void deactivateAdultAccess(); }}><Text style={styles.adultAccessButtonSecondaryText}>Desactivar acceso +18</Text></Pressable>
            ) : (
              <Pressable style={styles.adultAccessButton} onPress={() => setAdultActivationModalVisible(true)}><Text style={styles.adultAccessButtonText}>Activar contenido +18</Text></Pressable>
            )}
          </View>
          <View style={styles.aboutCard}>
            <Text style={styles.aboutSectionTitle}>Equipo del proyecto</Text>
            <View style={styles.creditRow}>
              <Text style={styles.creditRole}>PROGRAMADOR</Text>
              <Text style={styles.creditName}>ChatGPT · OpenAI</Text>
            </View>
            <View style={styles.creditDivider} />
            <View style={styles.creditRow}>
              <Text style={styles.creditRole}>ANALISTA Y PROGRAMADOR</Text>
              <Text style={styles.creditName}>Yochi</Text>
            </View>
          </View>
          <Pressable
            style={styles.versionHistoryButton}
            onPress={() => setShowVersionHistory(current => !current)}
            accessibilityRole="button"
            accessibilityLabel={showVersionHistory ? "Ocultar historial de versiones" : "Mostrar historial de versiones"}
          >
            <Text style={styles.versionHistoryButtonText}>
              {showVersionHistory ? "Ocultar historial de versiones" : "Historial de versiones"}
            </Text>
            <Text style={styles.versionHistoryButtonIcon}>{showVersionHistory ? "−" : "+"}</Text>
          </Pressable>
          {showVersionHistory && (
            <View style={styles.aboutCard}>
              <Text style={styles.aboutSectionTitle}>Historial de versiones</Text>
              <Text style={styles.versionHistoryTitle}>Versión 2.6.16 · Compilación 35</Text>
              <Text style={styles.aboutBody}>• Se optimiza el renderizado de la cuadrícula y la ventana de celdas de FlatList para reducir trabajo durante el desplazamiento.</Text>
              <Text style={styles.aboutBody}>• Se incorpora caché persistente de portadas para reducir cargas repetidas.</Text>
              <Text style={styles.aboutBody}>• Se reorganiza Acerca de para destacar únicamente las novedades de la versión actual.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 2.6.15 · Compilación 34</Text>
              <Text style={styles.aboutBody}>• Descargas de Hitomi y TMOHentai integradas en la biblioteca offline general, con distintivo 18+ y apertura sin conexión.</Text>
              <Text style={styles.aboutBody}>• Se conservan portada, título, capítulo, páginas y tamaño; las descargas se pueden eliminar desde la biblioteca.</Text>
              <Text style={styles.aboutBody}>• Se incorpora escala adaptable para mejorar la consistencia de textos e iconos en distintas pantallas.</Text>
              <Text style={styles.aboutBody}>• Zona H incorpora filtros de etiquetas para TMOHentai y carga progresiva de resultados.</Text>
              <Text style={styles.aboutBody}>• Se rediseña la pantalla Acerca de MangaBox y se actualizan los identificadores de compilación a 34.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 2.5.4 · Compilación 12</Text>
              <Text style={styles.aboutBody}>• Nueva sección Descargas: lista de capítulos offline, almacenamiento ocupado, número de páginas y tamaño por capítulo.</Text>
              <Text style={styles.aboutBody}>• Se pueden eliminar capítulos individualmente o vaciar todas las descargas, con confirmación.</Text>
              <Text style={styles.aboutBody}>• Descargas integradas en la navegación inferior y actualización de la lista.</Text>
              <Text style={styles.aboutBody}>• Botón para agregar o quitar mangas de Favoritos directamente desde la sección Sinopsis, sin volver al catálogo.</Text>
              <Text style={styles.aboutBody}>• Corrección de la interacción del lector: el gesto de arrastre no interfiere con el desplazamiento vertical cuando la imagen está al 100 %; al ampliar, permite mover la imagen.</Text>
              <Text style={styles.aboutBody}>• React Native Gesture Handler 3.4.0 alineado con React Native 0.88. Se corrigió la resolución del módulo mediante instalación limpia de dependencias.</Text>
              <Text style={styles.aboutBody}>• Se mantiene estable el área de lectura cuando la interfaz se oculta o reaparece; evita cambios de tamaño de FlatList durante desplazamientos rápidos.</Text>
              <Text style={styles.aboutBody}>• El ajuste de alturas de páginas espera a que termine la inercia, reduciendo saltos al subir rápidamente.</Text>
              <Text style={styles.aboutBody}>• Búsqueda del catálogo con debounce de 300 ms y cancelación de consultas anteriores.</Text>
              <Text style={styles.aboutBody}>• Mejor rendimiento de la cuadrícula mediante memoización de tarjetas y listas.</Text>
              <Text style={styles.aboutBody}>• Paginación de 24 obras por página, incluida la búsqueda.</Text>
              <Text style={styles.aboutBody}>• Consultas de AniList optimizadas para filtros de género, año y estado, manteniendo ZonaTMO como fuente de títulos y sinopsis.</Text>
              <Text style={styles.aboutBody}>• Aviso visual «BETA» en Filtros avanzados para explicar que la función sigue en pruebas.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 2.2.3 · Compilación 8</Text>
              <Text style={styles.aboutBody}>• Lector más estable: restauración de la página guardada en una sola ejecución para evitar saltos al cargar dimensiones de imágenes.</Text>
              <Text style={styles.aboutBody}>• Desplazamiento vertical con desaceleración natural de la plataforma.</Text>
              <Text style={styles.aboutBody}>• Sin rebote ni sobre desplazamiento en los extremos del capítulo; el botón «Siguiente» se desactiva en la última página.</Text>
              <Text style={styles.aboutBody}>• Icono de actualizar/mezclar reemplazado por RefreshCw de Lucide, manteniendo la animación.</Text>
              <Text style={styles.aboutBody}>• Prioridad a metadatos en español: ZonaTMO conserva título y sinopsis de su ficha; MangaDex usa es-la/es y AniList aporta géneros, año y estado sin introducir sinopsis en inglés.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 2.2.2 · Compilación 6</Text>
              <Text style={styles.aboutBody}>• Paginación de filtros: 24 obras por página con controles Anterior y Siguiente.</Text>
              <Text style={styles.aboutBody}>• Caché persistente en SQLite para el catálogo de ZonaTMO y los metadatos de AniList.</Text>
              <Text style={styles.aboutBody}>• Al cambiar género, estado, año o tipo, se invalida la consulta anterior y se ignoran sus respuestas tardías.</Text>
              <Text style={styles.aboutBody}>• Resultados de filtros con la misma cuadrícula visual de la biblioteca principal.</Text>
              <Text style={styles.aboutBody}>• Las colecciones «Quiero», «Leyendo», «Listo» y «Dejé» se sincronizan con Favoritos.</Text>
              <Text style={styles.aboutBody}>• Indicador de carga SVG y control «Mezclar» con icono vectorial para una apariencia consistente entre Android e iOS.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 1.2.1</Text>
              <Text style={styles.aboutBody}>• Indicador de carga con estilo visual de MangaBox.</Text>
              <Text style={styles.aboutBody}>• Actualizaciones de compatibilidad de Expo y ajustes generales de estabilidad.</Text>
              <Text style={styles.aboutBody}>• Limpieza automática de títulos y AniList como respaldo cuando ZonaTMO no proporciona correctamente el nombre de la obra.</Text>
              <Text style={styles.aboutBody}>• Mejoras en la actualización del progreso al completar capítulos y sincronización de las barras con el historial y la biblioteca local.</Text>
              <Text style={styles.versionHistoryTitle}>Versión 1.0.0</Text>
              <Text style={styles.aboutBody}>• Interfaz adaptable: encabezado reorganizado para distintos tamaños de pantalla.</Text>
              <Text style={styles.aboutBody}>• Barra inferior renovada con iconos Lucide para Inicio, Favoritos y Versión.</Text>
              <Text style={styles.aboutBody}>• Navegación inferior disponible también en la lista de capítulos, sin aparecer dentro del lector.</Text>
              <Text style={styles.aboutBody}>• Lector optimizado para un desplazamiento más fluido y mejor adaptación a teléfonos y tabletas.</Text>
              <Text style={styles.aboutBody}>• Zoom multitáctil libre con dos dedos, para ampliar y explorar cualquier zona de la página.</Text>
              <Text style={styles.aboutBody}>• Mejoras en los gestos y en la interacción entre zoom y desplazamiento.</Text>
            </View>
          )}

          <View style={styles.aboutCard}>
            <Text style={styles.aboutSectionTitle}>Rendimiento y tecnología</Text>
            <Text style={styles.aboutBody}>MangaBox utiliza almacenamiento local para conservar favoritos, colecciones e historial de lectura. Las consultas de búsqueda se agrupan con una pequeña espera para evitar solicitudes innecesarias.</Text>
            <Text style={styles.aboutBody}>Fuente de catálogo: ZonaTMO. La disponibilidad de obras, capítulos e imágenes depende de su sitio y sus servidores.</Text>
          </View>
          <Text style={styles.aboutFooter}>Hecho para leer, organizar y disfrutar.</Text>
        </ScrollView>
        <Modal visible={adultActivationModalVisible} transparent animationType="fade" onRequestClose={() => setAdultActivationModalVisible(false)}>
          <View style={styles.adultModalBackdrop}><View style={styles.adultModalCard}>
            <Text style={styles.adultModalTitle}>Activar contenido +18</Text>
            <Text style={styles.adultModalDescription}>Confirma tu edad e introduce un código válido. La edad declarada no se guarda.</Text>
            <Text style={styles.adultInputLabel}>Edad</Text>
            <TextInput value={adultAgeInput} onChangeText={value => setAdultAgeInput(value.replace(/[^0-9]/g, "").slice(0, 3))} placeholder="18 o más" placeholderTextColor="#777777" keyboardType="number-pad" style={styles.adultInput} maxLength={3} />
            <Text style={styles.adultInputLabel}>Código de activación</Text>
            <TextInput value={adultCodeInput} onChangeText={setAdultCodeInput} placeholder="MBOX18-XXXXXXXXXXXXXXXX" placeholderTextColor="#777777" autoCapitalize="characters" autoCorrect={false} style={styles.adultInput} />
            <View style={styles.adultModalButtons}>
              <Pressable style={styles.adultModalCancel} disabled={adultActivationBusy} onPress={() => setAdultActivationModalVisible(false)}><Text style={styles.adultModalCancelText}>Cancelar</Text></Pressable>
              <Pressable style={[styles.adultModalConfirm, adultActivationBusy && { opacity: 0.6 }]} disabled={adultActivationBusy} onPress={() => void activateAdultAccess()}><Text style={styles.adultModalConfirmText}>{adultActivationBusy ? "Verificando…" : "Verificar y activar"}</Text></Pressable>
            </View>
            <Text style={styles.adultModalFootnote}>La activación se valida localmente; no requiere internet.</Text>
          </View></View>
        </Modal>
        <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />
      </SafeAreaView>
    );
  }



  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <FlatList
        key={`catalog-columns-${catalogColumns}`}
        ref={homeListRef}
        data={paginatedItems}
        keyExtractor={catalogKeyExtractor}
        numColumns={catalogColumns}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={50}
        windowSize={5}
        columnWrapperStyle={styles.grid}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={(
          <View style={styles.homeContent}>
        <View style={styles.topBar}>
          <BrandHeader width={windowWidth} height={windowHeight} />
        </View>

        <View style={styles.welcomeRow}>
          <View>
            <Text style={styles.welcomeSmall}>BIENVENIDO DE NUEVO</Text>
              <Text style={styles.welcomeTitle}>{tab === "Inicio" ? "¿Qué leerás hoy?" : "Tus favoritos"}</Text>
          </View>
            {tab === "Favoritos"
              ? <View style={styles.favoriteCountBadge}><Heart size={15} color={COLORS.primary} fill={COLORS.primary} /><Text style={styles.favoriteCountText}>{displayedFavorites.length}</Text></View>
              : <Text style={styles.sparkle}>✦</Text>}
        </View>

        {tab === "Inicio" && (
          <>
          <View style={[styles.searchBox, homeSearchFocused && styles.searchBoxFocused]}>
              <Search size={19} strokeWidth={2.2} color={COLORS.primary} />
              <TextInput
                style={styles.input}
                placeholder="Buscar mangas en ZonaTMO..."
                placeholderTextColor={COLORS.textSecondary}
                value={search}
                onChangeText={handleSearchChange}
                onFocus={() => setHomeSearchFocused(true)}
                onBlur={() => setHomeSearchFocused(false)}
                returnKeyType="search"
                accessibilityLabel="Buscar mangas en ZonaTMO"
              />
              {searchLoading && <MangaLoadingIndicator size={19} />}
              {search.length > 0 && <Pressable style={styles.clearSearchButton} hitSlop={8} accessibilityRole="button" accessibilityLabel="Limpiar búsqueda" onPress={() => handleSearchChange("")}><X size={17} color={COLORS.textSecondary} /></Pressable>}
              <Pressable style={styles.advancedFilterButton} onPress={() => {
                setFilterDraftGenres(activeGenres); setFilterDraftType(typeFilter); setFilterDraftStatus(activeStatus); setFilterDraftYear(activeYear); setFiltersOpen(true);
              }}>
                <Text style={styles.advancedFilterButtonText}>Filtros{hasAdvancedFilters ? ` (${activeGenres.length + (activeStatus !== "all" ? 1 : 0) + (activeYear !== "all" ? 1 : 0)})` : ""}</Text>
              </Pressable>
            </View>

            {search.trim().length === 0 && (
              <View style={styles.quickAccessSection}>
                <Text style={styles.quickAccessHeading}>ACCESOS RÁPIDOS</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickAccessRow}>
                  {[
                    { label: "Favoritos", Icon: Heart, onPress: goToFavorites },
                    { label: "Descargas", Icon: Download, onPress: goToDownloads },
                    { label: "Seguidos", Icon: Bell, onPress: goToFollowed },
                    ...(adultAccessEnabled ? [{ label: "Zona H", Icon: Flame, onPress: goToAdultSection }] : []),
                  ].map(({ label, Icon, onPress }) => (
                    <Pressable key={label} style={styles.quickAccessItem} onPress={onPress} accessibilityRole="button" accessibilityLabel={`Abrir ${label}`}>
                      <View style={styles.quickAccessIcon}><Icon size={17} color={COLORS.primary} strokeWidth={2.2} /></View>
                      <Text style={styles.quickAccessLabel}>{label}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            )}

            {search.trim().length === 0 && normalReadingHistory.length > 0 && (
              <View style={styles.continueSection}>
                <Text style={styles.sectionTitle}>Continuar leyendo</Text>
                {(() => {
                  const progress = normalReadingHistory[0];
                  const title = progress.title || mangaLibrary.find(item => item.manga_id === progress.manga_id)?.title || favorites.find(item => item.manga_id === progress.manga_id)?.title || "Obra sin título";
                  const cover = progress.cover_url || mangaLibrary.find(item => item.manga_id === progress.manga_id)?.cover_url || favorites.find(item => item.manga_id === progress.manga_id)?.cover_url;
                  const percent = progress.total_pages > 0 ? Math.min(100, (progress.page / progress.total_pages) * 100) : 5;
                  return (
                    <Pressable style={styles.continueFeatured} onPress={() => resumeReading(progress)}>
                      <View style={styles.continueFeaturedCover}>
                        {cover ? <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Text style={styles.coverBigLetter}>{title.charAt(0)}</Text>}
                      </View>
                      <View style={styles.continueFeaturedInfo}>
                        <Text style={styles.continueFeaturedEyebrow}>TU ÚLTIMA LECTURA</Text>
                        <Text style={styles.continueFeaturedTitle} numberOfLines={2}>{title}</Text>
                        <Text style={styles.continueFeaturedMeta}>Cap. {progress.chapter} · Página {progress.page}{progress.total_pages > 0 ? `/${progress.total_pages}` : ""}</Text>
                        {progress.is_completed === 1 && <Text style={styles.completedText}>✓ CAPÍTULO VISTO</Text>}
                        {progress.total_pages > 0 && <Text style={styles.progressPercent}>{Math.round(percent)}% leído</Text>}
                        <View style={styles.progressTrack}>
                          <View style={[styles.progressFill, { width: `${percent}%` }]} />
                        </View>
                        <View style={styles.continueButton}><Text style={styles.continueButtonText}>▶  CONTINUAR</Text></View>
                      </View>
                    </Pressable>
                  );
                })()}
                {normalReadingHistory.length > 1 && (
                  <>
                    <Text style={styles.continueSubheading}>También estás leyendo</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      {normalReadingHistory.slice(1, 10).map(progress => {
                        const title = progress.title || mangaLibrary.find(item => item.manga_id === progress.manga_id)?.title || favorites.find(item => item.manga_id === progress.manga_id)?.title || "Obra sin título";
                        const cover = progress.cover_url || mangaLibrary.find(item => item.manga_id === progress.manga_id)?.cover_url || favorites.find(item => item.manga_id === progress.manga_id)?.cover_url;
                        return (
                          <Pressable key={`${progress.manga_id}-${progress.chapter}`} style={styles.continueCard} onPress={() => resumeReading(progress)}>
                            <View style={styles.continueCover}>
                              {cover ? <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Text style={styles.coverBigLetter}>{title.charAt(0)}</Text>}
                            </View>
                            <Text style={styles.continueTitle} numberOfLines={1}>{title}</Text>
                            <Text style={styles.continueMeta}>Cap. {progress.chapter} · Pág. {progress.page}</Text>
                            {progress.total_pages > 0 && <Text style={styles.progressPercent}>{Math.round(Math.min(100, (progress.page / progress.total_pages) * 100))}% leído</Text>}
                            <View style={styles.progressTrack}>
                              <View style={[styles.progressFill, { width: `${progress.total_pages > 0 ? Math.min(100, (progress.page / progress.total_pages) * 100) : 5}%` }]} />
                            </View>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </>
                )}
              </View>
            )}

            {search.trim().length === 0 && (
              <View style={styles.featuredSection}>
                <View style={styles.sectionHeader}>
                  <View>
                    <Text style={styles.sectionKicker}>SELECCIÓN PARA TI</Text>
                    <Text style={styles.featuredHeading}>Manga destacado</Text>
                  </View>
                  {recommendationsLoading && <MangaLoadingIndicator size={20} />}
                </View>
                {recommendations[0] ? (
                  <Pressable style={styles.featuredCard} onPress={() => openZonaResult(recommendations[0])} accessibilityRole="button" accessibilityLabel={`Abrir ${recommendations[0].title}`}>
                    <View style={styles.featuredCover}>
                      {recommendations[0].coverUrl
                        ? <Image source={{ uri: recommendations[0].coverUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
                        : <Text style={styles.featuredFallback}>{recommendations[0].title.charAt(0).toUpperCase()}</Text>}
                      <View style={styles.featuredCoverShade} />
                    </View>
                    <View style={styles.featuredCopy}>
                      <Text style={styles.featuredEyebrow}>RECOMENDACIÓN DE ZONATMO</Text>
                      <Text style={styles.featuredTitle} numberOfLines={2}>{recommendations[0].title}</Text>
                      <Text style={styles.featuredMeta} numberOfLines={1}>
                        {recommendations[0].url.match(/\/library\/([^/]+)\//i)?.[1]?.replace(/-/g, " ") || "Catálogo en español"}
                      </Text>
                      <View style={styles.featuredAction}><Text style={styles.featuredActionText}>Ver manga</Text></View>
                    </View>
                  </Pressable>
                ) : !recommendationsLoading && !recommendationsError ? (
                  <View style={styles.featuredEmpty}><Text style={styles.empty}>No hay una recomendación destacada disponible.</Text></View>
                ) : null}
              </View>
            )}

            {search.trim().length === 0 && (
              <View style={styles.recommendationsSection}>
                <Text style={styles.sectionTitle}>Recomendaciones para ti</Text>
                <Text style={styles.recommendationSource}>Populares y tendencias · Actualizado desde la portada de ZonaTMO</Text>
                {recommendationsLoading && <LoadingLabel label="Cargando recomendaciones…" />}
                {!!recommendationsError && <Text style={styles.empty}>{recommendationsError}</Text>}
                {!recommendationsLoading && !recommendationsError && recommendations.length === 0 && <Text style={styles.empty}>No hay recomendaciones disponibles en este momento.</Text>}
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  {recommendations.slice(1).map(item => (
                    <Pressable key={item.id} style={styles.recommendationCard} onPress={() => openZonaResult(item)} hitSlop={6}>
                      <View style={styles.recommendationCover}>
                        {item.coverUrl
                          ? <Image source={{ uri: item.coverUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
                          : <Text style={styles.coverBigLetter}>{item.title.charAt(0)}</Text>}
                        <Pressable style={styles.recommendationFavorite} hitSlop={8} onPress={event => { event.stopPropagation(); handleCatalogToggleFavorite(item); }} accessibilityRole="button" accessibilityLabel="Añadir o quitar de favoritos">
                          <Heart size={16} strokeWidth={2.2} color={favoriteByMangaId.has(`zonatmo-${item.id}`) ? COLORS.primary : COLORS.textPrimary} fill={favoriteByMangaId.has(`zonatmo-${item.id}`) ? COLORS.primary : "transparent"} />
                        </Pressable>
                      </View>
                      <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
                      <Text style={styles.cardGenre} numberOfLines={1}>{item.url.match(/\/library\/([^/]+)\//i)?.[1]?.replace(/-/g, " ") || "ZonaTMO"}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            )}
          </>
        )}

        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <View>
              <Text style={styles.sectionKicker}>{tab === "Inicio" ? "CATÁLOGO EN ESPAÑOL" : "TUS SELECCIONADOS"}</Text>
              <Text style={styles.sectionTitle}>
                {tab === "Inicio"
                  ? (search.trim().length === 0 ? "Explora la biblioteca" : "Resultados de búsqueda")
                  : "Favoritos"}
              </Text>
            </View>
            {tab === "Inicio" && search.trim().length === 0 ? (
              <Pressable
                style={({ pressed }) => [styles.shuffleButton, pressed && styles.shuffleButtonPressed]}
                onPress={shuffleLibrary}
                disabled={discoverLoading || discoverItems.length < 2}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Mezclar obras de la biblioteca"
              >
                <Animated.View
                  style={[
                    styles.shuffleIcon,
                    { transform: [{ rotate: shuffleRotation.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] },
                  ]}
                >
                  <RefreshCw size={18} color={COLORS.background} strokeWidth={2.8} />
                </Animated.View>
                <Text style={styles.shuffleButtonText}>Mezclar</Text>
              </Pressable>
            ) : (
              <Text style={styles.countPill}>{hasAdvancedFilters ? filterResultItems.length : visibleItems.length} OBRAS</Text>
            )}
          </View>

          {tab === "Inicio" && hasAdvancedFilters && (
            <Text style={styles.advancedResultCount}>
              {visibleItems.length} coincidencias{unknownItems.length > 0 ? ` · ${unknownItems.length} sin verificar` : ""} · {filterResultItems.length} obras mostradas
            </Text>
          )}
          {tab === "Inicio" && hasMetadataFilters && metadataLoading && (
            <LoadingLabel label="Revisando el catálogo completo…" />
          )}
          <View style={styles.filtersBlock}>
            {tab === "Favoritos" && (
              <>
                <Text style={styles.filterHeading}>MIS COLECCIONES</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                  {([
                    ["all", "Todas"], ["want", "Quiero leer"], ["reading", "Leyendo"],
                    ["completed", "Terminados"], ["dropped", "Abandonados"],
                  ] as [ "all" | CollectionStatus, string][]).map(([value, label]) => (
                    <Pressable key={value} onPress={() => setCollectionFilter(value)} style={[styles.filterChip, collectionFilter === value && styles.filterChipActive]}>
                      <Text style={[styles.filterChipText, collectionFilter === value && styles.filterChipTextActive]}>{label}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            )}
            <View style={styles.sortRow}>
              <Text style={styles.filterHeading}>ORDENAR</Text>
              {([
                ["source", "ZonaTMO"], ["az", "A–Z"], ["za", "Z–A"],
              ] as ["source" | "az" | "za", string][]).map(([value, label]) => (
                <Pressable key={value} onPress={() => setSortOrder(value)} style={[styles.sortChip, sortOrder === value && styles.filterChipActive]}>
                  <Text style={[styles.filterChipText, sortOrder === value && styles.filterChipTextActive]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>

          {tab === "Inicio" && hasAdvancedFilters && filterResultItems.length === 0 && similarItems.length > 0 && (
            <View style={styles.unknownSection}>
              <Text style={styles.filterHeading}>MANGAS SIMILARES</Text>
              <Text style={styles.unknownDescription}>Sugerencias por género; pueden no coincidir con el año o estado seleccionados.</Text>
              <View style={styles.unknownGrid}>
                {similarItems.map(item => (
                  <Pressable key={`similar-${item.id}`} style={styles.unknownMangaCard} onPress={() => openZonaResult(item)}>
                    <View style={styles.cover}>
                      {item.coverUrl ? <Image source={{ uri: item.coverUrl }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Text style={styles.coverBigLetter}>{item.title.charAt(0)}</Text>}
                    </View>
                    <Text style={styles.cardTitle} numberOfLines={2}>{item.title}</Text>
                    <Text style={styles.cardGenre}>Sugerencia similar</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}

          {(tab === "Favoritos" && favoritesLoading) && <LoadingLabel label="Cargando favoritos…" />}
          {(tab === "Inicio" && search.trim().length === 0 && discoverLoading) && <LoadingLabel label="Preparando tu biblioteca…" />}
          {!!discoverError && tab === "Inicio" && search.trim().length === 0 && <Text style={styles.empty}>{discoverError}</Text>}
          {(tab === "Inicio" && search.trim().length > 0 && searchLoading) && <LoadingLabel label="Buscando en ZonaTMO…" />}
          {!!searchError && tab === "Inicio" && (
            <View style={styles.searchStateCard}>
              <Text style={styles.searchStateTitle}>No se pudo completar la búsqueda</Text>
              <Text style={styles.searchStateText}>{searchError}</Text>
              <Pressable style={styles.searchRetryButton} onPress={retryZonaTmoSearch} accessibilityRole="button">
                <RefreshCw size={15} color={COLORS.background} />
                <Text style={styles.searchRetryText}>Reintentar búsqueda</Text>
              </Pressable>
            </View>
          )}
          {!!zonaError && <Text style={styles.empty}>{zonaError}</Text>}
          {!favoritesLoading && !discoverLoading && !searchLoading && !searchError && !discoverError && filterResultItems.length === 0 && (
            tab === "Favoritos" ? (
              <View style={styles.favoriteEmptyCard}>
                <View style={styles.favoriteEmptyIcon}><Heart size={27} color={COLORS.primary} /></View>
                <Text style={styles.favoriteEmptyTitle}>{collectionFilter === "all" ? "Tu biblioteca empieza aquí" : "Esta colección está vacía"}</Text>
                <Text style={styles.favoriteEmptyText}>{collectionFilter === "all" ? "Guarda obras con el corazón para volver a ellas cuando quieras." : "Añade obras a esta colección desde la ficha del manga."}</Text>
                <Pressable style={styles.favoriteEmptyAction} onPress={collectionFilter === "all" ? goToHome : () => setCollectionFilter("all")}>
                  <Text style={styles.favoriteEmptyActionText}>{collectionFilter === "all" ? "Explorar mangas" : "Ver todos los favoritos"}</Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.searchStateCard}>
                <Text style={styles.searchStateTitle}>{search.trim().length >= 2 ? "No se encontraron obras." : "Escribe al menos dos letras para buscar en ZonaTMO."}</Text>
                {search.trim().length >= 2 && <Text style={styles.searchStateText}>Prueba con otro título o revisa la escritura.</Text>}
                {search.trim().length >= 2 && <Pressable style={styles.searchRetryButton} onPress={retryZonaTmoSearch}><RefreshCw size={15} color={COLORS.background} /><Text style={styles.searchRetryText}>Buscar de nuevo</Text></Pressable>}
              </View>
            )
          )}

          </View>
          </View>
        )}
        ListFooterComponent={totalResultPages > 1 ? (
          <View style={styles.pagination}>
            <Pressable
              style={[styles.pageButton, currentResultsPage <= 1 && styles.pageButtonDisabled]}
              disabled={currentResultsPage <= 1}
              onPress={() => {
                setResultsPage(currentResultsPage - 1);
                homeListRef.current?.scrollToOffset({ offset: 0, animated: true });
              }}
            >
              <Text style={styles.pageButtonText}>‹ Anterior</Text>
            </Pressable>
            <Text style={styles.pageIndicator}>Página {currentResultsPage} de {totalResultPages}</Text>
            <Pressable
              style={[styles.pageButton, currentResultsPage >= totalResultPages && styles.pageButtonDisabled]}
              disabled={currentResultsPage >= totalResultPages}
              onPress={() => {
                setResultsPage(currentResultsPage + 1);
                homeListRef.current?.scrollToOffset({ offset: 0, animated: true });
              }}
            >
              <Text style={styles.pageButtonText}>Siguiente ›</Text>
            </Pressable>
          </View>
        ) : undefined}
        renderItem={renderCatalogCard}
      />

      {isBusy && (
        <View pointerEvents="none" style={styles.loadingPill}>
          <MangaLoadingIndicator size={24} />
          <Text style={styles.loadingPillText}>Cargando…</Text>
        </View>
      )}

      <Modal visible={filtersOpen} transparent animationType="slide" onRequestClose={() => setFiltersOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.filterModal}>
            <View style={styles.modalHeader}>
              <View><Text style={styles.modalTitle}>Filtros avanzados</Text><Text style={styles.modalSubtitle}>Combina todos los criterios seleccionados</Text></View>
              <Pressable onPress={() => setFiltersOpen(false)}><Text style={styles.modalClose}>×</Text></Pressable>
            </View>
            <View style={styles.betaNotice}>
              <View style={styles.betaIconWrap}>
                <FlaskConical size={17} color={COLORS.primary} strokeWidth={2} />
              </View>
              <View style={styles.betaNoticeContent}>
                <View style={styles.betaNoticeHeading}>
                  <Text style={styles.betaNoticeTitle}>Función en fase</Text>
                  <View style={styles.betaBadge}><Text style={styles.betaBadgeText}>BETA</Text></View>
                </View>
                <Text style={styles.betaNoticeBody}>
                  Los filtros todavía están en fase de pruebas. La búsqueda puede tardar más de lo habitual mientras se consultan los géneros, años y estados de las obras.
                </Text>
              </View>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={styles.modalSectionTitle}>TIPO DE OBRA</Text>
              <View style={styles.modalChipWrap}>
                {([ ["all", "Todos"], ["manga", "Manga"], ["manhwa", "Manhwa"], ["manhua", "Manhua"] ] as ["all" | "manga" | "manhwa" | "manhua", string][]).map(([value, label]) => <Pressable key={value} onPress={() => setFilterDraftType(value)} style={[styles.modalChip, filterDraftType === value && styles.modalChipActive]}><Text style={[styles.modalChipText, filterDraftType === value && styles.modalChipTextActive]}>{label}</Text></Pressable>)}
              </View>
              <Text style={styles.modalSectionTitle}>GÉNEROS · DEBEN COINCIDIR TODOS</Text>
              {filterCatalogLoading && <LoadingLabel label="Preparando el catálogo completo…" />}
              {metadataLoading && <LoadingLabel label="Consultando géneros, años y estados…" />}
              <View style={styles.modalChipWrap}>
                {FILTER_GENRES.map(genre => {
                  const selected = filterDraftGenres.includes(genre.value);
                  return <Pressable key={genre.value} onPress={() => setFilterDraftGenres(current => selected ? current.filter(value => value !== genre.value) : [...current, genre.value])} style={[styles.modalChip, selected && styles.modalChipActive]}><Text style={[styles.modalChipText, selected && styles.modalChipTextActive]}>{genre.label}</Text></Pressable>;
                })}
              </View>
              <Text style={styles.modalSectionTitle}>ESTADO</Text>
              <View style={styles.modalChipWrap}>
                {[ ["all", "Todos"], ["RELEASING", "En emisión"], ["FINISHED", "Finalizado"], ["NOT_YET_RELEASED", "Próximamente"], ["HIATUS", "En pausa"], ["CANCELLED", "Cancelado"] ].map(([value, label]) => <Pressable key={value} onPress={() => setFilterDraftStatus(value)} style={[styles.modalChip, filterDraftStatus === value && styles.modalChipActive]}><Text style={[styles.modalChipText, filterDraftStatus === value && styles.modalChipTextActive]}>{label}</Text></Pressable>)}
              </View>
              <Text style={styles.modalSectionTitle}>AÑO DE PUBLICACIÓN</Text>
              <View style={styles.modalChipWrap}>
                <Pressable onPress={() => setFilterDraftYear("all")} style={[styles.modalChip, filterDraftYear === "all" && styles.modalChipActive]}><Text style={[styles.modalChipText, filterDraftYear === "all" && styles.modalChipTextActive]}>Todos</Text></Pressable>
                {metadataYears.map(year => <Pressable key={year} onPress={() => setFilterDraftYear(String(year))} style={[styles.modalChip, filterDraftYear === String(year) && styles.modalChipActive]}><Text style={[styles.modalChipText, filterDraftYear === String(year) && styles.modalChipTextActive]}>{year}</Text></Pressable>)}
              </View>
              <Text style={styles.modalFootnote}>Los datos se obtienen de AniList y se almacenan temporalmente durante la sesión. Los mangas sin datos suficientes se muestran aparte.</Text>
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable onPress={() => { setFilterDraftType("all"); setFilterDraftGenres([]); setFilterDraftStatus("all"); setFilterDraftYear("all"); setResultsPage(1); }}><Text style={styles.modalClear}>Limpiar filtros</Text></Pressable>
              <Pressable style={styles.modalApply} onPress={() => { setTypeFilter(filterDraftType); setActiveGenres(filterDraftGenres); setActiveStatus(filterDraftStatus); setActiveYear(filterDraftYear); setResultsPage(1); setFiltersOpen(false); }}><Text style={styles.modalApplyText}>Aplicar filtros</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <BottomNavigation tab={tab} onHome={goToHome} onFavorites={goToFavorites} onDownloads={goToDownloads} onFollowed={goToFollowed} onAbout={goToAbout} adultEnabled={adultAccessEnabled} onAdult={goToAdultSection} />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

function BrandHeader({ width, height }: { width: number; height: number }) {
  const logoSize = Math.min(56, Math.max(42, width * 0.12));
  const brandSize = Math.min(27, Math.max(20, width * 0.058));
  const topPadding = Math.min(42, Math.max(18, height * 0.035));

  return (
    <View style={[styles.brandRow, { paddingTop: topPadding, gap: Math.min(14, Math.max(8, width * 0.025)) }]}>
      <Image source={require("./assets/mangabox-logo.png")} style={{ width: logoSize, height: logoSize }} contentFit="contain" />
      <View style={styles.brandTextBlock}>
        <Text style={[styles.brand, { fontSize: brandSize }]} numberOfLines={1} adjustsFontSizeToFit>MANGA<Text style={styles.brandAccent}>BOX</Text></Text>
        <Text style={styles.tagline} numberOfLines={1} adjustsFontSizeToFit>TU UNIVERSO, UNA PÁGINA A LA VEZ</Text>
      </View>
    </View>
  );
}

function BottomNavigation({
  tab,
  onHome,
  onFavorites,
  onDownloads,
  onFollowed,
  onAbout,
  adultEnabled = false,
  onAdult,
}: {
  tab: "Inicio" | "Favoritos" | "Descargas" | "Seguidos" | "Acerca" | "Hentai";
  onHome: () => void;
  onFavorites: () => void;
  onDownloads: () => void;
  onFollowed: () => void;
  onAbout: () => void;
  adultEnabled?: boolean;
  onAdult?: () => void;
}) {
  const { width } = useWindowDimensions();
  const uiScale = getResponsiveScale(width);
  const items = [
    { key: "Inicio" as const, label: "Inicio", Icon: House, onPress: onHome },
    { key: "Favoritos" as const, label: "Favoritos", Icon: Heart, onPress: onFavorites },
    { key: "Descargas" as const, label: "Descargas", Icon: Download, onPress: onDownloads },
    { key: "Seguidos" as const, label: "Seguidos", Icon: Bell, onPress: onFollowed },
    ...(adultEnabled && onAdult ? [{ key: "Hentai" as const, label: "Hentai", Icon: Flame, onPress: onAdult }] : []),
    { key: "Acerca" as const, label: "Versión", Icon: Info, onPress: onAbout },
  ];

  return (
    <View style={[styles.nav, { minHeight: 72, paddingHorizontal: Math.max(4, 4 * uiScale) }]}>
      {items.map(({ key, label, Icon, onPress }) => {
        const active = tab === key;
        const color = active ? COLORS.primary : COLORS.textSecondary;
        return (
          <Pressable
            key={key}
            style={({ pressed }) => [styles.navItem, pressed && styles.navPressed]}
            hitSlop={8}
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
          >
            <View style={[styles.navIconWrap, active && styles.navIconWrapActive, { width: 42, height: 29 }]}>
              <Icon size={scaledSize(21, uiScale, 19, 23)} strokeWidth={2.2} color={color} />
            </View>
            <Text style={[active ? styles.navLabelActive : styles.navLabel, { fontSize: scaledSize(9, uiScale, 8, 10) }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function LoadingLabel({ label }: { label: string }) {
  return (
    <View style={styles.loadingLabel}>
      <MangaLoadingIndicator size={24} />
      <Text style={styles.loadingLabelText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  homeContent: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 0 },
  listContent: { paddingBottom: 16 },
  topBar: { flexDirection: "row", justifyContent: "flex-start", alignItems: "center", marginBottom: 24 },
  brandRow: { flexDirection: "row", alignItems: "center", maxWidth: "100%" },
  brandTextBlock: { flexShrink: 1, minWidth: 0 },
  brand: { color: COLORS.textPrimary, fontWeight: "900", letterSpacing: 2.2, includeFontPadding: false },
  brandAccent: { color: COLORS.primary },
  tagline: { color: COLORS.textSecondary, fontSize: 8, letterSpacing: 1.5, marginTop: 4 },
  avatar: { width: 42, height: 42, borderRadius: 15, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder, alignItems: "center", justifyContent: "center" },
  avatarText: { color: COLORS.primary, fontWeight: "900", fontSize: 12 },
  welcomeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 18 },
  welcomeSmall: { color: COLORS.textSecondary, fontSize: 9, letterSpacing: 1.7, fontWeight: "700" },
  welcomeTitle: { color: COLORS.textPrimary, fontSize: 25, fontWeight: "800", marginTop: 5 },
  sparkle: { color: COLORS.primary, fontSize: 30, marginRight: 8 },
  searchBox: { minHeight: 54, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border, borderRadius: 17, flexDirection: "row", alignItems: "center", paddingHorizontal: 13, gap: 9, marginBottom: 25 },
  searchBoxFocused: { borderColor: COLORS.primary, backgroundColor: COLORS.card },
  quickAccessSection: { marginTop: -12, marginBottom: 23 },
  quickAccessHeading: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "900", letterSpacing: 1.3, marginBottom: 9 },
  quickAccessRow: { gap: 9, paddingRight: 4 },
  quickAccessItem: { minWidth: 88, minHeight: 62, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  quickAccessIcon: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  quickAccessLabel: { color: COLORS.textPrimary, fontSize: 10, fontWeight: "800" },
  clearSearchButton: { width: 32, height: 32, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface },
  searchStateCard: { alignItems: "center", gap: 8, padding: 18, marginHorizontal: 20, marginVertical: 10, borderRadius: 17, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  searchStateTitle: { color: COLORS.textPrimary, fontSize: 13, fontWeight: "900", textAlign: "center" },
  searchStateText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 16, textAlign: "center" },
  searchRetryButton: { minHeight: 38, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 13, marginTop: 3, borderRadius: 11, backgroundColor: COLORS.primary },
  searchRetryText: { color: COLORS.background, fontSize: 10, fontWeight: "900" },
  searchIcon: { color: COLORS.primary, fontSize: 26, marginRight: 10 },
  input: { flex: 1, color: COLORS.textPrimary, fontSize: 14, paddingVertical: 10 },
  clearSearch: { color: COLORS.textSecondary, fontSize: 25, paddingHorizontal: 10, paddingVertical: 7 },
  continueSection: { marginBottom: 24 },
  continueFeatured: { flexDirection: "row", padding: 11, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, marginBottom: 14, gap: 13 },
  continueFeaturedCover: { width: 96, height: 136, borderRadius: 13, overflow: "hidden", backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  continueFeaturedInfo: { flex: 1, justifyContent: "center", minWidth: 0 },
  continueFeaturedEyebrow: { color: COLORS.primary, fontSize: 9, letterSpacing: 1.3, fontWeight: "900" },
  continueFeaturedTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: "900", marginTop: 5 },
  continueFeaturedMeta: { color: COLORS.textSecondary, fontSize: 11, marginTop: 7 },
  continueButton: { alignSelf: "flex-start", backgroundColor: COLORS.primaryDark, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9, marginTop: 11 },
  continueButtonText: { color: COLORS.background, fontSize: 10, fontWeight: "900", letterSpacing: 0.5 },
  continueSubheading: { color: COLORS.textSecondary, fontSize: 11, fontWeight: "800", marginBottom: 9 },
  continueCard: { width: 132, marginRight: 12, padding: 8, borderRadius: 16, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  continueCover: { height: 148, borderRadius: 11, overflow: "hidden", backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  continueTitle: { color: COLORS.textPrimary, fontSize: 12, fontWeight: "900", marginTop: 8 },
  continueMeta: { color: COLORS.textSecondary, fontSize: 9, marginTop: 4 },
  completedText: { color: COLORS.primary, fontSize: 9, fontWeight: "900", marginTop: 5 },
  progressTrack: { height: 4, borderRadius: 4, backgroundColor: COLORS.border, marginTop: 8, overflow: "hidden" },
  progressFill: { height: 4, backgroundColor: COLORS.primary, borderRadius: 4 },
  progressPercent: { color: COLORS.primary, fontSize: 9, fontWeight: "800", marginTop: 5 },
  featuredSection: { marginBottom: 24 },
  featuredHeading: { color: COLORS.textPrimary, fontSize: 19, fontWeight: "900" },
  featuredCard: { minHeight: 168, flexDirection: "row", alignItems: "center", overflow: "hidden", borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, padding: 10, gap: 14 },
  featuredCover: { width: 112, height: 148, borderRadius: 14, overflow: "hidden", backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  featuredCoverShade: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(16,16,20,0.12)" },
  featuredFallback: { color: COLORS.primary, fontSize: 64, fontWeight: "900" },
  featuredCopy: { flex: 1, minWidth: 0, paddingVertical: 8, justifyContent: "center" },
  featuredEyebrow: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 1.1 },
  featuredTitle: { color: COLORS.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: "900", marginTop: 7 },
  featuredMeta: { color: COLORS.textSecondary, fontSize: 10, textTransform: "capitalize", marginTop: 7 },
  featuredAction: { alignSelf: "flex-start", backgroundColor: COLORS.primary, borderRadius: 10, paddingHorizontal: 13, paddingVertical: 8, marginTop: 12 },
  featuredActionText: { color: COLORS.background, fontSize: 10, fontWeight: "900" },
  featuredEmpty: { minHeight: 76, justifyContent: "center", backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border },
  recommendationsSection: { marginBottom: 25 },
  filtersBlock: { marginBottom: 16, gap: 8 },
  filterHeading: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "900", letterSpacing: 1.2 },
  filterRow: { flexDirection: "row", gap: 7, paddingVertical: 3 },
  filterChip: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 18, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  filterChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryBorder },
  filterChipText: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "800" },
  filterChipTextActive: { color: COLORS.primary },
  advancedFilterButton: { marginLeft: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 11, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  advancedFilterButtonText: { color: COLORS.primary, fontSize: 10, fontWeight: "900" },
  advancedResultCount: { color: COLORS.primary, fontSize: 11, fontWeight: "800", marginBottom: 12 },
  pagination: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, paddingVertical: 22, paddingHorizontal: 12 },
  pageButton: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  pageButtonDisabled: { opacity: 0.35 },
  pageButtonText: { color: COLORS.primary, fontSize: 11, fontWeight: "900" },
  pageIndicator: { color: COLORS.textPrimary, fontSize: 11, fontWeight: "800" },
  modalBackdrop: { flex: 1, backgroundColor: "#000000B8", justifyContent: "flex-end" },
  filterModal: { maxHeight: "88%", backgroundColor: COLORS.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 18 },
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  modalTitle: { color: COLORS.textPrimary, fontSize: 20, fontWeight: "900" },
  modalSubtitle: { color: COLORS.textSecondary, fontSize: 10, marginTop: 4 },
  modalClose: { color: COLORS.primary, fontSize: 30, paddingHorizontal: 8 },
  betaNotice: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 11, paddingVertical: 10, marginBottom: 4, borderRadius: 12, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder },
  betaIconWrap: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 9, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  betaNoticeContent: { flex: 1 },
  betaNoticeHeading: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 },
  betaNoticeTitle: { color: COLORS.textPrimary, fontSize: 11, fontWeight: "800" },
  betaBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: COLORS.primary },
  betaBadgeText: { color: COLORS.background, fontSize: 8, fontWeight: "900", letterSpacing: 0.8 },
  betaNoticeBody: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 15 },
  modalSectionTitle: { color: COLORS.primary, fontSize: 9, fontWeight: "900", letterSpacing: 1.2, marginTop: 18, marginBottom: 10 },
  modalChipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  modalChip: { borderRadius: 18, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: "#3A3A3A" },
  modalChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primary },
  modalChipText: { color: COLORS.textSecondary, fontSize: 11, fontWeight: "700" },
  modalChipTextActive: { color: COLORS.primary },
  modalFootnote: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 16, marginTop: 20, marginBottom: 12 },
  modalActions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 15, marginTop: 10 },
  modalClear: { color: COLORS.textSecondary, fontSize: 11, fontWeight: "800" },
  modalApply: { backgroundColor: COLORS.primary, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 12 },
  modalApplyText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  unknownSection: { backgroundColor: "transparent", padding: 0, marginBottom: 14 },
  unknownDescription: { color: COLORS.textSecondary, fontSize: 10, marginTop: 6 },
  unknownItem: { paddingVertical: 9, borderTopWidth: 1, borderTopColor: COLORS.border, marginTop: 7 },
  unknownGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", marginTop: 12 },
  unknownMangaCard: { width: "48%", marginBottom: 20, paddingBottom: 4, minHeight: 278 },
  unknownItemTitle: { color: "#E5E5E5", fontSize: 11, fontWeight: "700" },
  sortRow: { flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" },
  sortChip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 12, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  recommendationSource: { color: COLORS.primary, fontSize: 11, fontWeight: "800", marginTop: 9, marginBottom: 9 },
  recommendationCard: { width: 154, marginRight: 13, padding: 7, minHeight: 238, borderRadius: 16, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  recommendationCover: { height: 184, borderRadius: 12, overflow: "hidden", backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  recommendationFavorite: { position: "absolute", right: 7, top: 7, width: 34, height: 34, borderRadius: 12, backgroundColor: "rgba(16,16,20,0.82)", borderWidth: 1, borderColor: COLORS.border, alignItems: "center", justifyContent: "center" },
  section: { marginBottom: 27 },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 15 },
  sectionKicker: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "800", letterSpacing: 1.6, marginBottom: 5 },
  sectionTitle: { color: COLORS.textPrimary, fontSize: 21, fontWeight: "800" },
  countPill: { color: COLORS.primary, fontSize: 9, fontWeight: "800", letterSpacing: 1, backgroundColor: COLORS.elevated, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 7 },
  shuffleButton: { minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, backgroundColor: COLORS.primary, borderWidth: 1, borderColor: COLORS.primary, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, elevation: 3 },
  shuffleButtonPressed: { opacity: 0.82, transform: [{ scale: 0.95 }] },
  shuffleIcon: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  shuffleButtonText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  grid: { paddingHorizontal: 20, justifyContent: "space-between" },
  mangaCard: { width: "48%", marginBottom: 20, padding: 7, borderRadius: 17, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, minHeight: 0 },
  cover: { height: 218, borderRadius: 12, padding: 13, justifyContent: "space-between", overflow: "hidden", borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.elevated },
  coverBigLetter: { position: "absolute", right: 4, top: 20, color: "#FFFFFF24", fontSize: 145, fontWeight: "900" },
  coverBottom: { display: "none" },
  coverTitle: { color: "#FFF", fontSize: 19, fontWeight: "900", lineHeight: 22 },
  heart: { position: "absolute", right: 8, top: 8, zIndex: 2, width: 38, height: 38, borderRadius: 12, backgroundColor: "#0B0B12DD", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#FFFFFF30" },
  cardTitle: { color: COLORS.textPrimary, fontSize: 14, fontWeight: "800", marginTop: 0, flex: 1, lineHeight: 19 },
  cardGenre: { color: COLORS.textSecondary, fontSize: 10, marginTop: 5 },
  empty: { color: COLORS.textSecondary, padding: 20, textAlign: "center", width: "100%" },
  downloadsContent: { paddingHorizontal: 20, paddingTop: 26, paddingBottom: 24 },
  followedContent: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 24 },
  followedHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, padding: 16, marginBottom: 18, borderRadius: 18, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  followedHeadingCopy: { flex: 1, minWidth: 0 },
  followedKicker: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 1.5 },
  followedTitle: { color: COLORS.textPrimary, fontSize: 21, fontWeight: "900", marginTop: 4 },
  followedSubtitle: { color: COLORS.textSecondary, fontSize: 10, marginTop: 5 },
  followCheckButton: { minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 11, borderRadius: 12, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  followCheckText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  actionDisabled: { opacity: 0.5 },
  followStatus: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12 },
  followStatusText: { color: COLORS.textSecondary, fontSize: 11 },
  followEmptyCard: { minHeight: 260, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingVertical: 34, marginTop: 12, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  followEmptyIcon: { width: 58, height: 58, alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  followEmptyTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: "900", textAlign: "center", marginTop: 16 },
  followEmptyText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, textAlign: "center", marginTop: 8 },
  followEmptyAction: { minHeight: 42, justifyContent: "center", paddingHorizontal: 18, marginTop: 18, borderRadius: 12, backgroundColor: COLORS.primary },
  followEmptyActionText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  followCard: { flexDirection: "row", gap: 12, padding: 11, marginBottom: 12, borderRadius: 17, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  followCover: { width: 76, height: 108, alignItems: "center", justifyContent: "center", borderRadius: 11, overflow: "hidden", backgroundColor: COLORS.elevated },
  followCardInfo: { flex: 1, minWidth: 0, justifyContent: "center", gap: 6 },
  followCardTitle: { color: COLORS.textPrimary, fontSize: 14, lineHeight: 18, fontWeight: "900" },
  followLatest: { color: COLORS.textSecondary, fontSize: 10 },
  followUpdateBadge: { alignSelf: "flex-start", maxWidth: "100%", paddingHorizontal: 7, paddingVertical: 4, borderRadius: 7, borderWidth: 1 },
  followUpdateBadgeNew: { backgroundColor: "#1D3225", borderColor: "#31583E" },
  followUpdateBadgeQuiet: { backgroundColor: COLORS.surface, borderColor: COLORS.border },
  followUpdateText: { fontSize: 9, fontWeight: "800" },
  followUpdateTextNew: { color: "#8DE1A8" },
  followUpdateTextQuiet: { color: COLORS.textSecondary },
  followActions: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  followOpenButton: { minHeight: 34, justifyContent: "center", paddingHorizontal: 11, borderRadius: 9, backgroundColor: COLORS.primary },
  followOpenText: { color: COLORS.background, fontSize: 9, fontWeight: "900" },
  followRemoveButton: { minHeight: 34, justifyContent: "center", paddingHorizontal: 9, borderRadius: 9, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  followRemoveText: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "800" },
  downloadsHeader: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 22 },
  downloadsIcon: { width: 48, height: 48, borderRadius: 15, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, alignItems: "center", justifyContent: "center" },
  downloadsKicker: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "900", letterSpacing: 1.5 },
  downloadsTitle: { color: COLORS.textPrimary, fontSize: 24, fontWeight: "900", marginTop: 3 },
  downloadRefreshButton: { width: 40, height: 40, borderRadius: 12, backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  storageCard: { flexDirection: "row", alignItems: "center", gap: 12, padding: 15, borderRadius: 16, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, marginBottom: 18 },
  downloadEmptyIcon: { width: 58, height: 58, alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  storageLabel: { color: COLORS.textSecondary, fontSize: 8, fontWeight: "900", letterSpacing: 1.1 },
  storageValue: { color: COLORS.textPrimary, fontSize: 21, fontWeight: "900", marginTop: 3 },
  storageSub: { color: COLORS.textSecondary, fontSize: 10, marginTop: 4 },
  deleteAllButton: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 8, borderRadius: 10, backgroundColor: "#351E1E", borderWidth: 1, borderColor: "#6A3333" },
  deleteAllText: { color: "#FF7777", fontSize: 9, fontWeight: "800" },
  downloadsHint: { color: "#999999", textAlign: "center", fontSize: 11, paddingVertical: 10 },
  downloadsEmpty: { alignItems: "center", paddingHorizontal: 24, paddingTop: 50, paddingBottom: 35 },
  downloadsEmptyTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: "900", marginTop: 17 },
  downloadsEmptyText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, textAlign: "center", marginTop: 9 },
  downloadsGoHome: { backgroundColor: COLORS.primary, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 11, marginTop: 18 },
  downloadsGoHomeText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  favoriteCountBadge: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 13, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  favoriteCountText: { color: COLORS.primary, fontSize: 11, fontWeight: "900" },
  favoriteEmptyCard: { minHeight: 260, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, paddingVertical: 34, marginBottom: 18, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  favoriteEmptyIcon: { width: 58, height: 58, alignItems: "center", justifyContent: "center", borderRadius: 18, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder },
  favoriteEmptyTitle: { color: COLORS.textPrimary, fontSize: 16, fontWeight: "900", textAlign: "center", marginTop: 16 },
  favoriteEmptyText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, textAlign: "center", marginTop: 8 },
  favoriteEmptyAction: { minHeight: 42, justifyContent: "center", paddingHorizontal: 18, marginTop: 18, borderRadius: 12, backgroundColor: COLORS.primary },
  favoriteEmptyActionText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  downloadItem: { flexDirection: "row", alignItems: "center", gap: 12, padding: 11, marginBottom: 10, backgroundColor: COLORS.card, borderRadius: 15, borderWidth: 1, borderColor: COLORS.border },
  downloadItemOpen: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 },
  downloadCover: { width: 60, height: 82, borderRadius: 9, overflow: "hidden", backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  downloadCoverLetter: { color: "#FFFFFF30", fontSize: 42, fontWeight: "900" },
  downloadItemInfo: { flex: 1, minWidth: 0 },
  downloadMangaTitle: { color: "#F5F5F5", fontSize: 12, fontWeight: "900", lineHeight: 16 },
  downloadChapterTitle: { color: COLORS.primary, fontSize: 10, fontWeight: "800", marginTop: 5 },
  downloadAdultBadge: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 7, paddingHorizontal: 6, paddingVertical: 3, marginTop: 6 },
  downloadAdultBadgeText: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 0.5 },
  downloadMeta: { color: COLORS.textSecondary, fontSize: 9, marginTop: 4 },
  downloadOfflineBadge: { alignSelf: "flex-start", backgroundColor: "#1D3225", borderWidth: 1, borderColor: "#31583E", borderRadius: 5, paddingHorizontal: 6, paddingVertical: 3, marginTop: 6 },
  downloadOfflineText: { color: "#8DE1A8", fontSize: 7, fontWeight: "900", letterSpacing: 0.4 },
  downloadDeleteButton: { width: 34, height: 34, borderRadius: 10, backgroundColor: "#321D1D", alignItems: "center", justifyContent: "center" },
  nav: { minHeight: 72, flexDirection: "row", justifyContent: "space-evenly", alignItems: "center", backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, borderRadius: 24, marginHorizontal: 13, marginBottom: 5, paddingHorizontal: 4, paddingBottom: 5, paddingTop: 5, shadowColor: "#000000", shadowOpacity: 0.28, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 8 },
  navItem: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 58, paddingHorizontal: 2, paddingVertical: 4, gap: 2 },
  navPressed: { opacity: 0.78, transform: [{ scale: 0.96 }] },
  navIconWrap: { width: 42, height: 29, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  navIconWrapActive: { backgroundColor: COLORS.primarySoft },
  navLabel: { color: COLORS.textSecondary, fontSize: 9, marginTop: 1, fontWeight: "700" },
  navLabelActive: { color: COLORS.primary, fontSize: 9, marginTop: 1, fontWeight: "800" },
  backText: { color: COLORS.primary, fontSize: 14, fontWeight: "700", padding: 16 },
  loadingScreen: { flex: 1, alignItems: "center", justifyContent: "center" },
  loadingLabel: { flexDirection: "row", alignItems: "center", justifyContent: "center", padding: 12, gap: 9 },
  loadingLabelText: { color: COLORS.primary, fontSize: 12 },
  loadingPill: { position: "absolute", bottom: 122, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: COLORS.surface, borderColor: COLORS.primaryBorder, borderWidth: 1, borderRadius: 24, paddingHorizontal: 14, paddingVertical: 8, zIndex: 50, elevation: 50 },
  loadingPillText: { color: COLORS.textPrimary, fontSize: 11, fontWeight: "800" },
  aboutHero: { backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 22, padding: 20, marginTop: 12, marginBottom: 16 },
  aboutHeroTop: { flexDirection: "row", alignItems: "center", gap: 13 },
  aboutLogoMark: { width: 48, height: 48, borderRadius: 16, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.primaryBorder, alignItems: "center", justifyContent: "center" },
  aboutHeroText: { flex: 1 },
  aboutEyebrow: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "900", letterSpacing: 1.7 },
  aboutTitle: { color: COLORS.textPrimary, fontSize: 24, fontWeight: "900", marginTop: 4 },
  aboutVersionPill: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", backgroundColor: COLORS.elevated, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8, marginTop: 18, gap: 7 },
  aboutVersion: { color: COLORS.primary, fontSize: 10, fontWeight: "900", letterSpacing: 0.8 },
  aboutCurrentDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: "#72C58A" },
  aboutCurrentLabel: { color: "#72C58A", fontSize: 8, fontWeight: "900", letterSpacing: 0.7 },
  aboutHeroCaption: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 17, marginTop: 13 },
  aboutCardHeading: { flexDirection: "row", alignItems: "center", gap: 11, marginBottom: 15 },
  aboutHeadingIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: COLORS.elevated, alignItems: "center", justifyContent: "center" },
  aboutSectionCaption: { color: COLORS.textSecondary, fontSize: 10, marginTop: 3 },
  aboutNewPill: { backgroundColor: COLORS.primaryBorder, borderRadius: 7, paddingHorizontal: 8, paddingVertical: 5 },
  aboutNewPillText: { color: COLORS.primary, fontSize: 8, fontWeight: "900", letterSpacing: 0.7 },
  aboutFeatureRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 10 },
  aboutFeatureBullet: { color: COLORS.primary, fontSize: 10, fontWeight: "900", paddingTop: 2 },
  aboutFeatureText: { color: COLORS.textSecondary, fontSize: 11, lineHeight: 18, flex: 1 },
  aboutFeatureDivider: { height: 1, backgroundColor: "#343434", marginLeft: 27 },
  aboutContent: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 0, paddingBottom: 35 },
  aboutCard: { backgroundColor: COLORS.card, borderWidth: 1, borderColor: "#343434", borderRadius: 18, padding: 18, marginBottom: 15 },
  aboutSectionTitle: { color: COLORS.textPrimary, fontSize: 15, fontWeight: "900", marginBottom: 16 },
  creditRow: { gap: 5, paddingVertical: 8 },
  creditRole: { color: COLORS.textSecondary, fontSize: 9, fontWeight: "900", letterSpacing: 1.3 },
  creditName: { color: COLORS.primary, fontSize: 17, fontWeight: "900" },
  creditDivider: { height: 1, backgroundColor: COLORS.border, marginVertical: 8 },
  aboutBody: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 19, marginBottom: 10 },
  versionHistoryButton: { backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 14, paddingHorizontal: 18, paddingVertical: 15, marginBottom: 15, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  versionHistoryButtonText: { color: COLORS.primary, fontSize: 13, fontWeight: "900" },
  versionHistoryButtonIcon: { color: COLORS.primary, fontSize: 20, fontWeight: "700" },
  versionHistoryTitle: { color: COLORS.primary, fontSize: 13, fontWeight: "900", marginBottom: 14 },
  versionHistoryNote: { color: COLORS.textSecondary, fontSize: 10, lineHeight: 15, marginTop: 5 },
  adultAccessStatus: { alignSelf: "flex-start", backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: "#4A4A4A", borderRadius: 9, paddingHorizontal: 10, paddingVertical: 7, marginBottom: 12 },
  adultAccessStatusText: { color: COLORS.textSecondary, fontSize: 10, fontWeight: "900", letterSpacing: 0.4 },
  adultAccessButton: { backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.primaryBorder, borderRadius: 12, paddingVertical: 13, alignItems: "center" },
  adultAccessButtonText: { color: COLORS.textPrimary, fontSize: 12, fontWeight: "900" },
  adultAccessButtonSecondary: { backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: "#555555", borderRadius: 12, paddingVertical: 13, alignItems: "center" },
  adultAccessButtonSecondaryText: { color: "#D0D0D0", fontSize: 12, fontWeight: "900" },
  adultModalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.78)", justifyContent: "center", padding: 22 },
  adultModalCard: { backgroundColor: COLORS.card, borderColor: COLORS.primaryBorder, borderWidth: 1, borderRadius: 20, padding: 20 },
  adultModalTitle: { color: COLORS.textPrimary, fontSize: 20, fontWeight: "900", marginBottom: 8 },
  adultModalDescription: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 18, marginBottom: 18 },
  adultInputLabel: { color: "#D6D6D6", fontSize: 11, fontWeight: "800", marginBottom: 7 },
  adultInput: { backgroundColor: COLORS.background, borderColor: COLORS.border, borderWidth: 1, borderRadius: 10, color: "#FFFFFF", paddingHorizontal: 12, paddingVertical: 12, fontSize: 14, marginBottom: 14 },
  adultModalButtons: { flexDirection: "row", gap: 10, marginTop: 3 },
  adultModalCancel: { flex: 1, borderRadius: 10, backgroundColor: "#2B2B2B", paddingVertical: 12, alignItems: "center" },
  adultModalCancelText: { color: "#C9C9C9", fontSize: 12, fontWeight: "800" },
  adultModalConfirm: { flex: 1.3, borderRadius: 10, backgroundColor: COLORS.primaryDark, paddingVertical: 12, alignItems: "center" },
  adultModalConfirmText: { color: COLORS.background, fontSize: 12, fontWeight: "900" },
  adultModalFootnote: { color: "#777777", fontSize: 10, lineHeight: 15, marginTop: 14 },
  aboutFooter: { color: "#777777", textAlign: "center", fontSize: 10, marginTop: 8, letterSpacing: 1 },
});
