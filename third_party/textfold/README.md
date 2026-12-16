# textfold `fold.ts` (vendored, unmodified)

- Source: https://github.com/chenxiachan/textfold — `plugins/textfold/hooks/fold.ts`
- Commit: `71ca19c9a25b4b12d636b91997709eb2f5cd478b` (v0.10.62, 2026-12-13)
- License: Apache-2.0 (`LICENSE`), notice kept as `NOTICE`. Copyright 2026 Xia Chen.
- Use in Workbench: the conversation drawer under a document folds the last reply to its points
  (level 3) without calling a model. The file is kept as published; Workbench decides on its own
  when a Korean reply is worth folding (the upstream word count does not count Hangul).
