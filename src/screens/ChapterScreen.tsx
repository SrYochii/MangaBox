import React from "react";
import { View, Text, Pressable, ScrollView, StyleSheet } from "react-native";
import type { MangaDexChapter } from "../services/mangadex";
import { COLORS } from "../theme";

type Props = {
  mangaTitle: string;
  chapters: MangaDexChapter[];
  loading?: boolean;
  error?: string | null;
  onSelectChapter: (chapter: MangaDexChapter) => void;
  onBack: () => void;
};

export default function ChapterScreen({ mangaTitle, chapters, loading = false, error, onSelectChapter, onBack }: Props) {
  return (
    <View style={styles.container}>
      <View style={styles.top}>
        <Pressable onPress={onBack} style={styles.backButton}><Text style={styles.back}>‹  Biblioteca</Text></Pressable>
        <Text style={styles.kicker}>CAPÍTULOS EN ESPAÑOL</Text>
        <Text style={styles.title}>{mangaTitle}</Text>
        <Text style={styles.subtitle}>{chapters.length} capítulos encontrados</Text>
      </View>
      <ScrollView contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
        {loading && <Text style={styles.message}>Cargando capítulos…</Text>}
        {!!error && <Text style={styles.message}>{error}</Text>}
        {!loading && !error && chapters.map((chapter) => (
          <Pressable key={chapter.id} style={styles.chapter} onPress={() => onSelectChapter(chapter)}>
            <View style={styles.chapterNumber}>
              <Text style={styles.numberText}>{chapter.chapter}</Text>
            </View>
            <View style={styles.chapterInfo}>
              <Text style={styles.chapterTitle}>
                Capítulo {chapter.chapter}{chapter.title ? ` · ${chapter.title}` : ""}
              </Text>
              <Text style={styles.pages}>
                {chapter.volume ? `Vol. ${chapter.volume} · ` : ""}{chapter.pages} páginas · Español
              </Text>
            </View>
            <Text style={styles.arrow}>›</Text>
          </Pressable>
        ))}
        {!loading && !error && chapters.length === 0 && (
          <Text style={styles.message}>No encontramos capítulos en español para este manga. Puede que existan traducciones en otros idiomas.</Text>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  top: { paddingHorizontal: 22, paddingTop: 28, paddingBottom: 24, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  backButton: { alignSelf: "flex-start", paddingVertical: 8, marginBottom: 22 },
  back: { color: COLORS.primary, fontSize: 14, fontWeight: "700" },
  kicker: { color: COLORS.textSecondary, fontSize: 9, letterSpacing: 2, fontWeight: "800" },
  title: { color: COLORS.textPrimary, fontSize: 29, fontWeight: "900", marginTop: 7 },
  subtitle: { color: COLORS.textSecondary, fontSize: 12, marginTop: 7 },
  list: { padding: 18, paddingBottom: 35 },
  chapter: { backgroundColor: COLORS.surface, borderRadius: 16, padding: 15, marginBottom: 11, flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: COLORS.border },
  chapterNumber: { minWidth: 47, height: 53, borderRadius: 12, backgroundColor: COLORS.surface, alignItems: "center", justifyContent: "center", marginRight: 13, paddingHorizontal: 5 },
  numberText: { color: COLORS.primary, fontSize: 14, fontWeight: "900" },
  chapterInfo: { flex: 1, paddingRight: 8 },
  chapterTitle: { color: COLORS.textPrimary, fontWeight: "800", fontSize: 13 },
  pages: { color: COLORS.textSecondary, fontSize: 10, marginTop: 6 },
  arrow: { color: COLORS.primary, fontSize: 25, marginLeft: 8 },
  message: { color: COLORS.primary, textAlign: "center", lineHeight: 21, marginTop: 28, paddingHorizontal: 15 },
});
