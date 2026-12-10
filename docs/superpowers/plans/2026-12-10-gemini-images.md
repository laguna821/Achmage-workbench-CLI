# Workbench 0.6.3 Implementation Plan — Gemini pictures, the drawing engine, Flow layers, documents and AI work files

> **For agentic workers:** executed inline (superpowers:executing-plans): one context, task by task, TDD per task, one fresh whole-branch review at the end. Steps use checkbox (`- [ ]`) syntax.

**Goal:** In a Gemini conversation "그려 줘" is drawn by agy itself and shows as a picture card; a setting decides which engine draws for Claude, Codex and Gemini conversations; layers made in Flow can be brought into a card; a project's 문서 shows only what a person needs, and AI work files go to their own section that can be cleared at once — also for documents that piled up before.

**Architecture:** agy (official `agy acp`, unmodified) keeps drawing with its own image subagent; the gateway watches the folder agy saves pictures in (`<home>/.gemini/antigravity-cli/brain/<ACP session id>/`) and hands new files to the existing picture pipeline (`imagegen.ts`), which copies them into the work folder's `images/` and shows the card. The drawing engine is one resolution function shared by the gateway and the screen. Documents get a `shelf` field on the stored JSON (no table change), set by rules at the end of the turn that made them, by the person, or by the model-free 「문서 정리…」 command.

**Tech Stack:** TypeScript (Node ≥ 24) gateway in `apps/host`, React web app in `apps/web`, shared types in `packages/contracts`, vitest.

**Spec:** the 0.6.3 plan, 6th edition (owner's workspace `ux/backlog-063.md`; G1–G4 and D, 2026-12-10). The plan argues from it; where the two differ, the spec wins.

## Global Constraints

- Antigravity terms: agy gets only a complete job in words (one picture). No other engine's conversation or model calls are relayed through agy. Only the unmodified agy over the official ACP. Workbench never reads or uses agy's sign-in or tokens; reading picture files agy saved on this computer is allowed.
- Gemini's client instructions stay the two lines of `geminiInstructions` (no drawing line, no result-file line).
- Subscription only: no API keys, no Gemini API, no AI driving Flow, no unofficial Flow wrapper.
- Never name the image model: cards say 「Gemini가 그림」.
- agy's files are copied, never moved or deleted.
- D never moves or deletes a file while sorting; the sort uses stored records only (no model) and gives the same result for the same records; a document without evidence stays in 문서; a person's own choice is never changed by a rule or by the sort.
- Documents without a `shelf` (everything made before 0.6.3) show in 문서; nothing is split silently after the update.
- Tests and builds run through the workspace's memory-capped wrapper (`ux/run-isolated.sh`), never against the owner's real engine configuration.

## Review Focus

1. agy saves a JPEG (or WebP) instead of a PNG → the card shows it and the copy in `images/` has the sniffed extension. (Task 1: `jpg picture keeps its kind`.)
2. One turn makes six pictures (a skill) → four cards and one bundle card holding the other two; all six files are in `images/`. (Task 1: `fifth picture onward goes into one bundle card`.)
3. The brain folder does not exist, the ACP session id is missing, or the path is another OS's → no card, no crash, the turn ends as before. (Task 1: `missing brain folder is quiet`.)
4. The quota runs out (the turn fails, or no picture comes) → the drawing card says why, with the remaining quota and reset time from `agy usage --json`; pictures made before stay. (Task 1: `drawings that got no picture say why with the quota`.)
5. A file named only by a file name that is not unique in the project is NOT counted as handed over; `_work/ledger.md` named in the answer stays an AI work file. (Task 5: `name match only when unique`, `work folder wins over a mention`.)

---

### Task 1: G2 core — agy's pictures become picture cards

**Files:**
- Create: `apps/host/src/providers/gemini-images.ts`, test `apps/host/src/providers/gemini-images.test.ts`
- Modify: `apps/host/src/providers/types.ts` (AdapterSink), `apps/host/src/providers/gemini.ts` (turn watch, subagent step, image blocks, end), `apps/host/src/imagegen.ts`, `packages/contracts/src/imagegen.ts` (ImageInfo), `apps/host/src/sessions.ts` (sink wiring), `scripts/fixtures/fake-agy.mjs` (a drawing turn), `apps/web/src/components/ImageGen.tsx` (engine label, bundle)
- Test: `apps/host/src/imagegen.test.ts`, `apps/host/src/providers/gemini.test.ts`

**Interfaces (produced):**
- `agyBrainRoot(env: NodeJS.ProcessEnv, home?: string): string` → `<HOME|USERPROFILE|homedir()>/.gemini/antigravity-cli/brain`
- `isImageSubagent(call: AcpToolCall | undefined): boolean` — `name === "invoke_subagent"` (or title `Run invoke_subagent`) and `rawInput.TypeName` or `rawInput.Role` matching `/image/i`
- `subagentBrief(call: AcpToolCall | undefined): string | null` — first non-empty line of `rawInput.Prompt`, ≤ 200 chars
- `type BrainPicture = { path: string; name: string; size: number; mtimeMs: number }`
- `brainPictures(dir: string): BrainPicture[]` — direct children only, regular files (lstat; links skipped), `.png .jpg .jpeg .webp`, ≤ 60 MB, oldest first
- `class PictureWatch { constructor(dir: string | null, since: number); fresh(): BrainPicture[] }` — names present at construction are never returned; a file whose bytes do not sniff as an image yet is retried on the next call
- `type AgyQuota = { name: string; remaining: number; resetAt: number | null }`; `parseAgyUsage(json: string): AgyQuota[] | null`; `quotaLine(quotas: AgyQuota[] | null): string | null`; `looksLikeQuota(text: string | null): boolean`
- AdapterSink: `drawing?(sessionId: string, drawing: { key: string; brief: string | null }): void`, `drawingsEnded?(sessionId: string, reason: string): void`
- ImageInfo: `engine?: "codex" | "gemini"` (absent = codex), `more?: ImageMore[]` with `type ImageMore = { path: string; relPath: string; width: number | null; height: number | null; bytes: number }`
- ImageGen: `onEngineDrawing(sessionId, drawing)`, `onEngineDrawingsEnd(sessionId, reason)`; `onEngineImage` engine-neutral

- [ ] **Step 1: failing tests** — `gemini-images.test.ts`: brain root from HOME; `isImageSubagent` true for the G0 call (`name: "invoke_subagent"`, `rawInput.TypeName: "image-generator"`), false for `run_command`; `PictureWatch` ignores a file present before, returns a new `.png` and a new `.jpg`, skips files in a subfolder and links, returns a half-written file only once it sniffs; `missing brain folder is quiet` (dir null or absent → `[]`); `parseAgyUsage` on the recorded `agy usage --json` sample → `[{ name: "Weekly Limit Remaining", remaining: 0.696…, resetAt: Date.parse("2026-12-14T06:35:40Z") }]`; `quotaLine` → `남은 Gemini 한도 70% · 12월 14일 15:35에 다시 채워집니다` (local time); `looksLikeQuota("RESOURCE_EXHAUSTED")` true.
  `imagegen.test.ts`: `gemini drawing card fills with the picture` (drawing → image with savedPath → done, `engine: "gemini"`, file in `images/`); `jpg picture keeps its kind`; `fifth picture onward goes into one bundle card` (6 pictures → 4 + 1 card with `more.length === 2`, 6 files); `same picture twice is one card`; `an identical file already in images is reused`; `drawings that got no picture say why with the quota` (`onEngineDrawingsEnd` → failed with the reason; a done card stays done).
  `gemini.test.ts`: `a picture agy draws shows as a card` (fake agy with `FAKE_AGY_DRAW=1` emits the subagent call and writes `<HOME>/.gemini/antigravity-cli/brain/<sid>/pic_1.png` → sink.drawing then sink.image with that savedPath before the turn end).
- [ ] **Step 2:** run them, see them fail.
- [ ] **Step 3:** implement. Gemini turn: a `PictureWatch` per turn (dir = brain root + ACP session id); the first `tool_call` of an image subagent sends `sink.drawing` and the activity 「그림 그리는 중」 and starts a 1.5 s poll; each fresh picture → `sink.image({ id: "brain:<acp id>:<name>", status: "completed", result: null, savedPath, revisedPrompt: null, failure: null })`; an `agent_message_chunk` image block → `sink.image` with its data; a `resource_link` to an image file inside the work folder or this turn's brain folder → `sink.image` with its path. At the end: stop the poll, take pictures once more before the turnEnd item, then (asynchronously, only if the turn had drawings) read `agy usage --json` (15 s limit) and send `sink.drawingsEnded` with: quota (failure looks like quota, or a bucket ≤ 1%) → `Gemini 사용 한도에 걸려 그리지 못했습니다. <quotaLine>`; stopped → `멈춰서 그림을 그리지 않았습니다.`; failed → `응답이 끝나지 못해 그림을 받지 못했습니다.`; otherwise `Gemini가 그림 없이 답을 마쳤습니다. Gemini의 답을 확인해 주세요.` ImageGen: open engine drawings per session (filled oldest first), per-turn picture count and content hashes (reset in `afterTurn`), texts by the session's engine.
- [ ] **Step 4:** tests pass; host typecheck.
- [ ] **Step 5:** commit `Show the pictures agy draws in a Gemini conversation as picture cards`.

### Task 2: G1 — no `workbench-draw` where the conversation's own engine draws

**Files:** Modify `apps/host/src/draw-tool.ts`; Test `apps/host/src/draw-tool.test.ts`

**Interfaces:** `drawEligible(session: Session, drawer: (session: Session) => DrawEngine | null): boolean` — Claude always (unless archived, an ask, a 원탁 seat); Codex and Gemini only when the drawer resolved for them is the other engine. Until Task 3 the drawer of a Codex conversation is Codex and of a Gemini conversation is Gemini.

- [ ] Failing test `gemini conversation gets no drawing tool` (`mcpServers(gemini)` → `[]`, PATH tool says `NOT_HERE`); Claude keeps the tool and its line.
- [ ] Implement; `NOT_HERE` = 「이 대화에서는 쓸 수 없습니다(이 대화의 엔진이 직접 그립니다).」
- [ ] Commit `Leave the drawing tool out of Gemini conversations: agy draws itself`.

### Task 3: G3 — 「그림을 그릴 엔진」

**Files:**
- Modify: `packages/contracts/src/imagegen.ts`, `apps/host/src/engine-prefs.ts`, `apps/host/src/imagegen.ts`, `apps/host/src/draw-tool.ts`, `apps/host/src/sessions.ts`, `apps/host/src/main.ts`, `apps/host/src/http.ts`, `apps/web/src/components/ImageGen.tsx`, `apps/web/src/imagegen.ts`
- Create: `apps/web/src/components/DrawEngineSetting.tsx` (+ test)
- Test: `packages/contracts/src/imagegen.test.ts`, `apps/host/src/engine-prefs.test.ts`, `apps/host/src/imagegen.test.ts`, `apps/host/src/draw-tool.test.ts`

**Interfaces:**
- `type DrawEngine = "gemini" | "codex"`; `type DrawEngineSetting = { common: "auto" | DrawEngine; claude: "common" | DrawEngine; codex: "common" | DrawEngine; gemini: "common" | DrawEngine }`; `DRAW_ENGINE_DEFAULT` = auto / common ×3; `DRAW_ENGINE_LABEL = { gemini: "Gemini", codex: "Codex(GPT Image)" }`
- `type DrawEngineResolution = { engine: DrawEngine } | { ask: DrawEngine[] } | { unavailable: DrawEngine; other: DrawEngine | null } | { none: true }`
- `resolveDrawEngine(setting: DrawEngineSetting, provider: Provider, able: Record<DrawEngine, boolean>): DrawEngineResolution` — the engine's own value, else the common value; a named engine that cannot draw → `unavailable` (never switched silently); `auto`: Gemini/Codex conversations their own engine when it can draw, else the only one that can; Claude: the only one that can, both → `ask`; none → `none`
- `geminiDrawingInstruction({ prompt, transparent }): string` — `DRAW_MARK` line, one picture, 「그림을 만든 뒤 파일을 검사하거나 옮기거나 복사하지 마세요. 저장은 Workbench가 합니다.」, transparent yes/no, one Korean sentence after, then the prompt
- DrawRequest: `engine?: DrawEngine | null` (the switch, this request only); ImageInfo: `pick?: { engines: DrawEngine[]; why: "ask" | "unavailable"; wanted?: DrawEngine; detail?: string }`
- EnginePrefs: `drawEngine(): DrawEngineSetting`, `setDrawEngine(patch: Record<string, unknown>): DrawEngineSetting`
- ImageHost: `drawEngines(): { setting: DrawEngineSetting; able: Record<DrawEngine, boolean>; why: Partial<Record<DrawEngine, string>> }`, `rememberEngine(provider: Provider, engine: DrawEngine): void`
- ImageGen: `pickEngine(imageId: string, engine: DrawEngine): Promise<ImageInfo>` (an `ask` pick is remembered as that conversation engine's value)
- HTTP: `GET /api/draw-engine` → `{ setting, able, why, quota }`; `PUT /api/draw-engine` `{ setting }`; `POST /api/images/:id/engine` `{ engine }`

- [ ] Failing tests: resolution table (auto × claude/codex/gemini × able combinations; named engine unavailable; per-engine value over common); prefs round trip and bad values ignored; `common gemini draws codex conversation pictures through a gemini helper` (helper provider gemini, purpose 「그림」, engine text = `geminiDrawingInstruction`); `codex override draws with gpt image`; `claude with both engines asks once and remembers`; `unavailable engine asks before using the other`; draw-tool: Codex conversation gets the tool and the line 「그림은 workbench-draw로 그리세요…」 when its drawer is Gemini; Gemini conversation gets it when its drawer is Codex.
- [ ] Implement; the switch's menu shows the engine (설정대로 / Gemini / Codex) and drops 「GPT Image (Codex 전용)」; the card's pick state has the buttons; 설정 › AI 엔진 gets the four selects with unavailable engines disabled and the remaining Gemini quota.
- [ ] Commit `Choose the engine that draws, for all conversations and per engine`.

### Task 4: G4 — 「Flow에서 열기」 and 「레이어 가져오기」

**Files:** Modify `packages/contracts/src/imagegen.ts` (ImageInfo `layers?: ImageLayer[]`, `type ImageLayer = { path: string; relPath: string; name: string; kind: "raster" | "svg"; width: number | null; height: number | null }`), `apps/host/src/imagegen.ts` (`importLayer(imageId: string, name: string, data: Buffer): ImageInfo`), `apps/host/src/http.ts` (`POST /api/images/:id/layers?name=` raw body ≤ 60 MB), `apps/web/src/components/ImageGen.tsx`, `apps/web/src/imagegen.ts`; Test `apps/host/src/imagegen.test.ts`, web card test.

- [ ] Failing tests: `layers go into images/<stem>-layers/ and onto the card` (two PNGs and one SVG; never overwrites; a text file is refused 415; more than 40 refused).
- [ ] Implement: SVG layers are stored and listed by name only (never served inline: the picture route stays raster-only); the card shows the layers side by side and the two lines 「Flow의 Image Extract는 유료 요금제에서 하루 한도 안에서 씁니다(Pro 30회, Ultra 120회).」 「한국에서는 Ultra 20x가 아니면 보이는 워터마크가 붙습니다.」; 「Flow에서 열기」 opens `https://labs.google/fx/tools/flow` in an app web tab (the person works it).
- [ ] Commit `Open a picture in Flow and bring its layers back`.

### Task 5: D1 — the shelf: rules at the end of a turn

**Files:** Modify `packages/contracts/src/index.ts` (Artifact `shelf?: DocShelf`), Create `apps/host/src/doc-shelf.ts` (+ test), Modify `apps/host/src/artifacts.ts` (`setShelf`, a person's revision promotes), `apps/host/src/sessions.ts` (end of turn, 「새 문서」), `apps/host/src/main.ts` (team outputs source, result-file line for Claude and Codex)

**Interfaces:**
- `type ShelfPlace = "docs" | "work"`; `type ShelfReason = "person" | "person-made" | "asked-new" | "person-edited" | "handover-doc" | "work-folder" | "team-result" | "handed-over" | "no-evidence" | "not-handed-over"`; `type DocShelf = { place: ShelfPlace; by: "person" | "rule" | "sort"; reason: ShelfReason; at: number; sessionId?: string | null }`; `shelfPlace(artifact): ShelfPlace` (absent → "docs"); `SHELF_REASON_LABEL: Record<ShelfReason, string>`
- `type ShelfEvidence = { firstAuthor: "user" | "engine" | "external" | null; personEdited: boolean; askedNew: boolean; lastAnswer: string | null; path: string; relPath: string; name: string; nameUnique: boolean; teamResult: boolean; handover: boolean }`
- `inWorkFolder(relPath: string): boolean` — a folder segment that starts with `_` or `.`, or is `scratch`, `tmp`, `temp`, `인계`
- `answerNames(answer: string, e: Pick<ShelfEvidence, "path" | "relPath" | "name" | "nameUnique">): boolean` — the absolute or relative path (either slash, `%20` decoded) as written; the bare name only when `nameUnique`
- `shelfOf(e: ShelfEvidence): { place: ShelfPlace; reason: ShelfReason }` in this order: person-made (first author user or external) → asked-new → person-edited → handover-doc → work-folder → team-result → handed-over (answer names it) → no-evidence (`lastAnswer === null`, stays docs) → not-handed-over (work)
- `DocumentStore.setShelf(artifactId: string, shelf: DocShelf | null): Artifact`
- SessionManager: `shelfEvidence(artifact: Artifact): ShelfEvidence`; option `teamOutputs?: (workId: string) => StepOutput[]`

- [ ] Failing tests (`doc-shelf.test.ts`): every rule; `name match only when unique`; `work folder wins over a mention`; `no record stays in docs`; (sessions) `five files, one handed over → one in docs, four in work` and `a person's edit brings a work file back to docs`; 「새 문서」 → docs; a document with a person's shelf is never re-shelved.
- [ ] Implement; Claude and Codex get one more line 「사람이 볼 결과 파일은 답 끝에 경로로 적으세요.」 (Gemini none).
- [ ] Commit `Keep AI work files apart from the documents a person needs`.

### Task 6: D2 — moving, clearing and 「문서 정리…」 in the gateway

**Files:** Create `apps/host/src/doc-sort.ts` (+ test); Modify `apps/host/src/sessions.ts`, `apps/host/src/http.ts`, `packages/contracts/src/index.ts`

**Interfaces:**
- `type DocSortScope = { kind: "all" } | { kind: "folder"; id: string } | { kind: "work"; id: string }`
- `type DocSortGroup = { reason: ShelfReason; place: ShelfPlace; ids: string[] }`; `type DocSortPreview = { works: { workId: string; title: string; docs: number; work: number; insufficient: number }[]; groups: DocSortGroup[]; total: { docs: number; work: number; insufficient: number }; kept: number }` (`kept` = shelved by the person, untouched)
- `sortPreview(artifacts: Artifact[], evidence: (artifact: Artifact) => ShelfEvidence, titles: (workId: string) => string): DocSortPreview` — pure, ordered by work title then reason then id
- SessionManager: `docSortPreview(scope)`, `docSortApply(scope, flip: ShelfReason[]): { changed: number }` (one undo record: previous shelves), `docSortUndo(): { restored: number }`, `docSortHint(): { docs: number; work: number; show: boolean }`, `dismissDocSortHint()`, `setShelf(ids: string[], place: ShelfPlace)` (by person), `clearWorkFiles(workId: string, action: "unlisted" | "trash", options: { olderThanDays?: number | null; ids?: string[] }): { done: number; skipped: { open: number; busy: number; refused: number } }` (open in a tab or used by a running request → skipped; trash = system trash when offered, else the app's trash, else refused)
- HTTP: `POST /api/shelf` `{ ids, place }`; `POST /api/shelf/clear` `{ workId, action, olderThanDays?, ids? }`; `POST /api/doc-sort/preview` `{ scope }`; `POST /api/doc-sort/apply` `{ scope, flip }`; `POST /api/doc-sort/undo`; `GET /api/doc-sort/hint`; `POST /api/doc-sort/hint/dismiss`

- [ ] Failing tests: `preview twice is the same`; `apply then undo restores every shelf`; `the person's shelf is kept`; `insufficient evidence stays in docs`; `a flipped group goes to the other place`; `clear skips open and busy files and reports them`; `trash sends files to the system trash` (stub `systemTrash`).
- [ ] Implement.
- [ ] Commit `Sort piled-up documents from the records, and clear AI work files at once`.

### Task 7: D3 — the screens

**Files:** Modify `apps/web/src/tree.ts` (`workDocs(state, workId, place: ShelfPlace | "all" = "docs")`), `apps/web/src/overview.ts` (`docEntries(state, place)`), `apps/web/src/components/nav/ProjectLevel.tsx` (「AI 작업 산출물 N」 section, folded first, newest first, by conversation, its right-click menu, choosing several), `apps/web/src/App.tsx` / `components/Sidebar.tsx` (row menu 「문서로 올리기」·「작업 산출물로 내리기」, 「문서 정리…」 on the project list's blank area, project rows and folder rows), the home 문서 view and the rail's 문서 list ([문서] [AI 작업 산출물] [전체], 문서 first), 「지금」 and project cards (count 문서 only), the conversation's document card (「문서로 올리기」), search results (a mark on work files), 보기 option 「나누지 않고 모두 문서로 보기」; Create `apps/web/src/components/DocSortDialog.tsx`, `apps/web/src/shelf.ts`

- [ ] Failing tests: `workDocs leaves work files out unless asked`; `docEntries counts documents only`; ProjectLevel shows both sections and the section menu; DocSortDialog shows the preview counts, applies, undoes.
- [ ] Implement; one confirmation with the count for bulk actions; skipped counts said after.
- [ ] Commit `Show documents and AI work files apart, with bulk clearing and 문서 정리`.

### Task 7b: 「새 프로젝트 만들기」 first in the project list's menus (owner, added 2026-12-11)

**Files:** the project list's right-click menus (folder rows and the blank area: `apps/web/src/components/Sidebar.tsx` / `App.tsx` menu builders, `components/nav/RowMenu.tsx` + `components/ui/Menu.tsx` for a key-colour item), styles.

- [ ] Failing test: right-click on a folder row and on the blank area → the first item is 「새 프로젝트 만들기」 and it carries the accent (key colour, dark shade) look; choosing it on a folder makes the project in that folder.
- [ ] Implement: a menu entry flag (`accent`) drawn with the skin's key colour (dark shade) and readable contrast in light and dark; first in both menus.
- [ ] Commit `Put 새 프로젝트 만들기 first in the project list's menus`.

### Task 8: version, notes, checks

- [ ] Version 0.6.3 everywhere the release checks read it; `docs/releases/v0.6.3.md`; full typecheck; host + web suites; the release checks (`scripts/release/*`, setup smoke, installed checks) compared with the changed modules.
- [ ] Commit `Achmage Workbench 0.6.3`.
