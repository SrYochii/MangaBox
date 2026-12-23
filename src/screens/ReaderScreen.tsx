import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View, Text, FlatList, Pressable, StyleSheet, AppState, useWindowDimensions,
  NativeSyntheticEvent, NativeScrollEvent,
} from "react-native";
import { Image } from "expo-image";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureDetector, GestureHandlerRootView, useNativeGesture, usePanGesture, usePinchGesture, useSimultaneousGestures } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { getReadingProgress, saveReadingProgress, markChapterRead } from "../database/db";
import { COLORS } from "../theme";

type ReaderPage = { id: number; uri: string; fallbackUris?: string[]; aspectRatio?: number; };

const MAX_ZOOM = 8;
const MAX_TRACKED_HITOMI_PREFETCHES = 8;
const MAX_CONCURRENT_HITOMI_PREFETCHES = 2;
const MAX_QUEUED_HITOMI_PREFETCHES = 2;

type HitomiPrefetchJob = {
  sessionId: number;
  uri: string;
  referer: string;
  isValid: () => boolean;
  onSuccess: () => void;
};

let nextHitomiPrefetchSessionId = 0;
let activeHitomiPrefetchCount = 0;
let queuedHitomiPrefetches: HitomiPrefetchJob[] = [];
const activeHitomiPrefetchUris = new Set<string>();

function pumpQueuedHitomiPrefetches(): void {
  while (
    activeHitomiPrefetchCount < MAX_CONCURRENT_HITOMI_PREFETCHES &&
    queuedHitomiPrefetches.length > 0
  ) {
    const job = queuedHitomiPrefetches.shift()!;
    if (!job.isValid() || activeHitomiPrefetchUris.has(job.uri)) continue;

    activeHitomiPrefetchCount += 1;
    activeHitomiPrefetchUris.add(job.uri);
    void Image.prefetch(job.uri, {
      cachePolicy: "disk",
      headers: { Referer: job.referer },
    }).then(success => {
      if (success && job.isValid()) job.onSuccess();
    }).catch(() => {
      // La página visible puede volver a intentar cargar la imagen.
    }).finally(() => {
      activeHitomiPrefetchUris.delete(job.uri);
      activeHitomiPrefetchCount = Math.max(0, activeHitomiPrefetchCount - 1);
      pumpQueuedHitomiPrefetches();
    });
  }
}

function replaceQueuedHitomiPrefetches(sessionId: number, jobs: HitomiPrefetchJob[]): void {
  queuedHitomiPrefetches = queuedHitomiPrefetches.filter(job => job.sessionId !== sessionId);
  const queuedUris = new Set(queuedHitomiPrefetches.map(job => job.uri));
  for (const job of jobs) {
    if (queuedUris.has(job.uri) || activeHitomiPrefetchUris.has(job.uri)) continue;
    queuedUris.add(job.uri);
    queuedHitomiPrefetches.push(job);
  }
  if (queuedHitomiPrefetches.length > MAX_QUEUED_HITOMI_PREFETCHES) {
    queuedHitomiPrefetches = queuedHitomiPrefetches.slice(-MAX_QUEUED_HITOMI_PREFETCHES);
  }
  pumpQueuedHitomiPrefetches();
}

function cancelQueuedHitomiPrefetches(sessionId: number): void {
  queuedHitomiPrefetches = queuedHitomiPrefetches.filter(job => job.sessionId !== sessionId);
}
type ZoomablePageProps = {
  page: ReaderPage;
  onLoad: (pageId: number, event: any) => void;
  onError: (pageId: number) => void;
  imageReferer: string;
  performanceMode: "normal" | "hitomi";
};

const ZoomablePage = React.memo(function ZoomablePage({
  page, onLoad, onError, imageReferer, performanceMode,
}: ZoomablePageProps) {
  const candidates = [page.uri, ...(page.fallbackUris ?? [])];
  const [candidateIndex, setCandidateIndex] = useState(0);
  useEffect(() => { setCandidateIndex(0); }, [page.uri]);
  return (
    <View style={styles.zoomViewport}>
      <Image
        source={{ uri: candidates[candidateIndex] ?? page.uri, headers: { Referer: imageReferer } }}
        style={styles.image}
        contentFit="contain"
        allowDownscaling={true}
        onLoad={(event) => onLoad(page.id, event)}
        // Hitomi puede tener cientos de páginas: no retener todas las imágenes
        // decodificadas en la caché RAM durante toda la sesión de lectura.
        cachePolicy={performanceMode === "hitomi" ? "disk" : "memory-disk"}
        onError={() => {
          if (candidateIndex + 1 < candidates.length) setCandidateIndex(index => index + 1);
          else onError(page.id);
        }}
      />
    </View>
  );
});

type ReaderPageRowProps = {
  page: ReaderPage;
  height: number;
  failed: boolean;
  onLoad: (pageId: number, event: any) => void;
  onError: (pageId: number) => void;
  onRetry: (pageId: number) => void;
  imageReferer: string;
  performanceMode: "normal" | "hitomi";
};

// Mantiene estables las páginas que no cambiaron aunque FlatList reciba
// nuevas funciones de renderizado por el avance del lector.
const ReaderPageRow = React.memo(function ReaderPageRow({
  page, height, failed, onLoad, onError, onRetry, imageReferer, performanceMode,
}: ReaderPageRowProps) {
  return (
    <View style={[styles.page, { height }]}>
      {failed ? (
        <View style={styles.imageError}>
          <Text style={styles.imageErrorTitle}>No se pudo cargar esta página</Text>
          <Pressable style={styles.retryButton} onPress={() => onRetry(page.id)}>
            <Text style={styles.retryText}>Reintentar imagen</Text>
          </Pressable>
        </View>
      ) : (
        <ZoomablePage page={page} onLoad={onLoad} onError={onError} imageReferer={imageReferer} performanceMode={performanceMode} />
      )}
    </View>
  );
});

type Props = {
  mangaId: string;
  chapter: string;
  title: string;
  pages: ReaderPage[];
  initialPage?: number;
  onBack: () => void;
  onPreviousChapter?: () => void;
  onNextChapter?: () => void;
  hasPreviousChapter?: boolean;
  hasNextChapter?: boolean;
  sourceUrl?: string;
  coverUrl?: string | null;
  imageReferer?: string;
  onChapterCompleted?: () => void;
  performanceMode?: "normal" | "hitomi";
};

export default function ReaderScreen({
  mangaId, chapter, title, pages, initialPage = 1, onBack,
  onPreviousChapter, onNextChapter, hasPreviousChapter = false, hasNextChapter = false,
  sourceUrl, coverUrl, imageReferer = "https://zonatmo.org/", onChapterCompleted,
  performanceMode = "normal",
}: Props) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const scrollRef = useRef<FlatList<ReaderPage>>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [failedPages, setFailedPages] = useState<Record<number, boolean>>({});
  // Un único zoom transforma el área completa del capítulo, no cada imagen por separado.
  const zoomScale = useSharedValue(1);
  const zoomTranslateX = useSharedValue(0);
  const zoomTranslateY = useSharedValue(0);
  const zoomStartScale = useSharedValue(1);
  const zoomStartX = useSharedValue(0);
  const zoomStartY = useSharedValue(0);
  const zoomStartFocalX = useSharedValue(0);
  const zoomStartFocalY = useSharedValue(0);
  // El gesto de arrastre solo puede reconocer toques cuando el zoom está activo.
  // A 1x, FlatList conserva el control completo del desplazamiento vertical.
  const panEnabled = useSharedValue(false);
  // Coordina el gesto nativo de FlatList con el pinch: el scroll debe permitir
  // que el pinch se active aunque el primer dedo haya iniciado el desplazamiento.
  const nativeScrollEnabled = useSharedValue(true);
  const nativeScrollGesture = useNativeGesture({ enabled: nativeScrollEnabled });
  // Compartir solo la altura total con los worklets evita capturar y copiar
  // el arreglo completo de offsets (una entrada por página) en cada gesto.
  const chapterContentHeight = useSharedValue(0);
  const panStartX = useSharedValue(0);
  const panStartY = useSharedValue(0);
  const [viewportSize, setViewportSize] = useState({ width: windowWidth, height: 0 });
  const [readerWidth, setReaderWidth] = useState(windowWidth);
  const [pageAspectRatios, setPageAspectRatios] = useState<Record<number, number>>(() => Object.fromEntries(pages.filter(page => page.aspectRatio && page.aspectRatio > 0).map(page => [page.id, page.aspectRatio!])));
  const metadataRatioPageIds = useMemo(
    () => new Set(pages.filter(page => page.aspectRatio && page.aspectRatio > 0).map(page => page.id)),
    [pages],
  );
  const completionSaved = useRef(false);
  // Agrupa los eventos de fin de desplazamiento para guardar solo la última página.
  const pendingProgressPage = useRef<number | null>(null);
  const lastSavedPage = useRef<number | null>(null);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingProgress = useRef(false);
  const flushProgressRef = useRef<() => Promise<void>>(async () => {});
  // Mientras el usuario no toque el lector, ajusta la posición si llegan alturas reales.
  const restoreTargetPage = useRef<number | null>(null);
  const lastScrollY = useRef(0);
  const scrollOffset = useRef(0);
  const pendingLayoutAnchor = useRef<{ pageIndex: number; progress: number } | null>(null);
  const directionDistance = useRef(0);
  const scrollDirection = useRef<"up" | "down" | null>(null);
  const [readerUiVisible, setReaderUiVisible] = useState(true);
  const readerUiVisibleRef = useRef(true);

  function updateReaderUiVisibility(visible: boolean) {
    if (readerUiVisibleRef.current === visible) return;
    readerUiVisibleRef.current = visible;
    setReaderUiVisible(visible);
  }

  const pageHeight = useCallback((pageId: number) => {
    return readerWidth * (pageAspectRatios[pageId] ?? 1.4);
  }, [readerWidth, pageAspectRatios]);

  // Calcula los desplazamientos una sola vez cuando cambian las páginas o sus alturas.
  // Evita recorrer de nuevo todas las páginas cada vez que se navega.
  const pageOffsets = useMemo(() => {
    const offsets: number[] = [0];
    for (let index = 0; index < pages.length; index++) {
      offsets.push(offsets[index] + pageHeight(pages[index].id));
    }
    return offsets;
  }, [pages, pageHeight]);

  useEffect(() => {
    chapterContentHeight.value = pageOffsets[pageOffsets.length - 1] ?? 0;
  }, [pageOffsets, chapterContentHeight]);

  function pageOffset(index: number) {
    return pageOffsets[Math.max(0, Math.min(index, pages.length))] ?? 0;
  }

  const captureScrollAnchor = useCallback(() => {
    if (pages.length === 0) return;
    const offset = Math.max(0, scrollOffset.current);
    let pageIndex = 0;
    while (pageIndex < pages.length - 1 && offset >= pageOffsets[pageIndex + 1]) {
      pageIndex += 1;
    }
    const start = pageOffsets[pageIndex] ?? 0;
    const height = Math.max(1, (pageOffsets[pageIndex + 1] ?? start + 1) - start);
    pendingLayoutAnchor.current = {
      pageIndex,
      progress: Math.max(0, Math.min(1, (offset - start) / height)),
    };
  }, [pages, pageOffsets]);
  const captureScrollAnchorRef = useRef(captureScrollAnchor);
  captureScrollAnchorRef.current = captureScrollAnchor;
  const pendingAspectRatios = useRef<Record<number, number>>({});
  const aspectRatioFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollIdleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isReaderScrolling = useRef(false);

  // Aplica las alturas reales en un solo lote y únicamente cuando el usuario
  // terminó de desplazarse. Así las imágenes que cargan tarde no frenan ni
  // recolocan la lista en medio de un gesto o de la inercia.
  const flushPendingAspectRatios = useCallback(() => {
    const updates = pendingAspectRatios.current;
    const entries = Object.entries(updates);
    if (entries.length === 0) return;

    pendingAspectRatios.current = {};
    if (restoreTargetPage.current === null) captureScrollAnchorRef.current();
    setPageAspectRatios(current => {
      let changed = false;
      const next = { ...current };
      for (const [id, ratio] of entries) {
        const pageIdNumber = Number(id);
        if (Math.abs((current[pageIdNumber] ?? 0) - ratio) >= 0.001) {
          next[pageIdNumber] = ratio;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const scheduleAspectRatioFlush = useCallback((delay = 180, markScrollIdle = false) => {
    if (scrollIdleTimer.current) clearTimeout(scrollIdleTimer.current);
    scrollIdleTimer.current = setTimeout(() => {
      scrollIdleTimer.current = null;
      // onScrollEndDrag ocurre antes de que termine la inercia. Solo marcamos
      // la lista como inactiva cuando vence este margen sin un nuevo evento
      // onMomentumScrollBegin (que cancela este temporizador).
      if (markScrollIdle) isReaderScrolling.current = false;
      if (isReaderScrolling.current) return;
      flushPendingAspectRatios();
    }, delay);
  }, [flushPendingAspectRatios]);

  // Agrupa las dimensiones de varias imágenes: actualizar alturas una por una
  // obliga a FlatList a recalcular y recolocar el contenido repetidamente.
  const handleImageLoad = useCallback((pageId: number, event: any) => {
    const source = event?.source ?? event?.nativeEvent?.source;
    const width = Number(source?.width);
    const height = Number(source?.height);
    if (width <= 0 || height <= 0) return;

    // Hitomi ya entrega las dimensiones en los metadatos de la galería.
    // Se conserva esa altura estable y no se recalcula al cargar la imagen.
    if (performanceMode === "hitomi" && metadataRatioPageIds.has(pageId)) return;
    pendingAspectRatios.current[pageId] = height / width;
    if (aspectRatioFlushTimer.current) return;

    aspectRatioFlushTimer.current = setTimeout(() => {
      aspectRatioFlushTimer.current = null;
      // No modificar alturas mientras FlatList está desplazándose: el cambio
      // de tamaño altera el contenido y puede sentirse como un salto o un freno.
      if (isReaderScrolling.current) return;
      flushPendingAspectRatios();
    }, 100);
  }, [flushPendingAspectRatios, performanceMode, metadataRatioPageIds]);

  useEffect(() => () => {
    if (aspectRatioFlushTimer.current) clearTimeout(aspectRatioFlushTimer.current);
    if (scrollIdleTimer.current) clearTimeout(scrollIdleTimer.current);
  }, []);

  const pinch = usePinchGesture({
    simultaneousWith: nativeScrollGesture,
    onBegin: () => {
      nativeScrollEnabled.value = false;
    },
    onActivate: (event) => {
      zoomStartScale.value = zoomScale.value;
      zoomStartX.value = zoomTranslateX.value;
      zoomStartY.value = zoomTranslateY.value;
      zoomStartFocalX.value = event.focalX - viewportSize.width / 2;
      zoomStartFocalY.value = event.focalY - viewportSize.height / 2;
    },
    onUpdate: (event) => {
      const nextScale = Math.max(1, Math.min(MAX_ZOOM, zoomStartScale.value * event.scale));
      const focalX = event.focalX - viewportSize.width / 2;
      const focalY = event.focalY - viewportSize.height / 2;
      const imageX = (zoomStartFocalX.value - zoomStartX.value) / zoomStartScale.value;
      const imageY = (zoomStartFocalY.value - zoomStartY.value) / zoomStartScale.value;
      const maxX = viewportSize.width * (nextScale - 1) / 2;
      const contentHeight = chapterContentHeight.value || viewportSize.height;
      const maxY = Math.max(0, (contentHeight * nextScale - viewportSize.height) / 2);
      zoomScale.value = nextScale;
      panEnabled.value = nextScale > 1.001;
      zoomTranslateX.value = nextScale === 1 ? 0 : Math.max(-maxX, Math.min(maxX, focalX - imageX * nextScale));
      zoomTranslateY.value = nextScale === 1 ? 0 : Math.max(-maxY, Math.min(maxY, focalY - imageY * nextScale));
    },
    onFinalize: () => {
      if (zoomScale.value <= 1.001) {
        zoomScale.value = 1;
        panEnabled.value = false;
        zoomTranslateX.value = 0;
        zoomTranslateY.value = 0;
      }
      // Cuando queda ampliado, la lista no debe robar el arrastre de un dedo;
      // al volver a 1x recupera el desplazamiento vertical normal.
      nativeScrollEnabled.value = zoomScale.value <= 1.001;
    },
  });

  // Cuando la página está ampliada, permite desplazar el contenido con un dedo.
  // El límite vertical contempla la altura completa del capítulo, no solo la pantalla.
  const pan = usePanGesture({
    enabled: panEnabled,
    simultaneousWith: nativeScrollGesture,
    onActivate: () => {
      panStartX.value = zoomTranslateX.value;
      panStartY.value = zoomTranslateY.value;
    },
    onUpdate: (event) => {
      if (zoomScale.value <= 1.001) return;
      const maxX = viewportSize.width * (zoomScale.value - 1) / 2;
      const contentHeight = chapterContentHeight.value || viewportSize.height;
      const maxY = Math.max(0, (contentHeight * zoomScale.value - viewportSize.height) / 2);
      zoomTranslateX.value = Math.max(-maxX, Math.min(maxX, panStartX.value + event.translationX));
      zoomTranslateY.value = Math.max(-maxY, Math.min(maxY, panStartY.value + event.translationY));
    },
  });

  const readerGestures = useSimultaneousGestures(pinch, pan);

  const globalZoomStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: zoomTranslateX.value },
      { translateY: zoomTranslateY.value },
      { scale: zoomScale.value },
    ],
  }));

  const handlePageError = useCallback((pageId: number) => {
    setFailedPages(current => current[pageId] ? current : { ...current, [pageId]: true });
  }, []);

  const retryPage = useCallback((pageId: number) => {
    setFailedPages(current => {
      if (!current[pageId]) return current;
      const next = { ...current };
      delete next[pageId];
      return next;
    });
  }, []);

  // Precarga limitada y direccional. Hitomi prepara hasta dos páginas en la
  // dirección del gesto y usa caché en disco para limitar la memoria retenida.
  const prefetchedPageUris = useRef<Set<string>>(new Set());
  const prefetchingPageUris = useRef<Set<string>>(new Set());
  const lastPrefetchPageIndex = useRef(-1);
  const hitomiPrefetchGeneration = useRef(0);
  const hitomiPrefetchSessionActive = useRef(false);
  const hitomiPrefetchSessionId = useRef<number | null>(null);
  const hitomiDesiredPageUris = useRef<Set<string>>(new Set());
  const failedPagesRef = useRef(failedPages);
  failedPagesRef.current = failedPages;

  // Image.prefetch no acepta AbortSignal. Al cerrar una sesión invalidamos su
  // generación y vaciamos la cola; solo terminan las peticiones ya iniciadas.
  useEffect(() => {
    prefetchedPageUris.current.clear();
    lastPrefetchPageIndex.current = -1;

    if (performanceMode !== "hitomi") {
      prefetchingPageUris.current.clear();
      return;
    }

    const generation = hitomiPrefetchGeneration.current + 1;
    const sessionId = ++nextHitomiPrefetchSessionId;
    hitomiPrefetchGeneration.current = generation;
    hitomiPrefetchSessionId.current = sessionId;
    hitomiPrefetchSessionActive.current = true;
    hitomiDesiredPageUris.current.clear();

    return () => {
      if (hitomiPrefetchGeneration.current !== generation) return;
      hitomiPrefetchGeneration.current += 1;
      hitomiPrefetchSessionActive.current = false;
      hitomiPrefetchSessionId.current = null;
      hitomiDesiredPageUris.current.clear();
      cancelQueuedHitomiPrefetches(sessionId);
      prefetchedPageUris.current.clear();
      lastPrefetchPageIndex.current = -1;
      // Las solicitudes activas (máximo dos, compartidas entre capítulos) no
      // son cancelables por Expo Image y liberan sus referencias al terminar.
    };
  }, [mangaId, chapter, pages, performanceMode]);

  const prefetchAhead = useCallback((pageIndex: number, direction: "up" | "down" = "down") => {
    const isHitomi = performanceMode === "hitomi";
    if (!isHitomi) {
      const nearbyPages = pages
        .slice(pageIndex + 1, pageIndex + 4)
        .filter(page => !failedPages[page.id] &&
          !prefetchedPageUris.current.has(page.uri) &&
          !prefetchingPageUris.current.has(page.uri));
      nearbyPages.forEach(page => prefetchingPageUris.current.add(page.uri));
      void Promise.all(nearbyPages.map(async page => {
        try {
          const success = await Image.prefetch(page.uri, {
            cachePolicy: "memory-disk",
            headers: { Referer: imageReferer },
          });
          if (success) prefetchedPageUris.current.add(page.uri);
        } catch {
          // Si falla, la imagen podrá volver a intentarse al entrar en ventana.
        } finally {
          prefetchingPageUris.current.delete(page.uri);
        }
      }));
      return;
    }
    const aheadCount = 2;
    const targets = Array.from({ length: aheadCount }, (_, offset) =>
      direction === "down" ? pageIndex + 1 + offset : pageIndex - 1 - offset
    ).filter(index => index >= 0 && index < pages.length);

    // Descarta pendientes que ya no están en la dirección de desplazamiento.
    const targetPages = [...new Map(
      targets.map(index => pages[index]).filter((page): page is ReaderPage => !!page).map(page => [page.uri, page]),
    ).values()];
    const targetSet = new Set(targetPages.map(page => page.uri));
    hitomiDesiredPageUris.current = targetSet;
    const generation = hitomiPrefetchGeneration.current;
    const sessionId = hitomiPrefetchSessionId.current;
    if (!hitomiPrefetchSessionActive.current || sessionId === null) return;

    const jobs: HitomiPrefetchJob[] = targetPages
      .filter(page =>
        !failedPages[page.id] &&
        !prefetchedPageUris.current.has(page.uri) &&
        !activeHitomiPrefetchUris.has(page.uri)
      )
      .map(page => {
        const uri = page.uri;
        const pageId = page.id;
        return {
          sessionId,
          uri,
          referer: imageReferer,
          isValid: () =>
            hitomiPrefetchSessionActive.current &&
            hitomiPrefetchGeneration.current === generation &&
            hitomiPrefetchSessionId.current === sessionId &&
            hitomiDesiredPageUris.current.has(uri) &&
            !failedPagesRef.current[pageId],
          onSuccess: () => {
            prefetchedPageUris.current.add(uri);
            while (prefetchedPageUris.current.size > MAX_TRACKED_HITOMI_PREFETCHES) {
              const oldestUri = prefetchedPageUris.current.values().next().value;
              if (oldestUri === undefined) break;
              prefetchedPageUris.current.delete(oldestUri);
            }
          },
        };
      });

    // Reemplaza los pendientes anteriores de esta sesión; el scheduler global
    // evita duplicados y mantiene dos solicitudes activas como máximo.
    replaceQueuedHitomiPrefetches(sessionId, jobs);
  }, [pages, failedPages, imageReferer, performanceMode]);

  useEffect(() => {
    const direction = performanceMode === "hitomi" && scrollDirection.current === "up" ? "up" : "down";
    prefetchAhead(Math.max(0, currentPage - 1), direction);
  }, [currentPage, prefetchAhead, performanceMode]);


  const flushProgress = useCallback(async () => {
    if (persistTimer.current) {
      clearTimeout(persistTimer.current);
      persistTimer.current = null;
    }
    if (performanceMode === "hitomi") {
      pendingProgressPage.current = null;
      return;
    }
    if (savingProgress.current) return;
    const page = pendingProgressPage.current;
    if (page === null || page === lastSavedPage.current) {
      pendingProgressPage.current = null;
      return;
    }

    pendingProgressPage.current = null;
    savingProgress.current = true;
    try {
      await saveReadingProgress(mangaId, chapter, page, pages.length, { title, sourceUrl, coverUrl });
      lastSavedPage.current = page;
      if (pages.length > 0 && page >= pages.length && !completionSaved.current) {
        completionSaved.current = true;
        await markChapterRead(mangaId, chapter);
        onChapterCompleted?.();
      }
    } catch (error) {
      if (pendingProgressPage.current === null) pendingProgressPage.current = page;
      completionSaved.current = false;
      console.error("No se pudo guardar el progreso de lectura:", error);
    } finally {
      savingProgress.current = false;
      if (pendingProgressPage.current !== null && pendingProgressPage.current !== lastSavedPage.current) {
        persistTimer.current = setTimeout(() => { void flushProgressRef.current(); }, 120);
      }
    }
  }, [mangaId, chapter, pages.length, title, sourceUrl, coverUrl, onChapterCompleted, performanceMode]);

  flushProgressRef.current = flushProgress;

  // Guarda la última página cuando la app pasa a segundo plano o pierde el foco.
  // iOS y Android pueden suspender la ejecución poco después de ese cambio.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", nextState => {
      if (nextState === "inactive" || nextState === "background") {
        void flushProgressRef.current();
      }
    });
    return () => subscription.remove();
  }, []);

  function persistProgress(page: number) {
    if (performanceMode === "hitomi") return;
    if (page === lastSavedPage.current && pendingProgressPage.current === null) return;
    pendingProgressPage.current = page;
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(() => { void flushProgressRef.current(); }, 220);
  }

  useEffect(() => {
    completionSaved.current = false;
    lastSavedPage.current = null;
    pendingProgressPage.current = null;
    restoreTargetPage.current = null;
    if (pages.length === 0) return;
    let cancelled = false;
    const restore = async () => {
      let savedPage = initialPage;
      try {
        if (performanceMode !== "hitomi") {
          const progress = await getReadingProgress(mangaId, chapter);
          if (progress?.page) savedPage = progress.page;
        }
      } catch (error) {
        console.warn("No se pudo recuperar la página guardada:", error);
      }
      if (cancelled) return;
      const page = Math.min(pages.length, Math.max(1, savedPage));
      setCurrentPage(page);
      pendingLayoutAnchor.current = null;
      restoreTargetPage.current = page;
      requestAnimationFrame(() => {
        // La restauración se ejecuta una sola vez. Si queda activa, los cambios
        // posteriores en las alturas de imágenes pueden provocar saltos.
        scrollRef.current?.scrollToOffset({
          offset: pageOffset(page - 1),
          animated: false,
        });
        restoreTargetPage.current = null;
      });
    };
    restore();
    return () => { cancelled = true; };
  }, [mangaId, chapter, initialPage, pages.length, performanceMode]);

  useEffect(() => {
    const anchor = pendingLayoutAnchor.current;
    if (anchor && restoreTargetPage.current === null) {
      pendingLayoutAnchor.current = null;
      const index = Math.max(0, Math.min(anchor.pageIndex, pages.length - 1));
      const pageId = pages[index]?.id;
      if (pageId !== undefined) {
        const offset = pageOffset(index) + pageHeight(pageId) * anchor.progress;
        const frame = requestAnimationFrame(() => {
          scrollRef.current?.scrollToOffset({ offset, animated: false });
          scrollOffset.current = offset;
        });
        return () => cancelAnimationFrame(frame);
      }
    }
    const targetPage = restoreTargetPage.current;
    if (targetPage === null || pages.length === 0) return;
    const frame = requestAnimationFrame(() => {
      scrollRef.current?.scrollToOffset({ offset: pageOffset(targetPage - 1), animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [pageOffsets, pages]);

  // Si se sale del capítulo antes de que termine el retraso, guarda la última página.
  useEffect(() => {
    return () => {
      if (persistTimer.current) {
        clearTimeout(persistTimer.current);
        persistTimer.current = null;
      }
      const page = pendingProgressPage.current;
      if (performanceMode === "hitomi") {
        pendingProgressPage.current = null;
        return;
      }
      if (page !== null && page !== lastSavedPage.current) {
        pendingProgressPage.current = null;
        void saveReadingProgress(mangaId, chapter, page, pages.length, { title, sourceUrl, coverUrl })
          .then(async () => {
            if (pages.length > 0 && page >= pages.length && !completionSaved.current) {
              completionSaved.current = true;
              await markChapterRead(mangaId, chapter);
              onChapterCompleted?.();
            }
          })
          .catch(error => console.error("No se pudo guardar el progreso al salir:", error));
      }
    };
  }, [mangaId, chapter, pages.length, title, sourceUrl, coverUrl, onChapterCompleted, performanceMode]);

  function handleReaderScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const currentY = Math.max(0, event.nativeEvent.contentOffset.y);
    scrollOffset.current = currentY;
    const delta = currentY - lastScrollY.current;
    lastScrollY.current = currentY;

    // Detecta la página actual con búsqueda binaria (sin recorrer todo el capítulo)
    // y adelanta la precarga durante el desplazamiento, no solo al detenerse.
    let low = 0;
    let high = pages.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((pageOffsets[middle + 1] ?? 0) <= currentY) low = middle + 1;
      else high = middle;
    }
    const visiblePageIndex = Math.max(0, Math.min(pages.length - 1, low));
    if (visiblePageIndex !== lastPrefetchPageIndex.current) {
      lastPrefetchPageIndex.current = visiblePageIndex;
      prefetchAhead(visiblePageIndex, delta >= 0 ? "down" : "up");
    }

    if (currentY <= 4) {
      directionDistance.current = 0;
      scrollDirection.current = null;
      updateReaderUiVisibility(true);
      return;
    }

    if (Math.abs(delta) < 1) return;
    const nextDirection = delta > 0 ? "down" : "up";
    if (scrollDirection.current !== nextDirection) {
      scrollDirection.current = nextDirection;
      directionDistance.current = 0;
    }
    directionDistance.current += Math.abs(delta);

    if (directionDistance.current >= 22) {
      updateReaderUiVisibility(nextDirection === "up");
      directionDistance.current = 0;
    }
  }

  function handleScrollEnd(event: NativeSyntheticEvent<NativeScrollEvent>) {
    if (pages.length === 0) return;
    const offset = Math.max(0, event.nativeEvent.contentOffset.y);

    // Busca binaria: evita recorrer todas las páginas al terminar cada gesto,
    // especialmente en capítulos largos.
    let low = 0;
    let high = pages.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((pageOffsets[middle + 1] ?? 0) <= offset) low = middle + 1;
      else high = middle;
    }

    const page = Math.min(pages.length, Math.max(1, low + 1));
    setCurrentPage(page);
    persistProgress(page);
  }

  function handleScrollEndDrag(event: NativeSyntheticEvent<NativeScrollEvent>) {
    handleScrollEnd(event);
    // No declarar inactiva la lista inmediatamente: en un gesto rápido puede
    // comenzar la inercia después de onScrollEndDrag. Si ocurre, el evento de
    // momentum cancela este temporizador y aplaza el ajuste hasta el final.
    scheduleAspectRatioFlush(260, true);
  }

  function handleMomentumScrollBegin() {
    isReaderScrolling.current = true;
    if (scrollIdleTimer.current) {
      clearTimeout(scrollIdleTimer.current);
      scrollIdleTimer.current = null;
    }
  }

  function handleMomentumScrollEnd(event: NativeSyntheticEvent<NativeScrollEvent>) {
    handleScrollEnd(event);
    isReaderScrolling.current = false;
    scheduleAspectRatioFlush(40);
  }

  function goToPage(page: number) {
    if (pages.length === 0) return;
    restoreTargetPage.current = null;
    const nextPage = Math.min(pages.length, Math.max(1, page));
    setCurrentPage(nextPage);
    persistProgress(nextPage);
    scrollRef.current?.scrollToOffset({ offset: pageOffset(nextPage - 1), animated: true });
  }

  // Mantener estable renderItem evita que FlatList vuelva a renderizar sus
  // celdas visibles cada vez que cambia el contador o la interfaz del lector.
  const keyExtractor = useCallback((page: ReaderPage) => String(page.id), []);
  // Hitomi puede tener capítulos con cientos de páginas. Como sus proporciones
  // vienen en los metadatos, FlatList conoce de antemano la altura y posición
  // exacta de cada fila: evita medir/recalcular páginas al saltar o desplazarse.
  const getPageLayout = useCallback((_data: ArrayLike<ReaderPage> | null | undefined, index: number) => {
    const page = pages[index];
    const length = page ? pageHeight(page.id) : readerWidth;
    return { length, offset: pageOffsets[index] ?? 0, index };
  }, [pages, pageHeight, pageOffsets, readerWidth]);
  const renderPage = useCallback(({ item: page }: { item: ReaderPage }) => (
    <ReaderPageRow
      page={page}
      height={pageHeight(page.id)}
      failed={!!failedPages[page.id]}
      onLoad={handleImageLoad}
      onError={handlePageError}
      onRetry={retryPage}
      imageReferer={imageReferer}
      performanceMode={performanceMode}
    />
  ), [pageHeight, failedPages, handleImageLoad, handlePageError, retryPage, imageReferer, performanceMode]);

  return (
    <GestureHandlerRootView style={styles.container}>
    <SafeAreaView style={styles.safeArea}>
      <View
        style={[styles.header, { top: Math.max(8, insets.top + 6) }, !readerUiVisible && styles.readerUiHidden]}
        pointerEvents={readerUiVisible ? "auto" : "none"}
      >
        <Pressable onPress={onBack} style={styles.backButton} hitSlop={8}><Text style={styles.back}>‹</Text></Pressable>
        <View style={styles.titleContainer}>
          <Text style={styles.readerLabel}>LEYENDO AHORA</Text>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <Text style={styles.chapter}>Capítulo {chapter}</Text>
        </View>
        <View style={styles.counterPill}><Text style={styles.counter}>{currentPage}/{pages.length}</Text></View>
      </View>

      <GestureDetector gesture={readerGestures}>
        <Animated.View
          style={[styles.readerViewport, globalZoomStyle]}
          onLayout={event => {
            const { width, height } = event.nativeEvent.layout;
            if (width > 0 && height > 0) setViewportSize({ width, height });
          }}
        >
      <GestureDetector gesture={nativeScrollGesture}>
      <FlatList
        ref={scrollRef}
        style={styles.reader}
        onLayout={event => {
          const nextWidth = Math.round(event.nativeEvent.layout.width);
          if (nextWidth > 0 && Math.abs(nextWidth - readerWidth) > 1) {
            if (restoreTargetPage.current === null) captureScrollAnchor();
            setReaderWidth(nextWidth);
          }
        }}
        data={pages}
        keyExtractor={keyExtractor}
        renderItem={renderPage}
        getItemLayout={getPageLayout}
        // Hitomi puede tener capítulos muy extensos. Al conocer getItemLayout,
        // renderizamos una ventana más pequeña para reducir memoria y trabajo
        // de montaje sin dejar vacíos al avanzar página por página.
        initialNumToRender={performanceMode === "hitomi" ? 2 : 3}
        maxToRenderPerBatch={performanceMode === "hitomi" ? 3 : 5}
        updateCellsBatchingPeriod={performanceMode === "hitomi" ? 50 : 35}
        windowSize={performanceMode === "hitomi" ? 5 : 7}
        removeClippedSubviews={false}
        // Evita el rebote elástico al llegar a los extremos (Android/iOS).
        bounces={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        onScroll={handleReaderScroll}
        // En cuanto el usuario toca o arrastra, se cancela cualquier ajuste
        // pendiente de restauración que pudiera mover la lista por su cuenta.
        onTouchStart={() => {
          pendingLayoutAnchor.current = null;
          restoreTargetPage.current = null;
          directionDistance.current = 0;
          scrollDirection.current = null;
        }}
        onScrollBeginDrag={(event) => {
          isReaderScrolling.current = true;
          if (scrollIdleTimer.current) {
            clearTimeout(scrollIdleTimer.current);
            scrollIdleTimer.current = null;
          }
          pendingLayoutAnchor.current = null;
          restoreTargetPage.current = null;
          lastScrollY.current = Math.max(0, event.nativeEvent.contentOffset.y);
          directionDistance.current = 0;
          scrollDirection.current = null;
        }}
        // Reduce el trabajo de JS durante desplazamientos intensos.
        // 32 ms reduce a la mitad los eventos JS frente a 16 ms sin perder
        // una respuesta suficientemente rápida para ocultar/mostrar controles.
        scrollEventThrottle={32}
        // Usa la desaceleración natural de la plataforma para un
        // desplazamiento vertical más continuo y menos brusco.
        decelerationRate="normal"
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        showsVerticalScrollIndicator={false}
      />
      </GestureDetector>
        </Animated.View>
      </GestureDetector>

      <View
        style={[styles.controls, !readerUiVisible && styles.readerUiHidden]}
        pointerEvents={readerUiVisible ? "auto" : "none"}
      >
        <Pressable style={[styles.controlButton, currentPage <= 1 && styles.disabled]} hitSlop={8} onPress={() => goToPage(currentPage - 1)} disabled={currentPage <= 1}>
          <Text style={styles.controlText}>‹  Anterior</Text>
        </Pressable>
        <View style={styles.pageIndicator}>
          <Text style={styles.pageText}>PÁGINA</Text>
          <Text style={styles.pageNumber}>{currentPage} <Text style={styles.pageTotal}>/ {pages.length}</Text></Text>
        </View>
        <Pressable style={[styles.controlButton, currentPage >= pages.length && styles.disabled]} hitSlop={8} onPress={() => goToPage(currentPage + 1)} disabled={currentPage >= pages.length}>
          <Text style={styles.controlText}>Siguiente  ›</Text>
        </Pressable>
      </View>

      <View
        style={[styles.chapterControls, !readerUiVisible && styles.readerUiHidden]}
        pointerEvents={readerUiVisible ? "auto" : "none"}
      >
        <Pressable
          style={[styles.chapterControlButton, !hasPreviousChapter && styles.disabled]} hitSlop={8}
          onPress={onPreviousChapter}
          disabled={!hasPreviousChapter}
        >
          <Text style={styles.chapterControlText}>‹  Capítulo anterior</Text>
        </Pressable>
        <Pressable
          style={[styles.chapterControlButton, !hasNextChapter && styles.disabled]} hitSlop={8}
          onPress={onNextChapter}
          disabled={!hasNextChapter}
        >
          <Text style={styles.chapterControlText}>Capítulo siguiente  ›</Text>
        </Pressable>
      </View>
    </SafeAreaView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#080808" },
  safeArea: { flex: 1, backgroundColor: "#080808" },
  header: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 20, height: 82, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: "#303030", backgroundColor: "rgba(15,15,18,0.78)" },
  // Oculta la interfaz sin desmontarla ni cambiar la altura del área de lectura.
  readerUiHidden: { opacity: 0 },
  backButton: { width: 48, height: 48, borderRadius: 12, backgroundColor: "#252525", alignItems: "center", justifyContent: "center", marginRight: 10 },
  back: { color: COLORS.primary, fontSize: 27, lineHeight: 30 },
  titleContainer: { flex: 1, alignItems: "flex-start" },
  readerLabel: { color: "#A7A7A7", fontSize: 8, fontWeight: "800", letterSpacing: 1.5 },
  title: { color: "#F7F5FF", fontSize: 14, fontWeight: "900", marginTop: 3, maxWidth: "95%" },
  chapter: { color: "#A0A0A0", fontSize: 10, marginTop: 2 },
  counterPill: { backgroundColor: "#292929", borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8 },
  counter: { color: COLORS.primary, fontSize: 11, fontWeight: "900" },
  reader: { flex: 1 },
  readerViewport: { flex: 1, overflow: "hidden" },
  page: { width: "100%", backgroundColor: "#080808", overflow: "visible" },
  zoomViewport: { width: "100%", height: "100%", overflow: "hidden" },
  zoomImage: { width: "100%", height: "100%" },
  image: { width: "100%", height: "100%" },
  imageError: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "#151515" },
  imageErrorTitle: { color: COLORS.primary, fontSize: 13, fontWeight: "800", textAlign: "center", marginBottom: 12 },
  retryButton: { backgroundColor: "#292929", borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11 },
  retryText: { color: COLORS.primary, fontSize: 11, fontWeight: "800" },
  controls: { position: "absolute", left: 12, right: 12, bottom: 8, zIndex: 20, height: 64, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.12)", backgroundColor: "rgba(18,18,22,0.76)", borderRadius: 18, borderWidth: 1, borderColor: "rgba(255,255,255,0.10)" },
  chapterControls: { position: "absolute", left: 12, right: 12, bottom: 78, zIndex: 20, height: 58, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, borderTopWidth: 1, borderTopColor: "transparent", backgroundColor: "rgba(18,18,22,0.68)", borderRadius: 16, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  chapterControlButton: { flex: 1, minHeight: 48, justifyContent: "center", alignItems: "center", backgroundColor: "rgba(42,42,48,0.72)", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 10 },
  chapterControlText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  controlButton: { minWidth: 94, minHeight: 46, justifyContent: "center", alignItems: "center", backgroundColor: "rgba(42,42,48,0.78)", borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
  controlText: { color: COLORS.primary, fontSize: 10, fontWeight: "800" },
  disabled: { opacity: 0.35 },
  pageIndicator: { alignItems: "center" },
  pageText: { color: "#777487", fontSize: 7, fontWeight: "800", letterSpacing: 1.3 },
  pageNumber: { color: "#F7F5FF", fontSize: 13, fontWeight: "900", marginTop: 2 },
  pageTotal: { color: "#858397", fontSize: 10, fontWeight: "500" },
});
