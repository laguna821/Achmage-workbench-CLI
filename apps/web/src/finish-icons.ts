// HIG 마감's icons (unit G, the owner's choice 2026-12-03: the Rune family). ONE table, one row per slot:
//   today — what the app draws now and keeps drawing under 클래식 (Icon.tsx's Lucide glyphs; ItemIcon.tsx's tinted pictures)
//   rune  — Rune icons (runeicons 0.1.0, Apache-2.0, third_party/runeicons), `normal` variant; "없음" where Rune has no
//           fitting glyph: that slot keeps the Lucide glyph, drawn at the same stroke (1.75, 2 when current) so the two sit
//           together. Every such fallback is listed in ux/reports/finish-058-report.md.
// Under HIG every item mark (projects, folders, conversations, documents) is a line glyph in the text colour too; colour is
// left to state. scripts/finish-icons-gen.mjs writes finish-icons.generated.ts with exactly the Rune ids named here.
import { useSyncExternalStore } from "react";
import type { IconName } from "./components/Icon.tsx";
import type { ItemKind } from "./components/ItemIcon.tsx";

type Row = { slot: string; today: string; rune: string };

export const ICON_ROWS: Partial<Record<IconName, Row>> = {
  home: { slot: "레일 지금", today: "Lucide house", rune: "tools-house" },
  project: { slot: "레일 프로젝트, 프로젝트 줄", today: "Lucide notebook-pen", rune: "documents-file-pen-line" },
  file: { slot: "레일 문서, 파일", today: "Lucide file", rune: "documents-file" },
  clock: { slot: "레일 활동", today: "Lucide clock", rune: "schedule-clock" },
  search: { slot: "레일 찾기, 상단 찾기", today: "Lucide search", rune: "tools-search" },
  book: { slot: "레일 볼트", today: "Lucide book-open", rune: "documents-book-bookmark" },
  settings: { slot: "레일 설정", today: "Lucide settings", rune: "tools-settings" },
  bell: { slot: "상단 알림", today: "Lucide bell", rune: "없음" },
  sidebar: { slot: "상단 목록 칸 열고 닫기", today: "Lucide panel-left", rune: "layouts-panel-left" },
  sidebarRight: { slot: "상단 오른쪽 칸", today: "Lucide panel-right", rune: "layouts-panel-right-close" },
  grid: { slot: "상단 화면 배치", today: "Lucide layout-grid", rune: "layouts-grid-2x2" },
  dots: { slot: "더 보기 (⋯)", today: "Lucide ellipsis", rune: "없음" },
  plus: { slot: "새로 만들기, 탭 +", today: "Lucide plus", rune: "indicators-plus" },
  x: { slot: "탭 닫기", today: "Lucide x", rune: "indicators-x" },
  check: { slot: "끝남, 확인됨", today: "Lucide check", rune: "indicators-check" },
  chevronDown: { slot: "접기, 탭 목록", today: "Lucide chevron-down", rune: "arrows-chevron-down" },
  chevronUp: { slot: "펼친 것 접기", today: "Lucide chevron-up", rune: "arrows-chevron-up" },
  chevronRight: { slot: "펼치기", today: "Lucide chevron-right", rune: "arrows-chevron-right" },
  chevronLeft: { slot: "프로젝트 목록으로", today: "Lucide chevron-left", rune: "arrows-chevron-left" },
  chevronsLeft: { slot: "처음으로", today: "Lucide chevrons-left", rune: "없음" },
  chevronsRight: { slot: "끝으로", today: "Lucide chevrons-right", rune: "없음" },
  collapseAll: { slot: "모두 접기", today: "Lucide list-chevrons-down-up", rune: "없음" },
  expandAll: { slot: "모두 펼치기", today: "Lucide list-chevrons-up-down", rune: "없음" },
  columns: { slot: "나란히 보기", today: "Lucide columns-2", rune: "layouts-columns-3" },
  swap: { slot: "자리 바꾸기", today: "Lucide arrow-right-left", rune: "arrows-arrow-left-right" },
  arrowLeft: { slot: "문서 머리 뒤로", today: "Lucide arrow-left", rune: "arrows-arrow-left" },
  arrowRight: { slot: "다음으로", today: "Lucide arrow-right", rune: "arrows-arrow-right" },
  send: { slot: "입력창 보내기", today: "Lucide send", rune: "messaging-send" },
  shield: { slot: "허락 범위", today: "Lucide shield", rune: "identity-shield" },
  bolt: { slot: "바로 실행", today: "Lucide zap", rune: "other-zap" },
  refresh: { slot: "새로 고침", today: "Lucide refresh-cw", rune: "schedule-refresh-cw" },
  unlock: { slot: "앞으로 묻지 않기", today: "Lucide lock-keyhole-open", rune: "identity-lock-open" },
  windowMinimize: { slot: "창 내려놓기", today: "Lucide minus", rune: "indicators-minus" },
  fullscreen: { slot: "전체 화면", today: "Lucide maximize", rune: "없음" },
  fullscreenExit: { slot: "전체 화면 끝내기", today: "Lucide minimize", rune: "없음" },
  folder: { slot: "폴더 줄", today: "Lucide folder", rune: "documents-folder" },
  folderOpen: { slot: "열린 폴더 줄", today: "Lucide folder-open", rune: "documents-folder-open" },
  terminal: { slot: "터미널, 명령 카드", today: "Lucide terminal", rune: "code-terminal" },
  edit: { slot: "이름 바꾸기", today: "Lucide pencil", rune: "tools-pencil" },
  globe: { slot: "웹 줄", today: "Lucide globe", rune: "other-globe" },
  sun: { slot: "밝게", today: "Lucide sun", rune: "nature-sun" },
  moon: { slot: "어둡게", today: "Lucide moon", rune: "nature-moon" },
  tool: { slot: "입력창 도구", today: "Lucide wrench", rune: "없음" },
  chat: { slot: "대화 줄, 문서 AI", today: "Lucide message-square", rune: "messaging-message-square" },
  page: { slot: "문서 줄 (마크다운)", today: "Lucide file-text", rune: "documents-file-text" },
  markdown: { slot: "마크다운 표시", today: "Lucide file-code-2", rune: "documents-file-text" },
  mindmap: { slot: "마인드맵", today: "Lucide network", rune: "code-git-branch" },
  pin: { slot: "고정", today: "Lucide pin", rune: "없음" },
  archive: { slot: "보관함", today: "Lucide archive", rune: "documents-archive" },
  copy: { slot: "복사", today: "Lucide copy", rune: "code-copy" },
  download: { slot: "가져오기", today: "Lucide download", rune: "arrows-arrow-down-to-line" },
  eye: { slot: "보기", today: "Lucide eye", rune: "senses-eye" },
  restore: { slot: "되돌리기", today: "Lucide history", rune: "arrows-rotate-ccw" },
  palette: { slot: "외형", today: "Lucide palette", rune: "없음" },
  image: { slot: "그림", today: "Lucide image", rune: "playback-image" },
  link: { slot: "연결", today: "Lucide link", rune: "code-link" },
  openNew: { slot: "새 창으로", today: "Lucide external-link", rune: "indicators-square-arrow-out-up-right" },
  mail: { slot: "메일", today: "Lucide mail", rune: "messaging-mail" },
  info: { slot: "정보", today: "Lucide info", rune: "indicators-info" },
  alert: { slot: "확인 필요 (상태)", today: "Lucide triangle-alert", rune: "indicators-triangle-alert" },
  help: { slot: "도움말", today: "Lucide circle-help", rune: "indicators-circle-question-mark" },
  quote: { slot: "인용", today: "Lucide quote", rune: "없음" },
  list: { slot: "목록", today: "Lucide list", rune: "layouts-menu" },
  flame: { slot: "중요", today: "Lucide flame", rune: "없음" },
  bug: { slot: "문제 보고", today: "Lucide bug", rune: "없음" },
  clipboard: { slot: "붙여 넣기", today: "Lucide clipboard", rune: "documents-clipboard" },
  star: { slot: "즐겨찾기", today: "Lucide star", rune: "tools-star" },
  tag: { slot: "태그", today: "Lucide tag", rune: "money-tag" },
  run: { slot: "실행", today: "Lucide footprints", rune: "playback-play" },
  bulb: { slot: "전문가", today: "Lucide lightbulb", rune: "없음" },
  external: { slot: "밖에서 열기", today: "Lucide external-link", rune: "indicators-square-arrow-out-up-right" },
  calendar: { slot: "달력", today: "Lucide calendar", rune: "schedule-calendar" },
  hash: { slot: "번호", today: "Lucide hash", rune: "없음" },
  checkSquare: { slot: "할 일", today: "Lucide square-check-big", rune: "indicators-square-check" },
  text: { slot: "글", today: "Lucide type", rune: "없음" },
  stage: { slot: "단계", today: "Lucide circle-dot", rune: "indicators-circle-dot" },
  rows: { slot: "줄 보기", today: "Lucide rows-2", rune: "layouts-panel-top" },
  layers: { slot: "팀 꾸리기, 묶어서 보기", today: "Lucide layers", rune: "layouts-layers-2" },
  sort: { slot: "정렬", today: "Lucide arrow-up-down", rune: "arrows-arrow-up-down" },
  trash: { slot: "지우기", today: "Lucide trash-2", rune: "tools-trash-2" },
  stop: { slot: "입력창 멈추기", today: "Lucide square", rune: "indicators-square-stop" },
};

/** Item marks: under HIG a line glyph (the same table above), in the text colour; 클래식 keeps today's pictures. */
export const ITEM_GLYPH: Record<ItemKind, IconName> = {
  project: "project", folder: "folder", folderOpen: "folderOpen", chat: "chat", web: "globe", markdown: "page", hwp: "page",
  word: "page", slides: "file", sheet: "file", pdf: "file", design: "file", image: "image", file: "file",
};

// HIG on or off: one tiny store over <html data-finish>, so every icon re-renders when the setting changes. The Rune
// glyphs are their own chunk, fetched the first time HIG is on (클래식 never loads them); until they arrive the slot
// draws today's glyph, then every icon re-renders once.
const listeners = new Set<() => void>();
let observing = false;
let RUNE: Record<string, string> | null = null;
let loading = false;
const notify = () => { for (const each of listeners) each(); };
const hig = () => typeof document !== "undefined" && document.documentElement.dataset.finish === "hig";
const read = () => hig() && RUNE !== null ? 2 : hig() ? 1 : 0;
function load() {
  if (loading || RUNE) return;
  loading = true;
  void import("./finish-icons.generated.ts").then((module) => { RUNE = module.RUNE; notify(); });
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observing && typeof MutationObserver !== "undefined") {
    observing = true;
    new MutationObserver(() => { if (hig()) load(); notify(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-finish"] });
  }
  if (hig()) load();
  return () => { listeners.delete(listener); };
}
/** 0 클래식, 1 HIG (Rune still loading), 2 HIG with Rune: truthy whenever HIG is on. */
export const useHigFinish = () => useSyncExternalStore(subscribe, read, () => 0);

/** The Rune markup for a slot under HIG (null: draw today's glyph). */
export function runeMarkup(name: IconName, hig: number): string | null {
  if (!hig || !RUNE) return null;
  const id = ICON_ROWS[name]?.rune;
  return id && id !== "없음" ? RUNE[id] ?? null : null;
}
