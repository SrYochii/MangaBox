# Conector TMOHentai de MangaBox

La integración usa el HTML público de TMOHentai (no una API JSON inventada).

## Puntos observados en una extensión pública de la fuente

- Catálogo: `/biblioteca`, con parámetros `page`, `order_item`, `order_dir` y `title`.
- Tarjetas: `a.manga-card[href*=/library/]`, `h3.manga-card__title`, `img.manga-card__cover`.
- Ficha: `h1#md-title`, `img#md-cover`, `.md-info-row--synopsis`, `#md-tags-list span.label-info`, `.md-badge--author`, `.md-cover-card__status`.
- Lecturas: `a.md-preview-read-btn[href*=/view_uploads/]`.
- Imágenes: `#reader-wrap .reader-img-wrap img`, con atributos lazy-load.

Referencia de investigación: PR público #18939 en keiyoushi/extensions-source, que indica que probaron listados populares/recientes, búsqueda, fichas, capítulos y páginas de lector. MangaBox implementa su propio parser React Native; no incorpora la extensión Kotlin.

## Acceso

Se realizan peticiones HTTP GET ordinarias. No hay login, bypass de CAPTCHA, resolución automática de desafíos ni evasión de controles. Un 403/429 o una página de desafío se trata como bloqueo y se devuelve error; puede utilizarse caché local o catálogo demo.
