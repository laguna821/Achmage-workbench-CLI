# Fast Find in Achmage Workbench

Source: https://github.com/ssp-data/obsidian-fast-find-10k

Pinned revision: `714548efd3e361a7011a5123f4ae928630a01614` (plugin0.2.6).
Copyright2026 Simon Späti. The original MIT license is included in `LICENSE`.

`upstream.json` retains the original94 file hashes. `adaptations.json` records the changed
file hashes and reasons. `node scripts/check-fast-find-sources.mjs` verifies both sets.
The source fixture, original unit tests, golden cases and typo recall tests are retained.

Workbench adds typed title/alias/tag/property/path input without changing the raw source;
scope checks before partial matches, ranking and paging; compact candidate selection before
expensive details; and CJK compatibility at the per-field candidate boundary. The CJK lookup
references distinct original tokens by character/pair, then checks actual substrings and
adjacent original positions. It does not create a second document index or modify note bodies.
Original tier ordering, fuzzy matching and format extraction remain upstream code.

Korean particle/spacing contracts come from Workbench's `search-text.ts` and `titles.ts`.
Normalized highlights map back to original grapheme boundaries before the worker converts
UTF-8 byte ranges to UTF-16 ranges. `tests/workbench.rs` covers the adapter independently.

The shared engine runs inside the installed executable's `--search-worker` entry point,
before Tauri initializes. `apps/desktop/search-worker` is the same library with a small
development executable. Host collection, source ownership, SQLite cache and UI navigation
stay in Workbench. Finder, saved views and AI use this engine by default; the old FTS tables
and ranking path have been removed. Exact scoped document counts are reused only within the
same source generation and scope; candidate permissions are checked on every search.

## Workbench UI adapters

The pinned `plugin/src/ui/{preview,results,similar}.ts` and `plugin/src/keys.ts` are preserved verbatim. `adapter/ui.ts` extracts the bounded preview line classifier/segmenter, result display helpers and key specification helpers; the React palette replaces only Obsidian DOM calls. UTF-16 display mappings additionally preserve Korean NFC/NFD graphemes and emoji. The host `extractCanvas` operation calls the unchanged original Canvas extractor before chunking; it does not implement a competing parser.

## 0.5.7: search as you type, and the relevance style

Two `SearchOptions` fields, both off by default (the Fast Find style is unchanged when they are off):

- `typing` — the last query term is still being typed. A Latin term of two or more letters matches as a
  beginning (the short-word rule otherwise needs four), and a Hangul term whose last syllable may still
  change matches the syllables it can become (`cjk::completions`: an open syllable takes any final and the
  compound vowels; a doubling final its doubles), as alternatives of the term, particles taken off as for
  any term (검새 → 검색, 탐구학습으 → 탐구학습). A completion is only tried when its last two characters occur
  in the index (`Index::has_cjk_gram`).
- `relevance` ("꼼꼼히 찾기") — every term of two or more letters matches as a beginning; Latin terms of five
  or more letters also match small typos in the body (`matcher::match_body_fuzzy`: frizbee with the title
  typo rules, over the body words that share the first letter); one BM25-like score over all fields
  (title 10 > alias 9 > H1 6 > H2 5 > H3 4 > tags/properties 3 > link/path 2 > body 1; body term frequency
  saturated with length normalisation, k1 1.2, b 0.75; idf per query word) plus the original proximity,
  frecency and combo parts, times a recency lift (up to +25 %, half after ~2 months); partial (tier 4) hits
  stay last; up to two further body excerpts per hit (`Hit::excerpts`). Same index, no second index.

The worker announces both in `status.features` (`["typing", "relevance"]`); the request fields are
`typing: true` and `style: "relevance"`. A gateway sends them only when the feature is announced.
Tests: `crates/ff10k-core/tests/workbench_057.rs`, `apps/desktop/search-worker/tests/protocol.rs`.
