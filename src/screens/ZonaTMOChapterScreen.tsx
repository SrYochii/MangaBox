import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View, Text, Pressable, FlatList, StyleSheet, TextInput, Alert,
} from "react-native";
import { Image } from "expo-image";
import { COLORS } from "../theme";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import BookOpen from "lucide-react-native/icons/book-open";
import Search from "lucide-react-native/icons/search";
import Play from "lucide-react-native/icons/play";
import Check from "lucide-react-native/icons/check";
import Heart from "lucide-react-native/icons/heart";
import Bell from "lucide-react-native/icons/bell";
import Download from "lucide-react-native/icons/download";
import ListChecks from "lucide-react-native/icons/list-checks";
import X from "lucide-react-native/icons/x";

import ArrowUpDown from "lucide-react-native/icons/arrow-up-down";
import type { ZonaTMOChapter } from "../services/zonatmo";
import { getAniListMangaDetails, type AniListMangaDetails } from "../services/anilist";
import { getMangaDexSpanishSynopsis } from "../services/mangadex";
import { cleanSynopsisText } from "../utils/synopsis";

type Props = {
  mangaTitle: string;
  chapters: ZonaTMOChapter[];
  loading: boolean;
  error: string | null;
  onSelectChapter: (chapter: ZonaTMOChapter) => void;
  onBack: () => void;
  readChapterIds?: string[];
  coverUrl?: string | null;
  description?: string;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  isFollowed?: boolean;
  onToggleFollow?: () => void;
  downloadedChapterKeys?: string[];
  downloadingChapterKey?: string | null;
  downloadProgress?: { completed: number; total: number } | null;
  onDownloadChapter?: (chapter: ZonaTMOChapter) => void;
  onCancelDownload?: (chapter: ZonaTMOChapter) => void;
  onDownloadSelectedChapters?: (chapters: ZonaTMOChapter[]) => void;
  batchDownloadProgress?: { current: number; total: number; chapter: string } | null;
  onCancelBatchDownloads?: () => void;
  onDeleteDownload?: (chapter: ZonaTMOChapter) => void;
};

type SortOrder = "asc" | "desc";
type ReadFilter = "all" | "unread" | "read";

function chapterValue(chapter: ZonaTMOChapter, index: number): number {
  const raw = chapter.chapterNumber || chapter.title;
  const match = raw.match(/[0-9]+(?:[.,][0-9]+)?/);
  if (!match) return index;
  const value = Number(match[0].replace(",", "."));
  return Number.isFinite(value) ? value : index;
}

export function getSortedZonaTMOChapters(
  chapters: ZonaTMOChapter[],
  sortOrder: SortOrder = "asc"
): ZonaTMOChapter[] {
  return chapters
    .map((chapter, index) => ({ chapter, index, number: chapterValue(chapter, index) }))
    .sort((a, b) => {
      const difference = a.number - b.number;
      return sortOrder === "asc"
        ? difference || a.index - b.index
        : -difference || b.index - a.index;
    })
    .map(item => item.chapter);
}

export default function ZonaTMOChapterScreen({
  mangaTitle,
  chapters,
  loading,
  error,
  onSelectChapter,
  onBack,
  readChapterIds = [],
  coverUrl,
  description = "",
  isFavorite = false,
  onToggleFavorite,
  isFollowed = false,
  onToggleFollow,
  downloadedChapterKeys = [],
  downloadingChapterKey = null,
  downloadProgress = null,
  onDownloadChapter,
  onCancelDownload,
  onDownloadSelectedChapters,
  batchDownloadProgress = null,
  onCancelBatchDownloads,
  onDeleteDownload,
}: Props) {
  const [aniListDetails, setAniListDetails] = useState<AniListMangaDetails | null>(null);
  const [mangaDexSynopsis, setMangaDexSynopsis] = useState("");
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [synopsisLoading, setSynopsisLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const aniListController = new AbortController();
    const mangaDexController = new AbortController();
    const zonaSynopsis = cleanSynopsisText(description);

    setAniListDetails(null);
    setMangaDexSynopsis("");
    setDetailsLoading(true);
    setSynopsisLoading(!zonaSynopsis);

    getAniListMangaDetails(mangaTitle, { signal: aniListController.signal, priority: 50 })
      .then(details => {
        if (active) setAniListDetails(details);
      })
      .catch(() => {
        if (active) setAniListDetails(null);
      })
      .finally(() => {
        if (active) setDetailsLoading(false);
      });

    // MangaDex solo se consulta cuando ZonaTMO no entregó sinopsis.
    // El servicio exige coincidencia exacta del título traducido al español.
    if (!zonaSynopsis) {
      getMangaDexSpanishSynopsis(mangaTitle, { signal: mangaDexController.signal })
        .then(value => {
          if (active) setMangaDexSynopsis(value);
        })
        .finally(() => {
          if (active) setSynopsisLoading(false);
        });
    } else {
      setSynopsisLoading(false);
    }

    return () => {
      active = false;
      aniListController.abort();
      mangaDexController.abort();
    };
  }, [mangaTitle, description]);

  const zonaSynopsis = cleanSynopsisText(description);
  const cleanedMangaDexSynopsis = cleanSynopsisText(mangaDexSynopsis);
  const synopsis = zonaSynopsis || cleanedMangaDexSynopsis;
  const synopsisSource = zonaSynopsis ? "ZonaTMO" : cleanedMangaDexSynopsis ? "MangaDex" : "";
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");
  const [readFilter, setReadFilter] = useState<ReadFilter>("all");
  const [query, setQuery] = useState("");
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const sortedChapters = useMemo(
    () => getSortedZonaTMOChapters(chapters, sortOrder),
    [chapters, sortOrder]
  );

  const readChapterSet = useMemo(() => new Set(readChapterIds), [readChapterIds]);
  const downloadedSet = useMemo(() => new Set(downloadedChapterKeys), [downloadedChapterKeys]);
  const isRead = (chapter: ZonaTMOChapter) =>
    readChapterSet.has(chapter.chapterNumber || chapter.title);

  const readCount = useMemo(
    () => sortedChapters.filter(chapter => readChapterSet.has(chapter.chapterNumber || chapter.title)).length,
    [sortedChapters, readChapterSet]
  );
  const progress = sortedChapters.length > 0 ? Math.round((readCount / sortedChapters.length) * 100) : 0;

  const filteredChapters = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return sortedChapters.filter(chapter => {
      const matchesQuery = !normalizedQuery ||
        `${chapter.chapterNumber} ${chapter.title}`.toLocaleLowerCase().includes(normalizedQuery);
      const read = readChapterSet.has(chapter.chapterNumber || chapter.title);
      const matchesFilter = readFilter === "all" || (readFilter === "read" ? read : !read);
      return matchesQuery && matchesFilter;
    });
  }, [sortedChapters, query, readFilter, readChapterSet]);

  const selectableChapters = useMemo(() => filteredChapters.filter(chapter => !downloadedSet.has(chapter.chapterNumber || chapter.title)), [filteredChapters, downloadedSet]);
  const toggleSelectedChapter = (chapter: ZonaTMOChapter) => {
    const key = chapter.chapterNumber || chapter.title;
    setSelectedKeys(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  };
  const selectedChapters = useMemo(() => filteredChapters.filter(chapter => selectedKeys.includes(chapter.chapterNumber || chapter.title) && !downloadedSet.has(chapter.chapterNumber || chapter.title)), [filteredChapters, selectedKeys, downloadedSet]);
  const lastReadChapter = useMemo(
    () => [...sortedChapters].reverse().find(chapter => isRead(chapter)),
    [sortedChapters, readChapterSet]
  );

  const renderChapter = useCallback(({ item: chapter, index }: { item: ZonaTMOChapter; index: number }) => {
    const read = readChapterSet.has(chapter.chapterNumber || chapter.title);
    return (
      <Pressable
        style={({ pressed }) => [styles.chapterCard, selectedKeys.includes(chapter.chapterNumber || chapter.title) && styles.chapterSelected, pressed && styles.chapterPressed]}
        onPress={() => selectionMode ? toggleSelectedChapter(chapter) : onSelectChapter(chapter)}
      >
        <View style={[styles.chapterIndex, read && styles.chapterIndexRead]}>
          <Text style={[styles.chapterIndexText, read && styles.chapterIndexTextRead]}>
            {chapter.chapterNumber || String(index + 1)}
          </Text>
        </View>
        <View style={styles.chapterInfo}>
          <Text style={styles.chapterEyebrow}>CAPÍTULO</Text>
          <Text style={styles.chapterTitle} numberOfLines={2}>{chapter.title || `Capítulo ${chapter.chapterNumber}`}</Text>
          <Text style={styles.chapterMeta}>
            {downloadingChapterKey === (chapter.chapterNumber || chapter.title)
              ? `Descargando ${downloadProgress?.completed ?? 0}/${downloadProgress?.total ?? 0} páginas…`
              : downloadedSet.has(chapter.chapterNumber || chapter.title)
                ? "Descargado · Disponible offline"
                : read ? "Leído" : "Disponible para leer"}
          </Text>
        </View>
        <View style={styles.chapterActions}>
          {onDownloadChapter ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={downloadingChapterKey === (chapter.chapterNumber || chapter.title) ? "Cancelar descarga" : downloadedSet.has(chapter.chapterNumber || chapter.title) ? "Eliminar descarga" : "Descargar capítulo"}
              onPress={() => downloadingChapterKey === (chapter.chapterNumber || chapter.title)
                ? onCancelDownload?.(chapter)
                : downloadedSet.has(chapter.chapterNumber || chapter.title)
                ? Alert.alert("Eliminar descarga", "¿Quieres eliminar este capítulo descargado?", [
                    { text: "Cancelar", style: "cancel" },
                    { text: "Eliminar", style: "destructive", onPress: () => onDeleteDownload?.(chapter) },
                  ])
                : onDownloadChapter(chapter)}
              style={({ pressed }) => [styles.downloadButton, downloadedSet.has(chapter.chapterNumber || chapter.title) && styles.downloadButtonDone, pressed && styles.chapterPressed]}
            >
              {downloadingChapterKey === (chapter.chapterNumber || chapter.title)
                ? <X size={16} color={COLORS.danger} />
                : downloadedSet.has(chapter.chapterNumber || chapter.title)
                ? <Check size={16} color={COLORS.background} strokeWidth={3} />
                : <Download size={16} color={COLORS.primary} />}
            </Pressable>
          ) : null}
          <View style={[styles.readIcon, read && styles.readIconActive]}>
            {read ? <Check size={16} color={COLORS.background} strokeWidth={3} /> : <Play size={14} color={COLORS.primary} />}
          </View>
        </View>
      </Pressable>
    );
  }, [onSelectChapter, readChapterSet, downloadedSet, downloadingChapterKey, downloadProgress, onDownloadChapter, onCancelDownload, onDeleteDownload, selectionMode, selectedKeys, toggleSelectedChapter]);

  return (
    <View style={styles.container}>
      <FlatList
        data={loading || error ? [] : filteredChapters}
        keyExtractor={chapter => chapter.id}
        renderItem={renderChapter}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={(
          <>
        <Pressable onPress={onBack} style={styles.backButton} hitSlop={10}>
          <ArrowLeft size={18} color={COLORS.primary} strokeWidth={2.4} />
          <Text style={styles.backText}>Biblioteca</Text>
        </Pressable>

        <View style={styles.hero}>
          <View style={styles.heroGlow} />
          {coverUrl ? (
            <Image source={{ uri: coverUrl }} style={styles.cover} contentFit="cover" transition={180} />
          ) : (
            <View style={[styles.cover, styles.coverFallback]}>
              <BookOpen size={34} color={COLORS.primary} strokeWidth={1.7} />
            </View>
          )}
          <View style={styles.heroInfo}>
            <Text style={styles.kicker}>MANGABOX  •  ZONATMO</Text>
            <Text style={styles.title} numberOfLines={3}>{mangaTitle}</Text>
            <Text style={styles.chapterCount}>{chapters.length} capítulos disponibles</Text>
            <View style={styles.statusPill}>
              <View style={styles.statusDot} />
              <Text style={styles.statusText}>Biblioteca de lectura</Text>
            </View>
          </View>
        </View>

        <View style={styles.descriptionCard}>
          <View style={styles.descriptionHeader}>
            <View>
              <Text style={styles.sectionEyebrow}>CONOCE LA OBRA</Text>
              <Text style={styles.descriptionTitle}>Sinopsis</Text>
            </View>
            <View style={styles.descriptionHeaderActions}>
              {synopsisSource ? <Text style={styles.sourceBadge}>{synopsisSource}</Text> : null}
              {onToggleFavorite ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isFavorite ? "Quitar de favoritos" : "Agregar a favoritos"}
                  onPress={onToggleFavorite}
                  style={({ pressed }) => [styles.favoriteButton, isFavorite && styles.favoriteButtonActive, pressed && styles.favoriteButtonPressed]}
                  hitSlop={6}
                >
                  <Heart size={15} color={isFavorite ? COLORS.background : COLORS.primary} fill={isFavorite ? COLORS.background : "transparent"} strokeWidth={2.4} />
                  <Text style={[styles.favoriteButtonText, isFavorite && styles.favoriteButtonTextActive]}>
                    {isFavorite ? "En favoritos" : "Agregar a favoritos"}
                  </Text>
                </Pressable>
              ) : null}
              {onToggleFollow ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isFollowed ? "Dejar de seguir manga" : "Seguir manga"}
                  onPress={onToggleFollow}
                  style={({ pressed }) => [styles.favoriteButton, isFollowed && styles.favoriteButtonActive, pressed && styles.favoriteButtonPressed]}
                  hitSlop={6}
                >
                  <Bell size={15} color={isFollowed ? COLORS.background : COLORS.primary} fill={isFollowed ? COLORS.background : "transparent"} strokeWidth={2.3} />
                  <Text style={[styles.favoriteButtonText, isFollowed && styles.favoriteButtonTextActive]}>{isFollowed ? "Siguiendo" : "Seguir"}</Text>
                </Pressable>
              ) : null}

            </View>
          </View>
          {synopsis ? (
            <>
              <Text style={styles.descriptionText} numberOfLines={descriptionExpanded ? undefined : 4}>
                {synopsis}
              </Text>
              {synopsis.length > 190 ? (
                <Pressable onPress={() => setDescriptionExpanded(value => !value)} hitSlop={8}>
                  <Text style={styles.readMore}>{descriptionExpanded ? "Leer menos" : "Leer más"}</Text>
                </Pressable>
              ) : null}
            </>
          ) : (
            <Text style={styles.descriptionPlaceholder}>
              {synopsisLoading ? "Buscando una sinopsis en español…" : detailsLoading ? "Cargando datos de la obra…" : "Sinopsis en español no disponible."}
            </Text>
          )}
          {(aniListDetails?.genres.length || aniListDetails?.year || aniListDetails?.status) ? (
            <View style={styles.metadataBlock}>
              <View style={styles.metadataSummary}>
                {aniListDetails.year ? <Text style={styles.metadataYear}>AÑO · {aniListDetails.year}</Text> : null}
                {aniListDetails.status ? <Text style={styles.metadataStatus}>ESTADO · {aniListDetails.status}</Text> : null}
              </View>
              {aniListDetails.genres.length ? (
                <View style={styles.genreRow}>
                  {aniListDetails.genres.map((genre, index) => (
                    <View key={`${genre}-${index}`} style={styles.genreChip}><Text style={styles.genreText}>{genre}</Text></View>
                  ))}
                </View>
              ) : null}
              <Text style={styles.metadataSource}>Datos adicionales: AniList</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.progressCard}>
          <View style={styles.progressTop}>
            <View>
              <Text style={styles.sectionEyebrow}>TU PROGRESO</Text>
              <Text style={styles.progressTitle}>{readCount} de {chapters.length} capítulos leídos</Text>
            </View>
            <Text style={styles.progressPercent}>{progress}%</Text>
          </View>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress}%` }]} />
          </View>
          <Pressable
            disabled={!lastReadChapter}
            onPress={() => lastReadChapter && onSelectChapter(lastReadChapter)}
            style={({ pressed }) => [styles.continueButton, !lastReadChapter && styles.continueDisabled, pressed && lastReadChapter && styles.pressed]}
          >
            <Play size={15} color={COLORS.background} fill={COLORS.background} />
            <Text style={styles.continueText}>{lastReadChapter ? `Continuar · Cap. ${lastReadChapter.chapterNumber || "—"}` : "Aún no tienes capítulos leídos"}</Text>
          </Pressable>
        </View>

        <View style={styles.listHeader}>
          <View>
            <Text style={styles.sectionEyebrow}>LECTURA</Text>
            <Text style={styles.listTitle}>Capítulos</Text>
          </View>
          <View style={styles.listHeaderActions}>
          <Pressable style={[styles.selectButton, selectionMode && styles.selectButtonActive]} onPress={() => { setSelectionMode(value => !value); setSelectedKeys([]); }}>
            <ListChecks size={15} color={selectionMode ? COLORS.background : COLORS.primary} />
            <Text style={[styles.sortText, selectionMode && styles.selectButtonTextActive]}>{selectionMode ? "Cancelar" : "Seleccionar"}</Text>
          </Pressable>
          <Pressable
            style={styles.sortButton}
            onPress={() => setSortOrder(current => current === "asc" ? "desc" : "asc")}
          >
            <ArrowUpDown size={15} color={COLORS.primary} />
            <Text style={styles.sortText}>{sortOrder === "asc" ? "Más antiguos" : "Más recientes"}</Text>
          </Pressable>
          </View>
        </View>

        <View style={styles.searchBox}>
          <Search size={17} color="#898989" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Buscar capítulo..."
            placeholderTextColor="#777777"
            style={styles.searchInput}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
        </View>

        <View style={styles.filterRow}>
          {([
            ["all", "Todos"],
            ["unread", "Pendientes"],
            ["read", "Leídos"],
          ] as [ReadFilter, string][]).map(([value, label]) => (
            <Pressable
              key={value}
              onPress={() => setReadFilter(value)}
              style={[styles.filterChip, readFilter === value && styles.filterChipActive]}
            >
              <Text style={[styles.filterText, readFilter === value && styles.filterTextActive]}>{label}</Text>
            </Pressable>
          ))}
          <Text style={styles.resultCount}>{filteredChapters.length}</Text>
        </View>
        {selectionMode ? (
          <View style={styles.batchPanel}>
            <View style={styles.batchPanelTop}>
              <Text style={styles.batchSelectionText}>{selectedKeys.length} seleccionados · {selectableChapters.length} disponibles</Text>
              <Pressable onPress={() => setSelectedKeys(selectableChapters.map(chapter => chapter.chapterNumber || chapter.title))}>
                <Text style={styles.batchSelectAll}>Seleccionar visibles</Text>
              </Pressable>
            </View>
            {batchDownloadProgress ? (
              <View style={styles.batchProgressBlock}>
                <Text style={styles.batchProgressText}>Descargando {batchDownloadProgress.current}/{batchDownloadProgress.total} · Cap. {batchDownloadProgress.chapter}</Text>
                <Pressable onPress={onCancelBatchDownloads} style={styles.batchCancelButton}><X size={14} color={COLORS.danger} /><Text style={styles.batchCancelText}>Detener cola</Text></Pressable>
              </View>
            ) : (
              <Pressable disabled={!selectedChapters.length} onPress={() => onDownloadSelectedChapters?.(selectedChapters)} style={[styles.batchStartButton, !selectedChapters.length && styles.batchStartDisabled]}>
                <Download size={16} color={COLORS.background} /><Text style={styles.batchStartText}>Descargar {selectedChapters.length} capítulos</Text>
              </Pressable>
            )}
          </View>
        ) : null}

          </>
        )}
        ListEmptyComponent={loading ? (
          <Text style={styles.message}>Consultando capítulos…</Text>
        ) : error ? (
          <Text style={styles.message}>{error}</Text>
        ) : (
          <View style={styles.emptyState}>
            <BookOpen size={26} color="#777777" />
            <Text style={styles.emptyTitle}>No encontramos capítulos</Text>
            <Text style={styles.emptyText}>Prueba otra búsqueda o cambia el filtro.</Text>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  content: { paddingHorizontal: 18, paddingTop: 10, paddingBottom: 28 },
  backButton: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingRight: 14, marginBottom: 8 },
  backText: { color: COLORS.primary, fontSize: 13, fontWeight: "800" },
  hero: { minHeight: 198, flexDirection: "row", alignItems: "center", padding: 14, borderRadius: 24, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border, overflow: "hidden" },
  heroGlow: { position: "absolute", width: 180, height: 180, borderRadius: 90, right: -75, top: -80, backgroundColor: COLORS.primaryBorder, opacity: 0.28 },
  cover: { width: 118, height: 166, borderRadius: 15, backgroundColor: COLORS.elevated, borderWidth: 1, borderColor: COLORS.border },
  coverFallback: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: COLORS.primaryBorder },
  heroInfo: { flex: 1, paddingLeft: 15, justifyContent: "center" },
  kicker: { color: COLORS.primary, fontSize: 9, fontWeight: "900", letterSpacing: 1.35, marginBottom: 7 },
  title: { color: COLORS.textPrimary, fontSize: 20, lineHeight: 25, fontWeight: "900" },
  chapterCount: { color: "#AAA69A", fontSize: 11, marginTop: 8 },
  statusPill: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", marginTop: 10, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 20, backgroundColor: COLORS.primarySoft, gap: 6 },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.primary },
  statusText: { color: COLORS.primary, fontSize: 9, fontWeight: "800" },
  descriptionCard: { marginTop: 14, padding: 16, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  descriptionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 },
  descriptionHeaderActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 7, flexShrink: 1 },
  favoriteButton: { minHeight: 38, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 11, borderWidth: 1, borderColor: COLORS.primaryBorder, backgroundColor: COLORS.primarySoft },
  favoriteButtonActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  favoriteButtonPressed: { opacity: 0.78 },
  favoriteButtonText: { color: COLORS.primary, fontSize: 9, fontWeight: "900" },
  favoriteButtonTextActive: { color: COLORS.background },
  descriptionTitle: { color: COLORS.textPrimary, fontSize: 17, fontWeight: "900", marginTop: 4 },
  sourceBadge: { color: COLORS.primary, fontSize: 9, fontWeight: "900", paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10, backgroundColor: COLORS.primarySoft, overflow: "hidden" },
  descriptionText: { color: COLORS.textSecondary, fontSize: 12, lineHeight: 19 },
  descriptionPlaceholder: { color: "#8E8A80", fontSize: 11, lineHeight: 18 },
  readMore: { color: COLORS.primary, fontSize: 11, fontWeight: "900", marginTop: 9 },
  metadataBlock: { borderTopWidth: 1, borderTopColor: COLORS.border, marginTop: 14, paddingTop: 12 },
  metadataSummary: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 },
  metadataYear: { color: COLORS.primary, fontSize: 10, fontWeight: "900" },
  metadataStatus: { color: COLORS.textSecondary, fontSize: 10, fontWeight: "800" },
  genreRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  genreChip: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 12, backgroundColor: COLORS.primarySoft, borderWidth: 1, borderColor: COLORS.border },
  genreText: { color: COLORS.primary, fontSize: 9, fontWeight: "800" },
  metadataSource: { color: "#77736A", fontSize: 9, marginTop: 9 },
  progressCard: { marginTop: 14, padding: 16, borderRadius: 20, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  progressTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  sectionEyebrow: { color: COLORS.primaryDark, fontSize: 9, fontWeight: "900", letterSpacing: 1.4 },
  progressTitle: { color: COLORS.textPrimary, fontSize: 13, fontWeight: "800", marginTop: 5 },
  progressPercent: { color: COLORS.primary, fontSize: 22, fontWeight: "900" },
  progressTrack: { height: 7, backgroundColor: COLORS.border, borderRadius: 8, overflow: "hidden", marginTop: 13 },
  progressFill: { height: "100%", backgroundColor: COLORS.primary, borderRadius: 8 },
  continueButton: { minHeight: 42, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 13, borderRadius: 12, backgroundColor: COLORS.primary, paddingHorizontal: 12 },
  continueDisabled: { backgroundColor: COLORS.border },
  continueText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  pressed: { opacity: 0.78 },
  listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", marginTop: 24, marginBottom: 12 },
  listHeaderActions: { flexDirection: "row", alignItems: "center", gap: 7 },
  selectButton: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 9, borderRadius: 11, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.card },
  selectButtonActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  selectButtonTextActive: { color: COLORS.background },
  listTitle: { color: COLORS.textPrimary, fontSize: 23, fontWeight: "900", marginTop: 3 },
  sortButton: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, paddingVertical: 9, borderRadius: 11, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.card },
  sortText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  searchBox: { minHeight: 45, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 13, borderRadius: 13, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  searchInput: { flex: 1, color: COLORS.textPrimary, fontSize: 12, paddingVertical: 9 },
  filterRow: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 11, marginBottom: 13 },
  filterChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  filterChipActive: { backgroundColor: COLORS.primarySoft, borderColor: COLORS.primaryDark },
  filterText: { color: "#9D9A91", fontSize: 10, fontWeight: "800" },
  filterTextActive: { color: COLORS.primary },
  resultCount: { marginLeft: "auto", color: "#8D887C", fontSize: 10, fontWeight: "800" },
  chapterCard: { minHeight: 82, flexDirection: "row", alignItems: "center", padding: 12, marginBottom: 9, borderRadius: 16, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.border },
  chapterSelected: { borderColor: COLORS.primary, backgroundColor: COLORS.surface },
  chapterPressed: { backgroundColor: COLORS.surface, borderColor: COLORS.primaryBorder },
  batchPanel: { marginBottom: 12, padding: 12, borderRadius: 13, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder, gap: 10 },
  batchPanelTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  batchSelectionText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  batchSelectAll: { color: COLORS.primary, fontSize: 10, fontWeight: "900" },
  batchStartButton: { minHeight: 42, borderRadius: 10, backgroundColor: COLORS.primary, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  batchStartDisabled: { opacity: 0.45 },
  batchStartText: { color: COLORS.background, fontSize: 11, fontWeight: "900" },
  batchProgressBlock: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  batchProgressText: { flex: 1, color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  batchCancelButton: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: COLORS.primarySoft },
  batchCancelText: { color: COLORS.danger, fontSize: 9, fontWeight: "900" },
  chapterIndex: { width: 51, height: 53, alignItems: "center", justifyContent: "center", borderRadius: 12, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder },
  chapterIndexRead: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chapterIndexText: { color: COLORS.primary, fontSize: 13, fontWeight: "900" },
  chapterIndexTextRead: { color: COLORS.background },
  chapterInfo: { flex: 1, paddingHorizontal: 12 },
  chapterActions: { flexDirection: "row", alignItems: "center", gap: 7 },
  downloadButton: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder },
  downloadButtonDone: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chapterEyebrow: { color: COLORS.primaryDark, fontSize: 8, fontWeight: "900", letterSpacing: 1.1 },
  chapterTitle: { color: COLORS.textPrimary, fontSize: 12, fontWeight: "800", marginTop: 3 },
  chapterMeta: { color: "#929087", fontSize: 10, marginTop: 5 },
  readIcon: { width: 31, height: 31, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.primaryBorder },
  readIconActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  message: { color: COLORS.textSecondary, textAlign: "center", lineHeight: 21, marginTop: 28, paddingHorizontal: 15 },
  emptyState: { alignItems: "center", paddingVertical: 35, paddingHorizontal: 20, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.elevated, marginTop: 5 },
  emptyTitle: { color: COLORS.textPrimary, fontSize: 13, fontWeight: "800", marginTop: 10 },
  emptyText: { color: "#929087", fontSize: 11, marginTop: 5, textAlign: "center" },
});
