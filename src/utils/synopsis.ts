/** Limpia frases promocionales que algunos catálogos mezclan con las sinopsis. */
function decodeSynopsisEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_match, code) => String.fromCodePoint(parseInt(code, 16)));
}

export function cleanSynopsisText(value: string): string {
  let text = decodeSynopsisEntities(String(value || "").replace(/<[^>]*>/g, " "));

  // Elimina llamadas promocionales completas antes de limpiar palabras sueltas.
  text = text
    .replace(/(^|[.!?]\s+)(?:lee|leer)\s+(?:manga\s+)?(?:online\s+)?(?:y\s+)?(?:disfruta\s+)?(?:gratis|gratuitamente)\b[^.!?]*(?:[.!?]|$)/gi, "$1")
    .replace(/\b(?:lee|leer)\s+(?:manga\s+)?(?:online\s+)?(?:y\s+)?(?:disfruta\s+)?(?:gratis|gratuitamente)\b/gi, " ")
    .replace(/\b(?:ver\s+y\s+)?leer\s+manga\s+online\b/gi, " ")
    .replace(/\bingresa\s+para\s+leer\s+tus?\s+mangas?\b/gi, " ")
    .replace(/\blee\s+cap[ií]tulo\b/gi, " ");

  // Quita también apariciones sueltas de los términos promocionales solicitados.
  text = text
    .replace(/\blee\b/gi, " ")
    .replace(/\bgratis\b/gi, " ");

  return text
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([.!?])\s*[.!?]+/g, "$1")
    .replace(/([,;:])\s*[,;:]+/g, "$1")
    .replace(/^[\s.,;:!?|–—-]+|[\s.,;:!?|–—-]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/\b y\s*([.!?,;:]|$)/gi, "$1")
    .replace(/^y\b\s*/i, "")
    .trim();
}

export function isPromotionalSynopsis(value: string): boolean {
  return /\b(?:lee\s+cap[ií]tulo|ver\s+y\s+leer\s+manga\s+online|ingresa\s+para\s+leer|manga\s+online\s+gratis)\b/i.test(value);
}
