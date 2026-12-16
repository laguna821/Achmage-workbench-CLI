# HanMark (ported parts)

HanMark 3.0.1 — the owner's Obsidian plugin for Hangul documents (MIT © 2026 laguna821), source @ fb34619
(the 3.0.1 release commit; brought up from 2.7.0 @ 3db078d in Workbench 0.6.4).
Workbench's 불러오기 / 내보내기 (apps/host/src/hangul-convert.ts) carries these of its files, adapted to a project
folder instead of an Obsidian vault, in `apps/host/src/hanmark/` (each file names its origin; LICENSE-HANMARK there):

- `src/io/markdownAdapter.ts` — Obsidian-flavoured Markdown cleaned for kordoc's generator
- `src/io/markdownImageTokens.ts`, `src/io/imageLinks.ts` — picture references found and rewritten
- `src/io/imageAssets.ts` — pictures resolved, checked and named for an export (its HWPX hydration is not ported:
  the kordoc core embeds pictures itself; only its metafile swap is kept, and its diagram centring is left out)
- `src/io/imageFormat.ts`, `src/io/imageNormalize.ts` — picture formats read from the bytes; a WMF/EMF that wraps a
  bitmap gives that bitmap, a drawn one goes into HWPX as it is (no rasterizer: the gateway has no window)
- `src/io/importOptions.ts` — the four import presets, the table notation, the parse-option whitelist and the
  values forced on every read (no Hancom automation, no OCR)
- `src/io/messageCatalog.ts` + the Korean texts of `src/i18n/ko.ts` they use — kordoc's codes in plain Korean
- `src/io/documentStylePresets.ts` — the built-in 한국언론학회 and 청소년학 styles

Not ported (they need Obsidian, its window or a newer kordoc): the image loader for pictures outside the Vault and
on the web (`imageLoaderCore`, `imageSource`; Workbench reads pictures only inside the project folder), the diagram
mark (`pngMeta`, Mermaid drawing), the DOCX writer, the official-document frames and looks, the checker, HWP
conversion and memos, and kordoc 4.25.0 itself.

kordoc itself is not here: the app runs the one kordoc of the bundled hallym-kordoc skill (third_party/skills).
