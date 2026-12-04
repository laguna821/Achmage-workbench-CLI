import type { ExpertDraft, ExpertStarter, ProposalRevision, ProposalRole, ProposalStep, ReadinessItem } from "./bots.ts";
import type { Provider } from "./index.ts";
import type { PlanUse, PlanWay, RemovedEntry, StepNature, StepTool } from "./plan-shape.ts";
import type { CriterionOpen, ResultForm } from "./result.ts";
import type { TalkFrequency } from "./talk.ts";
import type { TableStance } from "./table.ts";

// 0.5.8 unit 55b (plan § 5 E1 · E2 · E3, § 1.3 the family-bundle case; rules 9, 13; HC-20).
//
//   E1  two views of a team and of an expert: 만드는 사람의 보기 (everything as before) and 쓰는 사람의 보기 (one request line,
//       the results, a card only when a judgement is needed, progress as one quiet line). A VIEW: no permission differs and
//       no route answers differently in either view — it is not access control.
//   E2  건네기: a team (its approved plan) or an expert (role note, starter, talk frequency) as ONE file — a zip whose main
//       part is Markdown a person reads without Workbench, the role notes as their own Markdown files, the data the
//       receiver's Workbench reads, and a small manifest (format, version, every part's size and sha256). What goes in is
//       an ALLOW-LIST (below): a field added to a contract later is not exported until it is listed here.
//       Import: the bundle is data — parsed with strict bounds, nothing in it run, enabled, installed or approved; the plan
//       arrives as a proposal the receiver approves themselves (their own grant, made by their own approval: HC-20).
//   E3  막힌 자리가 설명의 빈자리: where the person had to stop on a plan run again (or received) — by rule, from the record.

// ── the bundle format ────────────────────────────────────────────────────────────────────────────

export const BUNDLE_FORMAT = "achmage-workbench-bundle" as const;
/** The one version this build writes and reads. Any other version is refused on import (never guessed). */
export const BUNDLE_VERSION = 1 as const;
export type BundleKind = "team" | "expert";
export const BUNDLE_KIND_LABEL: Record<BundleKind, string> = { team: "프로젝트 팀", expert: "전문가" };

/** Fixed part names (v1). Role notes of a team: `역할/NN.md` (NN = 01 …, the role's order in the plan). */
export const BUNDLE_MANIFEST = "manifest.json";
export const BUNDLE_MAIN = "읽어 보기.md";
export const BUNDLE_DATA = "data.json";
export const BUNDLE_ROLE_DIR = "역할";
export const BUNDLE_EXPERT_ROLE = "역할 노트.md";

/** Bounds of a bundle (import refuses anything past them before reading further). */
export const BUNDLE_LIMITS = {
  /** The whole file. */
  fileBytes: 2 * 1024 * 1024,
  /** Entries in the archive (manifest + main + data + at most 8 role notes, with room for nothing else). */
  entries: 12,
  /** One part, unpacked. */
  partBytes: 512 * 1024,
  /** All parts, unpacked. */
  totalBytes: 2 * 1024 * 1024,
  /** Folder depth of an entry name (`역할/01.md` is 1). */
  depth: 1,
  /** Characters of an entry name. */
  name: 80,
  /** JSON nesting of manifest.json / data.json. */
  jsonDepth: 8,
} as const;

/** One part as the manifest lists it. */
export type BundlePart = { path: string; kind: "main" | "role_note" | "data"; bytes: number; sha256: string };
export type BundleManifest = { format: typeof BUNDLE_FORMAT; version: typeof BUNDLE_VERSION; kind: BundleKind; title: string; parts: BundlePart[] };

// ── the export allow-list (the security reviewer reads this first) ───────────────────────────────

/** A role as it travels: what it does, in words; the skills by NAME only; no profile id, no lent expert id. */
export type BundleRole = Pick<ProposalRole, "name" | "provider" | "duty" | "reads" | "leaves" | "when" | "humanDecides" | "linksTo"> & { skills: string[]; skillWhy?: string };
/** A step as it travels (rule steps with their tool: a converter by name, or a command line). */
export type BundleStep = Pick<ProposalStep, "seq" | "role" | "kind" | "instruction" | "handsOver"> & { nature?: StepNature; why?: string; tool?: StepTool; resultForm?: ResultForm; stance?: TableStance };
/** A team's method: the approved plan revision's allow-listed fields. */
export type BundleTeam = {
  title: string; why: string; goal: string; goalAsResult?: string; use?: PlanUse;
  doneCriteria: string[]; criteriaOpen?: CriterionOpen[];
  roles: BundleRole[]; steps: BundleStep[];
  removed?: RemovedEntry[]; way?: PlanWay;
};
/** An expert's method: its name, what it keeps, its role note (역할.md), engine, skill names, starter, talk frequency. */
export type BundleExpert = { name: string; keeps: string; role: string; provider: Provider | null; skills: string[]; starter: ExpertStarter | null; talkFrequency: TalkFrequency | null };
export type BundleData = { kind: "team"; team: BundleTeam } | { kind: "expert"; expert: BundleExpert };

/** The plan revision's fields that are exported (copied one by one; nothing else is read into a bundle). */
export const TEAM_EXPORT_FIELDS = ["title", "why", "goal", "goalAsResult", "use", "doneCriteria", "criteriaOpen", "roles", "steps", "removed", "way"] as const satisfies readonly (keyof ProposalRevision)[];
export const ROLE_EXPORT_FIELDS = ["name", "provider", "duty", "reads", "leaves", "when", "humanDecides", "linksTo", "skills", "skillWhy"] as const satisfies readonly (keyof ProposalRole)[];
export const STEP_EXPORT_FIELDS = ["seq", "role", "kind", "instruction", "handsOver", "nature", "why", "tool", "resultForm", "stance"] as const satisfies readonly (keyof ProposalStep)[];
export const EXPERT_EXPORT_FIELDS = ["name", "keeps", "role", "provider", "skills", "starter", "talkFrequency"] as const satisfies readonly (keyof ExpertDraft)[];

/**
 * EVERY field of a plan revision, role, step and expert draft, placed: `true` = exported (the list above), a sentence =
 * left out and why (shown in the export summary). The record type makes the typecheck fail when a contract gains a field
 * that is not placed here — so a new field is decided on, never exported by default (it would not be read anyway: the
 * export copies the allow-listed fields only).
 */
export const REVISION_FIELD_PLACE: Record<keyof ProposalRevision, true | string> = {
  title: true, why: true, goal: true, goalAsResult: true, use: true, doneCriteria: true, criteriaOpen: true, roles: true, steps: true, removed: true, way: true,
  startReview: "팀 공통 지시와 이 PC에서 승인한 권한은 받는 PC에서 다시 정합니다",
  hash: "이 PC에서 만든 판의 표시 — 받는 쪽에서 새로 만듭니다",
  at: "이 PC의 시각 기록", by: "이 PC에서 누가 썼는지의 기록",
  kind: "이 PC에서의 종류 — 받는 쪽에서는 새 프로젝트입니다", targetWorkId: "이 PC의 프로젝트 id",
  understanding: "보내는 사람의 대화와 문서에서 읽은 것이라 그 기록의 id가 붙어 있습니다",
  properties: "보내는 사람의 값입니다", grant: "받는 사람이 자기 판을 스스로 승인합니다",
  readiness: "받는 PC가 다시 봅니다(필요한 엔진 · 스킬 · 도구는 이름으로 갑니다)",
  openQuestions: "보내는 사람이 답한 것입니다", today: "「지금은 이 일을 어떻게 하시나요」에 보내는 사람이 한 답입니다",
  expert: "전문가 계획 — 팀 묶음에는 없습니다",
};
export const ROLE_FIELD_PLACE: Record<keyof ProposalRole, true | string> = {
  startSettings: "개별 지시·모델·로컬 접근 권한은 이 PC에서 정한 값입니다",
  name: true, provider: true, duty: true, reads: true, leaves: true, when: true, humanDecides: true, linksTo: true, skills: true, skillWhy: true,
  profileId: "이 PC의 역할 프로필 연결", expertId: "빌려 온 전문가 — 전문가는 따로 건넵니다(받는 쪽에서는 보통 팀원)",
};
export const STEP_FIELD_PLACE: Record<keyof ProposalStep, true | string> = {
  seq: true, role: true, kind: true, instruction: true, handsOver: true, nature: true, why: true, tool: true, resultForm: true, stance: true,
};
export const EXPERT_FIELD_PLACE: Record<keyof ExpertDraft, true | string> = {
  name: true, keeps: true, role: true, provider: true, skills: true, starter: true, talkFrequency: true,
  expertId: "이 PC의 전문가 id", model: "엔진의 모델 설정 — 받는 PC의 기본값을 씁니다", effort: "엔진의 생각 깊이 설정 — 받는 PC의 기본값을 씁니다",
  missions: "상시 임무 — 살펴볼 폴더 · 프로젝트가 이 PC의 것입니다(받는 사람이 자기 임무를 더합니다)",
};

/** What never goes into a bundle, whatever the contracts hold (shown in every export summary). */
export const NEVER_IN_BUNDLE: readonly { what: string; why: string }[] = [
  { what: "허락 범위", why: "받는 사람이 자기 판을 스스로 승인합니다" },
  { what: "저장한 비밀 값 · 자격 증명 · 토큰", why: "보내는 사람의 것입니다" },
  { what: "기억 · 줄거리 · 대화 · 남긴 노트", why: "보내는 사람의 일이지 방법이 아닙니다" },
  { what: "업무일지 · 사람의 장부 · 결과 · 인계 문서", why: "보내는 사람의 일이지 방법이 아닙니다" },
  { what: "메신저 연결 · 엔진 대화 번호 · 이 PC의 id", why: "이 PC에만 뜻이 있습니다" },
  { what: "이 PC의 폴더 경로", why: "프로젝트 안의 경로는 프로젝트 기준으로 바꾸고, 바꿀 수 없는 경로는 뺍니다" },
];

// ── export: what the person sees before the file is written ──────────────────────────────────────

export type ExportPart = { path: string; label: string; bytes: number };
export type LeftOut = { what: string; why: string };
/** A name or e-mail the person typed into an exported field: it goes, and the summary says where. */
export type ExportShown = { what: string; where: string };
/** A secret-scan hit: the export is refused until the place is changed. */
export type ExportBlock = { where: string; what: string };
export type ExportPreview = {
  /** Present only when nothing blocks: the file the press writes is exactly this one (bound to `sha256`). */
  token: string | null;
  kind: BundleKind; title: string; fileName: string;
  parts: ExportPart[]; bytes: number; sha256: string | null;
  /** (review N2) Each part's whole text, in `parts` order — the person reads every part before the one press. */
  contents: string[];
  leftOut: LeftOut[]; shown: ExportShown[]; blocked: ExportBlock[];
};
/** (review N2) Said on every summary: what the gateway cannot recognise, so the person reads the parts themselves. */
export const EXPORT_NAMES_LINE = "Workbench는 사람 이름 · 전화번호 · 학번을 알아보지 못합니다. 저장하기 전에 아래의 부분을 모두 열어 읽어 보세요.";
export type ExportSaved = { path: string; bytes: number; sha256: string };

// ── import: the preview, then 「들이기」 ─────────────────────────────────────────────────────────────

export type ImportRoleNote = { name: string; provider: Provider | null; text: string };
/** What this machine lacks, in plain words (엔진 로그인, 도구, 폴더): names only — nothing is installed or enabled. */
export type ImportNeed = { kind: "engine" | "skill" | "tool" | "command" | "folder"; name: string; ok: boolean; words: string };
export type ImportPreview = {
  token: string; kind: BundleKind; title: string; sha256: string; bytes: number;
  /** The method as it will be used, rendered from what will be taken in (not from the file's own Markdown). */
  main: string;
  /** Every role note in full (it becomes an instruction to an engine). */
  roleNotes: ImportRoleNote[];
  /** (review N3) Every step's instruction as the member will get it (instructions too); empty for an expert. */
  steps: { seq: number; role: string; text: string }[];
  needs: ImportNeed[];
  /**
   * Command lines the plan's rule steps name — TEXT only (review H1): nothing of them enters a grant. When a member runs
   * one, it is an ordinary out-of-scope hold (이번만 허용 / 범위에 추가 / 거절) the receiver decides looking at that line.
   */
  commands: string[];
  /** What 들이기 does and does not do (fixed lines). */
  notes: string[];
};
export const ROLE_NOTE_WARNING = "이 글은 팀원에게 지시가 됩니다. 읽어 보세요";
export const IMPORT_NOTES: readonly string[] = [
  "들이기는 계획을 제안으로 남길 뿐입니다. 아무것도 설치하거나 켜거나 승인하거나 실행하지 않습니다.",
  "묶음은 허락 범위에 아무것도 넣지 않습니다. 승인하면 이 PC가 이 계획에 주는 가장 좁은 범위(이 PC에서 직접 쓴 같은 계획과 똑같음)로 시작합니다.",
  "받은 파일은 받은 그대로 남습니다. 고치면 내 사본(새 판)이 됩니다.",
];
/** (review H2) The fixed lines of an expert's import preview. */
export const EXPERT_IMPORT_NOTES: readonly string[] = [
  "들이기는 전문가를 만들기만 합니다. 먼저 말 거는 빈도는 「부를 때만」으로 시작하고, 상시 임무 · 예약 · 살펴보기는 없습니다. 게이트웨이가 이 전문가에게 스스로 말을 거는 일은 없습니다.",
  "이 전문가와의 대화는 사람이 시작할 때만 열립니다. 책상 대화는 「자동」 접근 이하로 돌고 허락 범위가 없어 보통 대화처럼 묻습니다. 커피챗을 열면 그 대화는 읽기 전용 범위(어디서나 파일 읽기 · 공개 웹 읽기, 쓰기와 바깥으로 보내기 없음)로 돕니다.",
  "받은 파일은 받은 그대로 남습니다. 고치면 내 사본(새 판)이 됩니다.",
];
/** (review H2) The giver's suggested frequency, as a line of text only. */
export const suggestedFrequencyLine = (label: string) => `건네준 쪽이 권한 빈도: ${label} — 전문가 화면에서 직접 켤 수 있습니다`;
/** (review H1) A rule step's command, as the preview and the member's instruction write it. */
export const COMMAND_TEXT_LINE = "이 단계는 이 명령을 쓰려고 합니다:";

export type ReceivedState = "received" | "made" | "declined";
export type Received = {
  id: string; kind: BundleKind; title: string; sha256: string; bytes: number; receivedAt: number;
  state: ReceivedState;
  /** A team: the proposal it arrived as (approved by the receiver). An expert: the expert made by 들이기. */
  proposalId: string | null; expertId: string | null; workId: string | null;
};
export type ImportAccepted = {
  received: Received;
  /** A team: the proposal to approve (its plan and readiness on this machine). */
  proposalId: string | null; hash: string | null; plan: string | null; readiness: ReadinessItem[];
  /** An expert: made now (its own place; no mission, so no grant). */
  expertId: string | null; homeWorkId: string | null;
};

// ── E1: the two views ────────────────────────────────────────────────────────────────────────────

export type HandonView = "user" | "maker";
export const HANDON_VIEW_LABEL: Record<HandonView, string> = { user: "쓰는 사람의 보기", maker: "만드는 사람의 보기" };
export const OPEN_INSIDE = "안을 열어 보기";
export const REQUEST_PROMPT = "무엇을 맡길까요";
export const REQUEST_LIMIT = 500;
/** Said wherever the switch is: the view is not access control. */
export const VIEW_IS_NOT_ACCESS = "보기는 화면만 바꿉니다. 허락 범위와 할 수 있는 일은 두 보기에서 같습니다.";
export type ViewSubject = { kind: "team"; workId: string } | { kind: "expert"; expertId: string };

export type UserTeam = {
  workId: string; teamId: string | null; title: string;
  view: HandonView; chosen: boolean; received: Received | null;
  plan?: { number: number; hash: string } | null;
  /** The plan's own example for the request line (its goal as a result, else its goal). */
  example: string;
  canRequest: boolean; why: string | null;
  /** The latest run (the user's view shows its results and cards). */
  runId: string | null;
  /** Progress as one quiet line. */
  progress: string;
};
export type UserExpert = { expertId: string; name: string; view: HandonView; chosen: boolean; received: Received | null; example: string; canRequest: boolean; why: string | null; deskSessionId: string | null };
export type RequestStarted = { runId: string | null; sessionId: string | null; line: string };

// ── E3: where the explanation was missing ────────────────────────────────────────────────────────

export type GapKind = "question" | "hold" | "card" | "took_over" | "again" | "handover_edited" | "restored" | "given_back" | "why";
export const GAP_KIND_LABEL: Record<GapKind, string> = {
  question: "팀원이 물었고 내가 답함", hold: "허락 범위 밖 요청에서 멈춤", card: "카드에서 멈춤", took_over: "내가 넘겨받아 직접 함",
  again: "내 말을 붙여 이 단계 다시", handover_edited: "인계 문서를 고침", restored: "이전 결과로 되돌림", given_back: "팀원에게 다시 맡김", why: "내가 남긴 「왜」",
};
export type GapItem = {
  key: string; runId: string; runTitle: string; at: number; stepSeq: number; role: string; kind: GapKind;
  /** What happened (the question, the command, the card) — from the record. */
  what: string;
  /** The person's own words (the answer, the sentence, the why), when there are any. */
  words: string | null;
  /** Offered as a candidate line already (it waits for the next amendment's material). */
  candidate: boolean;
};
export type GapStep = { seq: number; role: string; items: GapItem[] };
export type GapsPage = {
  workId: string; title: string;
  /** Why the page exists: the plan ran more than once, or the team came in a bundle; null: neither (the page is empty). */
  reason: "repeated" | "received" | null;
  runs: number; steps: GapStep[];
  /** Candidate lines waiting for the next amendment (the creator receives them as material lines; nothing is written by itself). */
  candidates: string[];
  /** The page as Markdown (what the receiver may hand back to the giver THEMSELVES; it holds only what is on the page). */
  markdown: string;
};
export const GAPS_HEADING = "여기서 설명이 모자랐습니다";
export const CANDIDATE_KEY = "역할 노트 · 단계 설명에 넣을 후보로";
export const CANDIDATE_LIMIT = 30;

/** Routes (all PC-only; a paired device is refused): apps/host/src/bots/bundle-wire.ts. */
export const HANDON_ROUTES = {
  exportPreview: "POST /api/bots/handon/export",
  exportFile: "GET /api/bots/handon/export/:token/file",
  exportSave: "POST /api/bots/handon/export/:token/save",
  importPreview: "POST /api/bots/handon/import",
  importAccept: "POST /api/bots/handon/import/:token/accept",
  received: "GET /api/bots/handon/received",
  receivedMain: "GET /api/bots/handon/received/:id/main",
  view: "POST /api/bots/handon/view",
  userTeam: "GET /api/bots/handon/teams/:workId",
  teamRequest: "POST /api/bots/handon/teams/:workId/request",
  userExpert: "GET /api/bots/handon/experts/:expertId",
  expertRequest: "POST /api/bots/handon/experts/:expertId/request",
  gaps: "GET /api/bots/handon/gaps/:workId",
  candidate: "POST /api/bots/handon/gaps/:workId/candidates",
  gapsSave: "POST /api/bots/handon/gaps/:workId/save",
} as const;
