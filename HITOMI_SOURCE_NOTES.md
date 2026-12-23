Hitomi.la source adapter notes

- Catalog: https://hitomi.la/index-spanish.html?page=1 and index-all.html, with HTML parsing first.
- Fallback index: index-spanish.nozomi / index-all.nozomi, read by HTTP Range in 4-byte gallery IDs.
- Gallery metadata: https://ltn.hitomi.la/galleries/{id}.js (`galleryinfo` JSON object).
- Reader: galleryinfo.files and public gg.js image mapping; legacy image path fallback.
- Cache: listing 20 minutes; gallery metadata 24 hours.
- Requests are ordinary GET/Range requests with timeouts and small request spacing.
- The app does not attempt to bypass access controls or human verification.

The live site was not reachable from the development container during this patch, so endpoints and selectors were validated with mock fixtures and TypeScript checks, not a live device request.
