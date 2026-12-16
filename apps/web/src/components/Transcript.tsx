import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { DecisionHistory } from "./DecisionHistory.tsx";
import { renderToString } from "react-dom/server";
import type { State } from "../state.ts";
import Markdown, { defaultUrlTransform } from "react-markdown";
import { REMARK_BASE } from "../markdown/plugins.ts";
import { expertSenderLine } from "../experts/expert-words.ts";
import { PROVIDER_LABEL, actorLine, isOfficeFormat, turnEndText, type MessageMedia, type Provider, type TranscriptItem } from "@workbench/contracts";
import { DocContext, FileCard, HandoffCard, ProposalCard, RefChips, useDocs, type DocActions } from "./DocCards.tsx";
import { SignInCard } from "./SignInCard.tsx";
import { CREATE_LABEL } from "@workbench/contracts";
import { Icon, type IconName } from "./Icon.tsx";
import { EngineMark } from "./EngineMark.tsx";
import { StateWord } from "./StateMark.tsx";
import { ROW_STATES } from "../row-state.ts";
import { diagramComponents } from "./Diagram.tsx";
import { AttachmentStrip, ConversationPictures, MessageImage, asPicture, isPicture, type ViewerPicture } from "./Attachments.tsx";
import { PlanApproval } from "./PlanFirst.tsx";
import { OfficeQuestion } from "./OfficeQuestion.tsx";
import { ImageCard } from "./ImageGen.tsx";
import { DesktopPickCard } from "./DesktopPickCard.tsx";
import { LinkEndCard, LinkHopBadge, LinkRequestText } from "./LinkCards.tsx";
import { NoteChips } from "./pkm/NoteChips.tsx";
import { MessageActions } from "./pkm/MessageActions.tsx";
import { PkmContext, useOptionalPkm, type PkmApi } from "./pkm/PkmContext.tsx";
import { AppearanceContext, type AppearanceApi } from "../appearance.ts";
import { FOLD_LINES, RequestText, requestLines } from "./note/RequestText.tsx";
import { captureReadingAnchor, nearTranscriptEnd, readingAnchorTop, type ChatPosition, type ReadingAnchor } from "../conversation/reading-anchor.ts";
import { firstLine, registerNoteTarget, setReadingAt } from "../conversation/outline.ts";
import { approvalKeyApplies } from "../conversation/approval-keys.ts";
import { useStreamingText } from "../streaming-text.ts";
import { TURN_STEP, drawFrom, earlierFrom, reachFrom, slideFrom } from "../conversation/turn-window.ts";
import { WAKE_EVENTS, inUse, lightView, looksAsMarkup, registerWake, staticMarkup, staticTurnStats, turnKey, wakeTarget } from "../conversation/static-turns.ts";
import { peerLine } from "../conversation/peer-line.ts";
import { failureLook, reallyFailed } from "../conversation/tool-outcome.ts";
import { useQuietPointerFocus } from "./controls/pointer-focus.ts";

const DRAWN = diagramComponents();
const STREAMING = diagramComponents(true);

type Item<K extends TranscriptItem["kind"]> = Extract<TranscriptItem, { kind: K }>;

/** What folds into one "실행 상세" line: tool calls, reasoning, and a plan once every step is done. */
type Step = Item<"tool"> | Item<"reasoning"> | Item<"plan">;
const planDone = (item: Item<"plan">) => item.steps.length > 0 && item.steps.every((step) => step.status === "completed");

type Block =
  | { type: "user"; item: Item<"user"> }
  | { type: "assistant"; item: Item<"assistant"> }
  | { type: "work"; id: string; items: Step[] }
  | { type: "approval"; item: Item<"approval"> }
  | { type: "plan"; item: Item<"plan"> }
  | { type: "notice"; item: Item<"notice"> }
  | { type: "artifact"; item: Item<"artifact"> }
  | { type: "proposal"; item: Item<"proposal"> }
  | { type: "handoff"; item: Item<"handoff"> }
  | { type: "image"; item: Item<"image"> }
  | { type: "link"; item: Item<"link"> }
  | { type: "turnEnd"; item: Item<"turnEnd"> };

/**
 * Group consecutive tool calls and reasoning into one folded block, Codex-style. A finished plan
 * joins them (it was a step of the work); a plan still running stands open on its own.
 */
export function toBlocks(items: TranscriptItem[]): Block[] {
  const blocks: Block[] = [];
  for (const item of items) {
    switch (item.kind) {
      case "user":
        blocks.push({ type: "user", item });
        break;
      case "assistant":
        if (!item.text.trim() && !item.streaming) break;
        blocks.push({ type: "assistant", item });
        break;
      case "tool":
      case "reasoning":
      case "plan": {
        if (item.kind === "reasoning" && !item.text.trim()) break;
        if (item.kind === "plan" && !planDone(item)) {
          blocks.push({ type: "plan", item });
          break;
        }
        const last = blocks[blocks.length - 1];
        if (last?.type === "work") {
          last.items.push(item);
        } else {
          blocks.push({ type: "work", id: `work:${item.id}`, items: [item] });
        }
        break;
      }
      case "approval":
        blocks.push({ type: "approval", item });
        break;
      case "notice":
        blocks.push({ type: "notice", item });
        break;
      case "artifact":
        blocks.push({ type: "artifact", item });
        break;
      case "proposal":
        blocks.push({ type: "proposal", item });
        break;
      case "handoff":
        blocks.push({ type: "handoff", item });
        break;
      case "image":
        blocks.push({ type: "image", item });
        break;
      case "link":
        blocks.push({ type: "link", item });
        break;
      case "turnEnd":
        blocks.push({ type: "turnEnd", item });
        break;
    }
  }
  return blocks;
}

const TOOL_ICON: Record<string, IconName> = {
  command: "terminal",
  fileChange: "edit",
  search: "search",
  web: "globe",
  mcp: "tool",
  agent: "tool",
  other: "tool",
};

const NO_MEDIA: MessageMedia[] = [];

/** The conversation's pictures in reading order, each once (audit #137: the viewer goes through the whole conversation). */
export function conversationPictures(items: TranscriptItem[]): ViewerPicture[] {
  const seen = new Set<string>();
  const out: ViewerPicture[] = [];
  const add = (attachment: import("@workbench/contracts").Attachment) => { if (isPicture(attachment.mime) && !seen.has(attachment.id)) { seen.add(attachment.id); out.push(asPicture(attachment)); } };
  for (const item of items) {
    if (item.kind === "user") for (const attachment of item.attachments ?? []) add(attachment);
    else if (item.kind === "tool") for (const attachment of item.images ?? []) add(attachment);
    else if (item.kind === "assistant") for (const entry of item.media ?? []) add(entry.attachment);
  }
  return out;
}
const AssistantText = memo(function AssistantText({ text: whole, streaming, media = NO_MEDIA }: { text: string; streaming: boolean; media?: MessageMedia[] }) {
  // A3 (perf G1): while it streams, the Markdown follows the text ~10 times a second, not on every token; ended, the whole text at once.
  const text = useStreamingText(whole, streaming);
  return useMemo(() => <AssistantMarkdown text={text} streaming={streaming} media={media} />, [text, streaming, media]);
});

/** A link in an answer: on a phone joined to the PC a file link opens its document here (DocActions.openLink); any other link as before. */
export function AnswerLink({ node, ...props }: ComponentProps<"a"> & { node?: unknown }) {
  void node;
  const docs = useContext(DocContext);
  const openLink = docs?.actions.openLink;
  // The PC keeps its links exactly as before (the app's own link handling); only the phone's page takes file links here.
  if (!openLink) return <a {...props} />;
  return <a {...props} target="_blank" rel="noreferrer" onClick={(event) => { if (openLink(props.href ?? "")) event.preventDefault(); }} />;
}

type HastChild = { type: string; tagName?: string; value?: string };
/** 0.6.4 W5: a paragraph holding only pictures (one after another in an answer) is one strip of thumbnails. */
function PictureParagraph({ node, children, ...rest }: ComponentProps<"p"> & { node?: { children?: HastChild[] } }) {
  const parts = node?.children ?? [];
  const pictures = parts.filter((part) => part.type === "element" && part.tagName === "img").length;
  const only = pictures > 0 && parts.every((part) => (part.type === "element" && (part.tagName === "img" || part.tagName === "br")) || (part.type === "text" && !part.value?.trim()));
  return only ? <div className="picture-strip" data-count={pictures}>{children}</div> : <p {...rest}>{children}</p>;
}

function AssistantMarkdown({ text, streaming, media }: { text: string; streaming: boolean; media: MessageMedia[] }) {
  const gallery = media.map(entry => entry.attachment);
  return (
    <div className={`markdown${streaming ? " streaming" : ""}`}>
      <Markdown remarkPlugins={REMARK_BASE} urlTransform={(url, key) => key === "src" ? url : defaultUrlTransform(url)} components={{ ...(streaming ? STREAMING : DRAWN), a: AnswerLink, p: PictureParagraph, img: ({ src, alt }) => {
        const saved = media.find(entry => entry.source === src);
        return saved ? <MessageImage attachment={saved.attachment} gallery={gallery} />
          : <span className="muted">{alt || "그림"}{typeof src === "string" && /^https?:\/\//i.test(src) ? <> <a href={src} target="_blank" rel="noreferrer">원본 링크</a></> : streaming ? " (응답 후 미리보기)" : " (미리보기 없음)"}</span>;
      } }}>
        {text || " "}
      </Markdown>
    </div>
  );
}

/** What the folded steps did, as the entry's cells (not one middle-dot string). */
function workSummary(items: Step[]) {
  const tools = items.filter((item): item is Item<"tool"> => item.kind === "tool");
  const running = tools.find((tool) => tool.status === "running");
  const counts = new Map<string, number>();
  for (const tool of tools) if (tool !== running) counts.set(tool.tool, (counts.get(tool.tool) ?? 0) + 1);
  const cells: string[] = [];
  if (running) cells.push(peerLine(running) ?? running.title);
  for (const plan of items) if (plan.kind === "plan") cells.push(`계획 ${plan.steps.length}/${plan.steps.length}`);
  // 0.5.6: another conversation read is said in words, not counted among the commands.
  const peers = tools.filter((tool) => tool !== running && peerLine(tool) !== null);
  for (const tool of peers) { cells.push(peerLine(tool)!); counts.set(tool.tool, (counts.get(tool.tool) ?? 1) - 1); }
  if (counts.get("command")) cells.push(`명령 ${counts.get("command")}개`);
  if (counts.get("fileChange")) cells.push(`파일 변경 ${counts.get("fileChange")}건`);
  const other = tools.length - (running ? 1 : 0) - peers.length - (counts.get("command") ?? 0) - (counts.get("fileChange") ?? 0);
  if (other) cells.push(`도구 ${other}개`);
  if (!cells.length) cells.push("생각 정리");
  return { cells, running: Boolean(running), label: `실행 상세: ${cells.join(", ")}` };
}

function ToolRow({ item, focused }: { item: Item<"tool">; focused: boolean }) {
  const [open, setOpen] = useState(focused);
  useLayoutEffect(() => { if (focused) setOpen(true); }, [focused]);
  const hasBody = Boolean(item.output || (item.detail && item.tool !== "command"));
  // 0.5.6: a workbench-peers step is one readable line ("「…」 대화를 읽었습니다 · 최근 N개"); its command and answer stay in the body.
  const peer = peerLine(item);
  const title = peer ?? item.title;
  // 0.6.2 A4: a search that found nothing and a Workbench tool saying its step waits are quiet, not "실패"; a real failure says its exit code.
  const failure = failureLook(item);
  const word = item.status === "running" ? "실행 중" : item.status === "completed" ? "완료" : item.status === "declined" ? "거절됨" : item.status === "unknown" ? "기록에 결과 없음" : failure?.word ?? "실패";
  return (
    <li className={`tool-row status-${failure && failure.kind !== "failed" ? failure.kind : item.status}`} data-item-id={item.id}>
      <button type="button" className="tool-row-head" onClick={() => hasBody && setOpen(!open)} aria-expanded={hasBody ? open : undefined} aria-label={`${title} · ${word}`}>
        <Icon name={TOOL_ICON[item.tool] ?? "tool"} size={14} className="tool-icon" />
        <span className={item.tool === "command" && !peer ? "tool-title mono" : "tool-title"}>{title}</span>
        <span className="tool-status">
          {item.status === "running" ? <span className="spinner" aria-label="실행 중" /> : item.status === "completed" ? <Icon name="check" size={14} /> : word}
        </span>
      </button>
      {open && hasBody ? (
        <pre className="tool-output">{[peer ? item.title : item.tool !== "command" ? item.detail : null, item.output].filter(Boolean).join("\n\n")}</pre>
      ) : null}
    </li>
  );
}

function WorkBlock({ block, focusItemId }: { block: Extract<Block, { type: "work" }>; focusItemId?: string }) {
  const focused = block.items.some(item => item.id === focusItemId);
  const [open, setOpen] = useState(focused);
  useLayoutEffect(() => { if (focused) setOpen(true); }, [focused]);
  const summary = workSummary(block.items);
  const problems = block.items.filter((item): item is Item<"tool"> => item.kind === "tool" && (reallyFailed(item) || item.status === "declined"));
  // Pictures the steps made or looked at stay in view while the steps are folded (Codex app).
  const images = block.items
    .flatMap((item) => (item.kind === "tool" ? (item.images ?? []) : []))
    .filter((image, index, all) => all.findIndex((other) => other.id === image.id) === index);
  return (
    <>
    <div className="work-block note-callout" data-role="log">
      <button type="button" className="note-callout-head work-summary" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={summary.label}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        <span className="work-summary-label">실행 상세</span>
        <span className={`entry-cells inline work-summary-text${summary.running ? " running" : ""}`}>
          {summary.cells.map((cell, index) => (
            <span key={index} className={`entry-cell${summary.running && index === 0 ? " now" : ""}`}>{cell}</span>
          ))}
        </span>
        {summary.running ? <span className="spinner" /> : null}
      </button>
      {!open && problems.length ? <div className="work-problems" role="status">{problems.map(item => <button key={item.id} type="button" className="text-button" onClick={() => setOpen(true)}>{item.status === "declined" ? "거절됨" : "실패"}: {item.title}</button>)}</div> : null}
      {open || focused ? (
        <ul className="work-list">
          {block.items.map((item) =>
            item.kind === "tool" ? (
              <ToolRow key={item.id} item={item} focused={item.id === focusItemId} />
            ) : item.kind === "plan" ? (
              <li key={item.id} className="plan-row" data-item-id={item.id}>
                <PlanSteps item={item} />
              </li>
            ) : (
              <li key={item.id} className="reasoning-row" data-item-id={item.id}>
                {item.text}
              </li>
            ),
          )}
        </ul>
      ) : null}
    </div>
    {images.length ? <AttachmentStrip attachments={images} /> : null}
    </>
  );
}

/** Who is asking, in the entry's head: "Codex가 명령을 실행하려 합니다". */
export const askerOf = (provider: Provider) => `${PROVIDER_LABEL[provider]}가`;

/** What an approval asks, read from its title: the head's verb, the fact's label, what a yes does. */
export function approvalAsk(title: string) {
  if (/명령/.test(title) && !/브라우저/.test(title)) return { what: "명령을 실행하려 합니다", label: "명령", yes: "이 명령을 한 번 실행합니다" };
  if (/파일/.test(title)) return { what: "파일을 바꾸려 합니다", label: "바꿀 파일", yes: "적힌 파일을 바꿉니다" };
  if (/권한/.test(title)) return { what: "권한을 더 청합니다", label: "청한 권한", yes: "이 대화에 그 권한을 줍니다" };
  if (/브라우저|웹 페이지/.test(title)) return { what: "브라우저를 쓰려 합니다", label: "내용", yes: "브라우저에서 이 일을 합니다" };
  return { what: "확인을 기다립니다", label: "내용", yes: "요청한 일을 진행합니다" };
}

/** The facts of an approval, as the entry's ruled cells. */
function ApprovalCells({ item, ask }: { item: Item<"approval">; ask: ReturnType<typeof approvalAsk> }) {
  const wide = Boolean(item.detail && (item.detail.includes("\n") || item.detail.length > 44));
  return (
    <dl className="entry-cells">
      {item.detail ? <div className={`entry-cell${wide ? " wide" : ""}`}><dt>{ask.label}</dt><dd><pre className="approval-detail">{item.detail}</pre></dd></div> : null}
      {item.reason ? <div className="entry-cell"><dt>할 일</dt><dd className="approval-reason">{item.reason}</dd></div> : null}
      <div className="entry-cell"><dt>허용하면</dt><dd>{ask.yes}</dd></div>
    </dl>
  );
}

function ApprovalCard({ item, provider, onAnswer, onTrust, teamAccess, readOnly = false }: { teamAccess?: ReactNode; item: Item<"approval">; provider: Provider; onAnswer: (decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) => void; onTrust?: () => void; readOnly?: boolean }) {
  const ask = approvalAsk(item.title);
  const head = (when: ReactNode) => (
    <div className="entry-head">
      <EngineMark provider={provider} size={15} />
      <span className="entry-who">{askerOf(provider)} {ask.what}</span>
      {when}
    </div>
  );
  const at = <time className="entry-when" dateTime={new Date(item.at).toISOString()}>{clock(item.at)}</time>;
  // An archived conversation answers nothing: what waited is shown, without its answers.
  if (readOnly && item.decision === null) {
    return (
      <div className="approval-card entry" data-kind="approval" data-state="settled" role="note">
        {head(<span className="entry-when">답하지 않음</span>)}
        <p className="entry-question approval-title">{item.title}</p>
        <ApprovalCells item={item} ask={ask} />
        <p className="entry-body">답하지 않은 채 보관했습니다. 대화를 되돌리면 답할 수 있습니다.</p>
      </div>
    );
  }
  if (item.officeInteraction) return <OfficeQuestion item={item} onAnswer={onAnswer} />;
  if (item.plan) return <PlanApproval item={item} provider={provider} onAnswer={onAnswer} />;
  if (item.decision !== null) {
    // A decided entry folds to its head: the decision and what it was about.
    const label = item.decision === "accept" ? "허용함" : item.decision === "decline" ? "거절함" : "응답 없이 지나감";
    return (
      <div className="approval-done entry entry-line" data-kind="approval" data-state="settled">
        <div className="entry-head">
          <Icon name={item.decision === "accept" ? "check" : "x"} size={14} />
          <span className="entry-who">{label}</span>
          {item.detail ? <code className="entry-detail approval-done-detail">{item.detail}</code> : null}
          {at}
        </div>
      </div>
    );
  }
  return (
    <div className="approval-card entry" data-kind="approval" data-state="waiting" role="alert">
      {/* Fix 1 (ruling 4): the head says its state as glyph and word in the attention colour (no navy bar). */}
      {head(<><StateWord state={ROW_STATES.attention} className="entry-state" />{at}</>)}
      <p className="entry-question approval-title">{item.title}</p>
      <ApprovalCells item={item} ask={ask} />
      <div className="entry-keys approval-actions">
        {teamAccess && <span className="entry-aside">{teamAccess}</span>}
        {onTrust ? (
          <span className="entry-aside">
            <button type="button" className="text-button approval-trust" onClick={onTrust} title="이 대화는 앞으로 묻지 않고 진행합니다(전체 접근). 입력창 아래 권한에서 다시 바꿀 수 있습니다.">
              <Icon name="unlock" size={14} /> 앞으로 묻지 않기
            </button>
          </span>
        ) : null}
        <div className="approval-decisions">
        <button type="button" className="button" onClick={() => onAnswer("decline")}>
          거절 <kbd>Esc</kbd>
        </button>
        <button type="button" className="button primary" onClick={() => onAnswer("accept")}>
          허용 <kbd>Enter</kbd>
        </button>
        </div>
      </div>
    </div>
  );
}

function PlanSteps({ item }: { item: Item<"plan"> }) {
  return (
    <ol className="plan-steps">
      {item.steps.map((step, index) => (
        <li key={index} className={`plan-step ${step.status}`}>
          <span className="plan-mark">{step.status === "completed" ? <Icon name="check" size={13} /> : step.status === "inProgress" ? <span className="spinner small" /> : null}</span>
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** A plan still running: an open callout (finished, it folds into the steps around it). */
function PlanCard({ item }: { item: Item<"plan"> }) {
  const done = item.steps.filter((step) => step.status === "completed").length;
  const [open, setOpen] = useState(true);
  return (
    <div className="plan-card entry" data-kind="plan" data-state="running">
      <button type="button" className="entry-head plan-head" aria-expanded={open} aria-label={`계획 ${done}/${item.steps.length}`} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        <span className="entry-who">계획</span>
        <span className="entry-when">{item.steps.length}단계 중 {done}단계 끝남</span>
      </button>
      {open ? <div className="entry-body"><PlanSteps item={item} /></div> : null}
    </div>
  );
}

type Turn = { id: string; index: number; user: Item<"user"> | null; blocks: Block[]; end: Item<"turnEnd"> | null; attention: boolean; after: Block[] };

/** A turn is one request and everything the engine did for it. */
function toTurns(blocks: Block[]): Turn[] {
  const turns: Turn[] = [];
  let index = 0;
  for (const block of blocks) {
    if (block.type === "user" || !turns.length) {
      if (block.type === "user") index += 1;
      turns.push({ id: block.type === "user" ? block.item.id : "start", index, user: block.type === "user" ? block.item : null, blocks: [], end: null, attention: false, after: [] });
      if (block.type === "user") continue;
    }
    const turn = turns[turns.length - 1];
    if (block.type === "turnEnd") turn.end = block.item;
    // A linked-session end card goes below the turn's end line (also when the turn was stopped by it).
    else if (block.type === "link") turn.after.push(block);
    else turn.blocks.push(block);
    if (block.type === "approval" && block.item.decision === null) turn.attention = true;
  }
  return turns;
}

const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

function duration(ms: number | null) {
  if (!ms) return null;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

const PIN_OPEN_KEY = "workbench.pinOpen";
/** Where each conversation was read, while it is shown again after another view (mode switches). */
const readAt = new Map<string, { top: number; anchor?: ReadingAnchor }>();
/** Height of the folded request band; the band appears once the request slides under it. */
const PIN_HEIGHT = 46;

/**
 * A request as a block of the note: its number, the words (folded when long), what came with it
 * (always in view, pictures as thumbnails); the time and its tags on the right. Same left edge as
 * the answers; no bubble. Memoised on the item: it never re-renders while a later answer streams.
 */
const RequestBlock = memo(function RequestBlock({ index, user, reveal, onFork, onOpenSession }: { index: number; user: Item<"user">; reveal: number; onFork?: (itemId: string) => void; onOpenSession: (sessionId: string) => void }) {
  const kind = user.link ? (user.link.fromSessionId ? "받은 답" : "목표") : user.peer ? "받은 메시지" : "요청";
  // 0.5.7: who sent a request not typed here, in one muted line ("예약이 보냄", "「대화」에서 넘어옴"), unless a
  // badge above already says it (보내기, 세션 잇기, another Claude session) or the 휴대폰 tag does (the paired chat).
  const sentBy = user.from || user.link || user.peer || user.actor?.kind === "messenger" ? null : expertSenderLine(user.actor, user.actorName) ?? actorLine(user.actor, user.actorName);
  return (
    <article className={`turn-request${user.link || user.peer ? " received" : ""}`} aria-label={`${kind} ${index}`} data-role="user" data-item-id={user.id} data-reading-id={user.id}>
      <span className="turn-no" aria-hidden>{index}</span>
      <div className="request-main">
        {sentBy ? <span className="request-sender">{sentBy}</span> : null}
        {user.from ? (
          <button type="button" className="from-badge" onClick={() => user.from && onOpenSession(user.from.sessionId)}>
            <Icon name="arrowLeft" size={12} /> {user.from.label}에서 온 요청
          </button>
        ) : null}
        {user.peer ? (
          <span className="from-badge peer-badge" title={user.peer.from ? `보낸 대화: ${user.peer.from} (보낸 쪽이 밝힌 이름)` : undefined}>
            <Icon name="arrowLeft" size={12} /> 다른 대화에서 온 메시지{user.peer.name ? ` (${user.peer.name})` : ""}
          </span>
        ) : null}
        {user.link ? <LinkHopBadge hop={user.link} /> : null}
        {user.link?.fromSessionId ? <LinkRequestText text={user.text} reveal={reveal} /> : <RequestText text={user.text} reveal={reveal} />}
        {user.attachments?.length ? <AttachmentStrip attachments={user.attachments} /> : null}
        {user.refs?.length ? <RefChips refs={user.refs} /> : null}
        {user.notes?.length ? <NoteChips notes={user.notes} /> : null}
        {user.create ? (
          <div className="ref-chips">
            <span className="ref-chip create-chip" title={user.create.path}>
              → 새 {CREATE_LABEL[user.create.format]}: {user.create.name}
            </span>
          </div>
        ) : null}
      </div>
      <div className="request-side">
        {user.plan ? <span className="request-tag plan-tag">계획 먼저</span> : null}
        {user.scheduled ? <span className="request-tag scheduled-tag" title="예약 작업으로 보낸 요청">예약</span> : null}
        {user.origin ? <span className="request-tag phone-tag" title="휴대폰 메신저에서 보낸 요청">휴대폰</span> : null}
        {user.undelivered ? (
          <span className="request-tag steer-tag undelivered" title="멈춰서 엔진에 전해지지 않았습니다. 입력창 위 목록에서 다시 보낼 수 있습니다.">전해지지 않음</span>
        ) : user.steered ? (
          <span className="request-tag steer-tag" title="응답하는 중에 보내 하던 작업에 전한 요청">작업 중 보냄</span>
        ) : null}
        {user.draw ? <span className="request-tag draw-tag" title="GPT Image로 그린 요청">그림{user.draw.template ? ` ${user.draw.template}` : ""}</span> : null}
        {onFork && !user.link && !user.peer ? (
          <button type="button" className="icon-button small fork-button" onClick={() => onFork(user.id)} aria-label="이 요청 전으로"
            title="이 요청 전으로: 이 요청 앞까지의 대화로 새 갈래를 만들고, 이 요청을 고쳐 다시 묻습니다(이 대화는 그대로)">
            <Icon name="restore" size={14} />
          </button>
        ) : null}
        <time className="request-time" dateTime={new Date(user.at).toISOString()}>{clock(user.at)}</time>
      </div>
    </article>
  );
});


/** What every drawn turn needs from its conversation (A1, perf G1: a turn re-renders only when this or its own items change). */
type TurnContext = {
  sessionId: string; provider: Provider; readOnly: boolean;
  onAnswer: (itemId: string, decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) => void;
  onTrust?: () => void; teamAccess?: ReactNode; focusItemId?: string; primaryProposal: string | null;
  state: Pick<State, "artifacts" | "proposals" | "handoffs">;
};

function blockContent(block: Block, ctx: TurnContext) {
  const { sessionId, provider, readOnly, onAnswer, onTrust, focusItemId, primaryProposal, state } = ctx;
  switch (block.type) {
    case "user":
      return null;
    case "assistant":
      return (
        <div key={block.item.id} className="turn-answer" data-role="assistant">
          <AssistantText text={block.item.text} streaming={block.item.streaming} media={block.item.media} />
          <MessageActions sessionId={sessionId} itemId={block.item.id} streaming={block.item.streaming} />
        </div>
      );
    case "work":
      return (
        <WorkBlock key={block.id} block={block} focusItemId={focusItemId} />
      );
    case "approval":
      return <ApprovalCard key={block.item.id} item={block.item} provider={provider} readOnly={readOnly} onAnswer={(decision, response) => onAnswer(block.item.id, decision, response)} onTrust={onTrust} teamAccess={ctx.teamAccess} />;
    case "plan":
      return <PlanCard key={block.item.id} item={block.item} />;
    case "notice":
      // 0.6.2 E2: the engine waits for an app window: the card to pick one.
      if (block.item.desktopPick) return <DesktopPickCard key={block.item.id} item={block.item} sessionId={sessionId} />;
      // 0.6.2 E1: a server that needs a sign-in — the card with 다시 로그인 (SignInCard).
      if (block.item.signIn) return <SignInCard key={block.item.id} item={block.item as Parameters<typeof SignInCard>[0]["item"]} sessionId={readOnly ? undefined : sessionId} />;
      return (
        <div key={block.item.id} className={`notice notice-${block.item.level}`} role={block.item.level === "error" ? "alert" : "status"}>
          {block.item.text}
        </div>
      );
    case "artifact": {
      const artifact = state.artifacts[block.item.artifactId];
      return artifact ? <FileCard key={block.item.id} artifact={artifact} revision={block.item.revision} change={block.item.change} /> : null;
    }
    case "proposal": {
      const proposal = state.proposals[block.item.proposalId];
      return proposal ? <ProposalCard key={block.item.id} proposal={proposal} primary={block.item.id === primaryProposal} /> : null;
    }
    case "handoff": {
      const handoff = state.handoffs[block.item.handoffId];
      return handoff ? <HandoffCard key={block.item.id} handoff={handoff} viewer={sessionId} /> : null;
    }
    case "image":
      return <ImageCard key={block.item.id} item={block.item} viewer={sessionId} />;
    case "link":
      return <LinkEndCard key={block.item.id} linkId={block.item.linkId} />;
    case "turnEnd":
      return null;
  }
}

function renderBlock(block: Block, ctx: TurnContext) {
  const id = block.type === "work" ? block.id : block.item.id;
  return <div key={id} className="transcript-block" data-reading-id={id} data-item-id={block.type === "work" ? undefined : id}>{blockContent(block, ctx)}</div>;
}

function renderBlocks(blocks: Block[], ctx: TurnContext) {
  // 0.6.4 W4: run lines (a folded 실행 상세, a folded 정함 n건) that follow each other with nothing between sit in one .run-group.
  // 0.6.4 W5: drawn pictures (image cards) that follow each other sit side by side in one .picture-strip.picture-cards.
  type Group = "run" | "pictures";
  const rendered: ReactNode[] = [];
  let run: ReactNode[] = [];
  let runKey = "";
  let runGroup: Group | null = null;
  const close = () => {
    if (!run.length) return;
    rendered.push(runGroup === "run"
      ? <div key={`run:${runKey}`} className="run-group">{run}</div>
      : <div key={`pictures:${runKey}`} className="picture-strip picture-cards" data-count={run.length}>{run}</div>);
    run = [];
    runGroup = null;
  };
  const push = (node: ReactNode, key: string, group: Group | null) => {
    if (group !== runGroup) close();
    if (!group) { rendered.push(node); return; }
    if (!run.length) runKey = key;
    runGroup = group;
    run.push(node);
  };
  let decisions: Extract<Block, { type: "approval" }>[] = [];
  const fold = () => {
    if (!decisions.length) return;
    const first = decisions[0]!.item.id;
    push(<DecisionHistory key={`decisions:${first}`} count={decisions.length} role="log"
      reveal={decisions.some(({ item }) => item.id === ctx.focusItemId)}>
      {decisions.map((block) => renderBlock(block, ctx))}
    </DecisionHistory>, `decisions:${first}`, "run");
    decisions = [];
  };
  for (const block of blocks) {
    if (block.type === "approval" && block.item.decision !== null) {
      decisions.push(block);
    } else {
      fold();
      push(renderBlock(block, ctx), block.type === "work" ? block.id : block.item.id, block.type === "work" ? "run" : block.type === "image" ? "pictures" : null);
    }
  }
  fold();
  close();
  return rendered;
}


const sameBlock = (a: Block, b: Block): boolean => {
  if (a.type !== b.type) return false;
  if (a.type === "work") { const other = b as typeof a; return a.id === other.id && a.items.length === other.items.length && a.items.every((step, index) => step === other.items[index]); }
  return a.item === (b as typeof a).item;
};
const sameBlocks = (a: Block[], b: Block[]) => a.length === b.length && a.every((block, index) => sameBlock(block, b[index]!));
/** The same turn as far as drawing goes: the same items in the same places (applyItemEvent keeps unchanged items as they are). */
const sameTurn = (a: Turn, b: Turn) => a === b || (a.id === b.id && a.index === b.index && a.user === b.user && a.end === b.end && sameBlocks(a.blocks, b.blocks) && sameBlocks(a.after, b.after));

type TurnProps = { turn: Turn; ctx: TurnContext; waiting: boolean; reveal: number; onFork?: (itemId: string) => void; onOpenSession: (sessionId: string) => void };
type Register = (turnId: string, element: HTMLElement | null) => void;

/** What a turn holds inside its section: the request, the work and answers, the end line, a linked session's end card. */
function TurnContent({ turn, ctx, waiting, reveal, onFork, onOpenSession }: TurnProps) {
  return (
    <>
      {turn.user ? <RequestBlock index={turn.index} user={turn.user} reveal={reveal} onFork={onFork} onOpenSession={onOpenSession} /> : null}
      <div className="turn-body">
        {renderBlocks(turn.blocks, ctx)}
        {waiting ? (
          <div className="turn-answer" data-role="assistant">
            <div className="response-pending" role="status" aria-label="응답을 기다리는 중">
              <span className="response-pending-dots">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        ) : null}
      </div>
      {turn.end ? (
        <div className={`turn-end turn-end-${turn.end.status}`} data-item-id={turn.end.id} data-reading-id={turn.end.id}>
          <span className="entry-cells inline">
            <span className="entry-cell">
              {turn.end.status === "completed" ? <Icon name="check" size={13} /> : null}
              {turnEndText(turn.end)}
            </span>
            {duration(turn.end.durationMs) ? <span className="entry-cell">{duration(turn.end.durationMs)}</span> : null}
          </span>
        </div>
      ) : null}
      {renderBlocks(turn.after, ctx)}
    </>
  );
}

/** One turn of the conversation, memoised (A1): a key typed, a token of another turn, or an event elsewhere does not redraw it. */
const TurnSection = memo(function TurnSection({ register, ...props }: TurnProps & { register: Register }) {
  const id = props.turn.id;
  const ref = useCallback((element: HTMLElement | null) => register(id, element), [register, id]);
  return (
    <section className="turn" ref={ref}>
      {/* The light view hydrates a static turn into this element (a root's container must not be the main tree's own). */}
      <div className="turn-inner">
        <TurnContent {...props} />
      </div>
    </section>
  );
}, (a, b) => a.ctx === b.ctx && a.waiting === b.waiting && a.reveal === b.reveal && a.onFork === b.onFork && a.onOpenSession === b.onOpenSession && a.register === b.register && sameTurn(a.turn, b.turn));

// ── The light conversation view (0.5.4, perf-audit C2): a finished turn as static markup (conversation/static-turns.ts) ──

/** The contexts a turn's components read, handed to its own root when it is drawn statically or woken. Stable objects that read the latest values. */
type TurnEnv = { docs: { state: State; actions: DocActions }; pkm: PkmApi | null; appearance: AppearanceApi | null; pictures: ViewerPicture[] };

function TurnTree({ env, ...props }: TurnProps & { env: TurnEnv }) {
  return (
    <AppearanceContext.Provider value={env.appearance}>
      <DocContext.Provider value={env.docs}>
        <PkmContext.Provider value={env.pkm}>
          <ConversationPictures.Provider value={env.pictures}>
            <TurnContent {...props} />
          </ConversationPictures.Provider>
        </PkmContext.Provider>
      </DocContext.Provider>
    </AppearanceContext.Provider>
  );
}

/**
 * A turn that must stay components: the one being written (the last while the engine runs), anything still open or
 * that keeps its own live state from elsewhere (an approval or a plan to answer, a proposal, a hand-over, a drawn
 * picture, a linked session's cards).
 */
function turnIsLive(turn: Turn, last: boolean, running: boolean) {
  if (last && running) return true;
  if (turn.user?.link || turn.after.length) return true;
  return turn.blocks.some((block) => {
    switch (block.type) {
      case "assistant": return block.item.streaming;
      case "work": return block.items.some((step) => step.kind === "tool" && step.status === "running");
      case "approval": return block.item.decision === null || Boolean(block.item.plan) || Boolean(block.item.officeInteraction);
      // 0.6.2 E2 / E1: an open app-window card, and the sign-in card (it keeps its key and follows the server's live state).
      case "notice": return block.item.desktopPick === "open" || Boolean(block.item.signIn);
      case "plan": case "proposal": case "handoff": case "image": case "link": return true;
      default: return false;
    }
  });
}

/** A turn whose drawing finishes after it is mounted (a picture loads, a diagram is laid out, a document preview, a long request's fold is measured): woken when it comes near the view. */
function turnSettles(turn: Turn, artifacts: State["artifacts"]) {
  const user = turn.user;
  if (user && ((user.attachments ?? []).some((attachment) => isPicture(attachment.mime)) || requestLines(user.text) > FOLD_LINES)) return true;
  return turn.blocks.some((block) =>
    block.type === "work" ? block.items.some((step) => step.kind === "tool" && Boolean(step.images?.length))
      : block.type === "assistant" ? Boolean(block.item.media?.length) || /(```|~~~)\s*mermaid/.test(block.item.text)
      : block.type === "artifact" ? Boolean(artifacts[block.item.artifactId] && (artifacts[block.item.artifactId]!.format === "design" || isOfficeFormat(artifacts[block.item.artifactId]!.format)))
      : false);
}

const turnItems = (turn: Turn): TranscriptItem[] => {
  const items: TranscriptItem[] = turn.user ? [turn.user] : [];
  for (const block of turn.blocks) if (block.type === "work") items.push(...block.items); else items.push(block.item);
  if (turn.end) items.push(turn.end);
  return items;
};

/** The key of a turn's markup: its items, and what else its drawing reads (document names on chips and cards, the conversation's facts). */
function markupKey(turn: Turn, ctx: TurnContext, env: TurnEnv, forks: boolean) {
  const facts: unknown[] = [ctx.sessionId, ctx.provider, ctx.readOnly, turn.index, forks, Boolean(env.pkm), Boolean(env.pkm?.open)];
  for (const ref of turn.user?.refs ?? []) facts.push(ctx.state.artifacts[ref.artifactId]?.name ?? null);
  for (const block of turn.blocks) {
    if (block.type !== "artifact") continue;
    const artifact = ctx.state.artifacts[block.item.artifactId];
    facts.push(artifact ? [artifact.name, artifact.path, artifact.format, artifact.revision, artifact.diskState] : null);
  }
  return turnKey(turnItems(turn), facts);
}

/** The finished turn drawn by the app's own components into markup (the same escaping, Markdown and link rules as the live view). */
function drawTurn(env: TurnEnv, props: TurnProps) {
  return `<div class="turn-inner">${renderToString(<TurnTree env={env} {...props} />, { identifierPrefix: turnIdPrefix(props.turn) })}</div>`;
}
const turnIdPrefix = (turn: Turn) => `t${turn.index}-`;

/** Wake / back-to-markup for a static turn's section (the conversation's layout pass and event capture call these). */
const sleepers = new WeakMap<Element, () => void>();
/** Sections offered back to markup since they last came near the view (the comparison is not repeated on every scroll). */
const quiet = new WeakSet<Element>();
/** Within this of the view (px), a turn whose drawing settles is woken; farther than FAR_VIEW, a woken or live finished turn may go back to markup. */
const NEAR_VIEW = 1200;
const FAR_VIEW = 3000;
const settlers = new WeakMap<Element, () => void>();

/**
 * A finished turn as markup. Its section is the main tree's; what it holds is the markup, until it is woken: then React
 * hydrates that very markup as a root of its own (the same nodes; no flash, a selection stays) and it is live components.
 */
const StaticTurn = memo(function StaticTurn({ register, env, settles, markup, draw, onFail, ...props }: TurnProps & {
  register: Register; env: TurnEnv; settles: boolean;
  /** The key of its markup; `draw` makes the markup when it is not kept (null: it cannot be drawn statically, `onFail`). */
  markup: string; draw: () => string | null; onFail: (turnId: string) => void;
}) {
  const section = useRef<HTMLElement | null>(null);
  const root = useRef<Root | null>(null);
  // The key of what the section holds. The markup itself is not held here: the kept ones live in static-turns.ts (bounded).
  const shown = useRef<string | null>(null);
  const tree = useRef<ReactNode>(null);
  tree.current = <TurnTree env={env} {...props} />;
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const wake = useCallback(() => {
    const element = section.current;
    const container = element?.firstElementChild;
    if (!element || !container || root.current) return;
    element.setAttribute("data-woken", "");
    root.current = hydrateRoot(container, tree.current, { identifierPrefix: turnIdPrefix(props.turn), onRecoverableError: () => { staticTurnStats.mismatches += 1; } });
    staticTurnStats.woken += 1;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const sleep = useCallback(() => {
    const element = section.current;
    const own = root.current;
    if (!element || !own || shown.current === null || element.closest(".pane[hidden]") || inUse(element)) return;
    const html = staticMarkup(shown.current, () => drawRef.current());
    if (html === null || !looksAsMarkup(element, html)) return;
    root.current = null;
    own.unmount();
    element.innerHTML = html;
    element.removeAttribute("data-woken");
    staticTurnStats.slept += 1;
  }, []);
  const id = props.turn.id;
  const ref = useCallback((element: HTMLElement | null) => {
    if (section.current && section.current !== element) wakers(section.current, null);
    section.current = element;
    if (element) wakers(element, { wake, sleep });
    register(id, element);
  }, [register, id, wake, sleep]);
  // The markup goes in through React's own innerHTML on the new, still detached section: a whole window of turns then
  // enters the page in ONE insertion (WebKit, 10 open conversations: each insertion into the live page cost ~10 ms, a
  // parse 0.2 ms). After that the prop is left out (React leaves the children alone) so the string is not held per turn.
  // Woken, its root draws a new key itself; asleep, the new markup is written the same way.
  const write = shown.current !== markup && !root.current;
  const html = write ? staticMarkup(markup, () => drawRef.current()) : null;
  useLayoutEffect(() => {
    if (shown.current === markup) return;
    if (root.current) root.current.render(tree.current);
    else if (html === null) { onFail(id); return; }
    shown.current = markup;
  });
  // A woken turn whose contexts' list of pictures changed (the viewer's 이전 / 다음) is drawn again by its root.
  useLayoutEffect(() => { root.current?.render(tree.current); }, [env]);
  // Gone (another window of turns, the conversation closed): its root is let go after this commit.
  useEffect(() => () => { const own = root.current; root.current = null; if (own) window.setTimeout(() => own.unmount(), 0); }, []);
  return <section className="turn" data-static="" data-settles={settles ? "" : undefined} ref={ref} dangerouslySetInnerHTML={html !== null ? { __html: html } : undefined} />;
}, (a, b) => a.markup === b.markup && a.settles === b.settles && a.env === b.env && a.register === b.register && a.onFork === b.onFork && a.onOpenSession === b.onOpenSession && a.onFail === b.onFail);

function wakers(element: Element, own: { wake: () => void; sleep: () => void } | null) {
  if (own) { registerWake(element, own.wake); sleepers.set(element, own.sleep); settlers.set(element, own.wake); }
  else { sleepers.delete(element); settlers.delete(element); }
}

export function Transcript({
  sessionId,
  items,
  provider,
  running,
  loading,
  onAnswer,
  onTrust,
  teamAccess,
  onFork,
  focusItem,
  onFocusDone,
  position,
  onPosition,
  head,
  band,
  foot,
  readOnly = false,
  emptyNote,
}: {
  /** What the empty conversation says besides "요청을 보내면 …" (a PDF's 문서 AI: who writes to the PDF). */
  emptyNote?: ReactNode;
  /** An archived conversation: nothing is answered here (no approvals, by click or key). */
  readOnly?: boolean;
  /** The note's head (inline title and properties): the first thing in the reading column. */
  head?: ReactNode;
  /** While the head is out of view, the pinned band says the title (when no request is pinned) and carries `tail` at its end. */
  band?: { title: string; tail: ReactNode };
  /** After the last turn: what the conversation's place adds (0.5.7: a team member's step cards). */
  foot?: ReactNode;
  position?: ChatPosition;
  onPosition?: (position: ChatPosition) => void;
  sessionId: string;
  items: TranscriptItem[];
  provider: Provider;
  running: boolean;
  loading: boolean;
  onAnswer: (itemId: string, decision: "accept" | "decline", response?: import("@workbench/contracts").OfficeInteractionResponse) => void;
  /** "앞으로 묻지 않기": full access for this session (answers what waits, too). */
  onTrust?: () => void;
  teamAccess?: ReactNode;
  /** "이 요청 전으로": a new session with the conversation up to this request, the request to edit. */
  onFork?: (itemId: string) => void;
  /** Bring this message into view and mark it for a moment (a search hit). */
  focusItem?: { itemId: string; nonce: number } | null;
  onFocusDone?: () => void;
}) {
  const docs = useDocs();
  const { state, actions: docActions } = docs;
  const scroller = useRef<HTMLDivElement>(null);
  // Its focus ring is the keyboard's: a click inside it focuses it without one (0.6.2 A1, controls/pointer-focus.ts).
  useQuietPointerFocus(scroller);
  // Follow the newest output only while the reader is at the bottom. Any move up (wheel, keys, the
  // scroll bar, touch) stops following at once; scrolling back down to the end resumes it.
  const pinned = useRef(position?.follow ?? true);
  const restorePending = useRef<number | null>(position && !position.follow ? position.top : null);
  const ownTop = useRef<number | null>(null);
  const lastTop = useRef(0);
  const readingAnchor = useRef<ReadingAnchor | null>(position?.anchor ?? null);
  const reconcileLayout = useRef<() => void>(() => undefined);
  const flashTarget = useRef<{ element: HTMLElement; timer: number } | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [pinOpen, setPinOpen] = useState(() => localStorage.getItem(PIN_OPEN_KEY) === "1");
  const sections = useRef(new Map<string, HTMLElement>());
  const blocks = useMemo(() => toBlocks(items), [items]);
  const turns = useMemo(() => toTurns(blocks), [blocks]);
  // A2 (perf G1): which turn holds a message (its blocks, steps, end) — to draw it before reaching it.
  const turnOf = useMemo(() => {
    const map = new Map<string, number>();
    const add = (block: Block, index: number) => {
      if (block.type === "work") { map.set(block.id, index); for (const step of block.items) map.set(step.id, index); }
      else map.set(block.item.id, index);
    };
    turns.forEach((turn, index) => {
      map.set(turn.id, index);
      if (turn.user) map.set(turn.user.id, index);
      if (turn.end) map.set(turn.end.id, index);
      for (const block of turn.blocks) add(block, index);
      for (const block of turn.after) add(block, index);
    });
    return map;
  }, [turns]);
  // Only the last turns are drawn (turn-window.ts); `from` is the first drawn one, decided per conversation once
  // it has turns: from the place the reader comes back to when there is one.
  const [drawn, setDrawn] = useState<{ sessionId: string; from: number } | null>(null);
  let from = drawn?.sessionId === sessionId ? Math.min(drawn.from, turns.length) : 0;
  if (drawn?.sessionId !== sessionId && turns.length && !loading) {
    const saved = position && !position.follow ? position : readAt.get(sessionId);
    const keep = focusItem ? turnOf.get(focusItem.itemId) ?? null : saved ? (saved.anchor ? turnOf.get(saved.anchor.messageId) ?? "all" : "all") : null;
    from = drawFrom(turns.length, keep);
    setDrawn({ sessionId, from });
  }
  const drawnTurns = from > 0 ? turns.slice(from) : turns;
  /** Draw from turn `index` if it is above what is drawn (a jump, a search hit). True when it was already drawn. */
  const reach = (index: number) => {
    const next = reachFrom(from, index);
    if (next === from) return true;
    setDrawn({ sessionId, from: next });
    return false;
  };
  const pendingJump = useRef<string | null>(null);
  const pending = items.find((item): item is Item<"approval"> => item.kind === "approval" && item.decision === null);
  // One filled key a view: the approval that Enter answers, else the newest proposal waiting.
  const primaryProposal = pending || readOnly ? null : items.findLast((item): item is Item<"proposal"> => item.kind === "proposal" && state.proposals[item.proposalId]?.status === "pending")?.id ?? null;
  // The engine is working but nothing has arrived since the last request yet.
  const waitingFirst = running && blocks[blocks.length - 1]?.type === "user";
  // A1: the turns' shared needs, stable while they do not change (callbacks through refs).
  const answerRef = useRef(onAnswer); answerRef.current = onAnswer;
  const trustRef = useRef(onTrust); trustRef.current = onTrust;
  const answer = useCallback<TurnContext["onAnswer"]>((itemId, decision, response) => answerRef.current(itemId, decision, response), []);
  const trust = useCallback(() => trustRef.current?.(), []);
  const hasTrust = Boolean(onTrust);
  const turnContext = useMemo<TurnContext>(() => ({
    sessionId, provider, readOnly, onAnswer: answer, onTrust: hasTrust ? trust : undefined, teamAccess, focusItemId: focusItem?.itemId, primaryProposal,
    state: { artifacts: state.artifacts, proposals: state.proposals, handoffs: state.handoffs },
  }), [sessionId, provider, readOnly, answer, hasTrust, trust, teamAccess, focusItem?.itemId, primaryProposal, state.artifacts, state.proposals, state.handoffs]);
  const farAway = useRef<(section: HTMLElement) => void>(() => undefined);
  const registerSection = useCallback((turnId: string, element: HTMLElement | null) => {
    if (element) sections.current.set(turnId, element);
    else if (sections.current.get(turnId)) sections.current.delete(turnId);
  }, []);
  // Every picture of this conversation in order (attachments, tool pictures, pictures in answers): the viewer's 이전 / 다음 go through all of them.
  // Kept the same while the list is the same (a streaming answer changes `items` on every step; no picture re-renders for it).
  const kept = useRef<ViewerPicture[]>([]);
  const pictures = useMemo(() => {
    const next = conversationPictures(items);
    const same = next.length === kept.current.length && next.every((entry, index) => entry.id === kept.current[index]!.id);
    if (!same) kept.current = next;
    return kept.current;
  }, [items]);

  // The light view (0.5.4): what a finished turn's own root reads — stable objects that read the latest values, so
  // a static or woken turn is not drawn again when the app's state moves (only its markup key decides that).
  const pkm = useOptionalPkm();
  const appearance = useContext(AppearanceContext);
  const latest = useRef({ docs, pkm, appearance });
  latest.current = { docs, pkm, appearance };
  const docsEnv = useMemo(() => ({ get state() { return latest.current.docs.state; }, get actions() { return latest.current.docs.actions; } }), []);
  const hasPkm = Boolean(pkm), pkmOpens = Boolean(pkm?.open), hasAppearance = Boolean(appearance);
  const pkmEnv = useMemo(() => hasPkm ? new Proxy({} as PkmApi, { get: (_target, key) => (latest.current.pkm as Record<PropertyKey, unknown> | null)?.[key] }) : null, [hasPkm, pkmOpens]);
  const appearanceEnv = useMemo(() => hasAppearance ? new Proxy({} as AppearanceApi, { get: (_target, key) => (latest.current.appearance as Record<PropertyKey, unknown> | null)?.[key] }) : null, [hasAppearance]);
  const env = useMemo<TurnEnv>(() => ({ docs: docsEnv, pkm: pkmEnv, appearance: appearanceEnv, pictures }), [docsEnv, pkmEnv, appearanceEnv, pictures]);
  // Turns drawn live in this conversation stay live (an answer just written, a search hit's turn) until they are far
  // out of view again and look exactly as their markup would (nothing a person opened would be lost).
  const keptLive = useRef<{ sessionId: string; ids: Set<string> }>({ sessionId, ids: new Set() });
  if (keptLive.current.sessionId !== sessionId) keptLive.current = { sessionId, ids: new Set() };
  const forkable = useRef({ sessionId, on: false });
  const anchor = useRef<{ sessionId: string; from: number | null }>({ sessionId, from: null });
  const keys = useRef(new Map<string, { items: TranscriptItem[]; ctx: TurnContext; env: TurnEnv; forks: boolean; key: string }>());
  const [drawCount, redraw] = useState(0);
  const keepLive = useCallback((turnId: string) => { keptLive.current.ids.add(turnId); redraw((count) => count + 1); }, []);
  const [sticky, setSticky] = useState<Turn | null>(null);
  const [headGone, setHeadGone] = useState(false);
  // A request a search hit or a jump lands in opens its folded words: every time (a new nonce per
  // event), also after the reader folded it again.
  const [revealed, setRevealed] = useState<{ id: string; nonce: number } | null>(null);
  const reveal = (id: string) => setRevealed((previous) => ({ id, nonce: (previous?.nonce ?? 0) + 1 }));
  // The search hit already opened (its nonce), so one hit opens once and the next one again.
  const revealedFor = useRef<number | null>(null);
  // Stable for the memoised request blocks: a streaming answer must not re-render earlier requests.
  const forkRef = useRef(onFork);
  forkRef.current = onFork;
  const fork = useCallback((itemId: string) => forkRef.current?.(itemId), []);
  const openSessionRef = useRef(docActions.openSession);
  openSessionRef.current = docActions.openSession;
  const openSession = useCallback((id: string) => openSessionRef.current(id), []);

  // Which request the reader is inside: the pinned band, and the outline (right sidebar) as it
  // follows the reading. At the very end, the last request on screen counts even if it cannot
  // reach the top.
  const measure = () => {
    const element = scroller.current;
    if (!element) return;
    const top = element.scrollTop;
    const atEnd = nearTranscriptEnd(element);
    let current: Turn | null = null;
    let reading: Turn | null = null;
    for (const turn of turns) {
      const section = sections.current.get(turn.id);
      if (!section) continue;
      // The light view, from the same layout: a turn whose drawing settles wakes within a screen or so of the view; a woken
      // or live finished turn far from it is offered back to markup (farAway decides). Only for the conversation on screen.
      const above = top - section.offsetTop - section.offsetHeight, below = section.offsetTop - top - element.clientHeight;
      if (above < NEAR_VIEW && below < NEAR_VIEW) { quiet.delete(section); if (section.hasAttribute("data-settles") && !section.hasAttribute("data-woken")) settlers.get(section)?.(); }
      else if ((above > FAR_VIEW || below > FAR_VIEW) && !quiet.has(section) && (section.hasAttribute("data-woken") || !section.hasAttribute("data-static"))) farAway.current(section);
      if (!turn.user) continue;
      if (section.offsetTop <= top + 12) current = turn;
      if (section.offsetTop <= top + 12 || (atEnd && section.offsetTop < top + element.clientHeight)) reading = turn;
    }
    setReadingAt(`chat:${sessionId}`, reading?.id ?? null);
    const header = current ? sections.current.get(current.id)?.querySelector<HTMLElement>(".turn-request") : null;
    const section = current ? sections.current.get(current.id) : null;
    // Offsets are relative to the scroller (the positioned ancestor of both). The band takes over
    // once the request has slid under where the band sits, so it never pops up over the answer.
    // The trigger must not depend on the band that this state mounts. Dense layouts and
    // expanded requests have different heights; measuring that height toggled the band
    // on/off at the threshold until React hit its update-depth limit during a resize.
    const cover = PIN_HEIGHT;
    const headerGone = header ? header.offsetTop + header.offsetHeight < top + cover : false;
    const stillInside = section ? section.offsetTop + section.offsetHeight > top + cover + 48 : false;
    const nextSticky = current && headerGone && stillInside ? current : null;
    setSticky((previous) => (previous?.id === nextSticky?.id ? previous : nextSticky));
    const headElement = element.querySelector<HTMLElement>(".note-head");
    // The band takes the title over once the head's TITLE has left the view (its properties row may still show): an
    // approval card that scrolled the column a little hid the title and its close key otherwise (office-leftovers 4b).
    const titleElement = headElement?.querySelector<HTMLElement>(".note-title");
    const titleGone = titleElement ? titleElement.getBoundingClientRect().bottom < element.getBoundingClientRect().top + 4 : false;
    setHeadGone(Boolean(headElement) && (titleGone || headElement!.offsetTop + headElement!.offsetHeight < top + 4));
    setAtBottom(atEnd);
  };

  // Another session: start at its newest output again — or where the reader left it, when this
  // conversation comes back after another view.
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = position && !position.follow ? position : readAt.get(sessionId);
    const top = saved?.top;
    readingAnchor.current = saved?.anchor ?? null;
    restorePending.current = top ?? null;
    if (element && top !== undefined && !focusItem && element.scrollHeight - element.clientHeight >= top) {
      pinned.current = false;
      element.scrollTop = top;
      ownTop.current = element.scrollTop;
      lastTop.current = element.scrollTop;
      return;
    }
    pinned.current = top === undefined;
    lastTop.current = 0;
    // Only when the conversation changes (or first shows).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  reconcileLayout.current = () => {
    const element = scroller.current;
    if (!element || element.closest(".pane[hidden]")) return;
    if (element && restorePending.current !== null && !loading && !focusItem && element.clientHeight > 0) {
      const top = readingAnchor.current ? readingAnchorTop(element, readingAnchor.current) : null;
      element.scrollTop = Math.min(top ?? restorePending.current, Math.max(0, element.scrollHeight - element.clientHeight));
      ownTop.current = element.scrollTop; lastTop.current = element.scrollTop;
      pinned.current = false; restorePending.current = null;
    }
    // Moved since the last scroll event (a key, the scroll bar, a script; the event comes a frame
    // later): that is where the reader is now, not a layout shift to undo.
    if (!pinned.current && restorePending.current === null && Math.abs(element.scrollTop - lastTop.current) > 0.5) {
      lastTop.current = element.scrollTop;
      readingAnchor.current = captureReadingAnchor(element);
    }
    if (!pinned.current && readingAnchor.current && restorePending.current === null && !focusItem) {
      const top = readingAnchorTop(element, readingAnchor.current);
      if (top !== null && Math.abs(element.scrollTop - top) > 0.5) {
        element.scrollTop = top;
        ownTop.current = element.scrollTop;
        lastTop.current = element.scrollTop;
      }
    }
    if (element && pinned.current && !focusItem && element.scrollTop + element.clientHeight < element.scrollHeight - 1) {
      element.scrollTop = element.scrollHeight;
      // Remember where this put us: the scroll event it raises is ours, not the reader's.
      ownTop.current = element.scrollTop;
    }
    if (!loading && restorePending.current === null && element.clientHeight > 0) readingAnchor.current = captureReadingAnchor(element);
    measure();
  };
  useLayoutEffect(() => { reconcileLayout.current(); });
  // Following the end through a long run of new turns: the ones above the last window are let go.
  useEffect(() => {
    if (drawn?.sessionId !== sessionId) return;
    const next = slideFrom(drawn.from, turns.length, pinned.current && !focusItem);
    if (next !== drawn.from) setDrawn({ sessionId, from: next });
  }, [turns.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Image decode, nested tool disclosures and composer/viewport resizing can change geometry
  // without changing `items`. Apply the same message + offset anchor in every case.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const reconcile = () => reconcileLayout.current();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reconcile);
    observer?.observe(element);
    const content = element.querySelector(".transcript-inner");
    if (content) observer?.observe(content);
    window.addEventListener("resize", reconcile);
    element.addEventListener("load", reconcile, true);
    return () => { observer?.disconnect(); window.removeEventListener("resize", reconcile); element.removeEventListener("load", reconcile, true); };
  }, [sessionId]);

  // The light view: a person's first event on a static turn wakes it before the event reaches it (static-turns.ts).
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    for (const name of WAKE_EVENTS) element.addEventListener(name, wakeTarget, true);
    return () => { for (const name of WAKE_EVENTS) element.removeEventListener(name, wakeTarget, true); };
  }, [sessionId]);

  // One column edge for the record and the input under it (Hallmark merge): the transcript's scrollbar
  // gutter (Chromium/Windows: about 15px; GTK overlay scrollbars: none) is told to the work view, whose
  // composer area keeps the same inset on its right, so entries and the composer share both edges.
  useEffect(() => {
    const element = scroller.current;
    const view = element?.closest<HTMLElement>(".work-view");
    if (!element || !view) return;
    const tell = () => view.style.setProperty("--transcript-gutter", `${Math.max(0, element.offsetWidth - element.clientWidth)}px`);
    tell();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(tell);
    observer?.observe(element);
    return () => { observer?.disconnect(); view.style.removeProperty("--transcript-gutter"); };
  }, [sessionId]);

  // A search hit: scroll to that message once it is on screen, then mark it briefly.
  useEffect(() => () => {
    if (flashTarget.current) { window.clearTimeout(flashTarget.current.timer); flashTarget.current.element.classList.remove("flash"); }
  }, []);
  useEffect(() => {
    if (!focusItem || loading) return;
    const target = scroller.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(focusItem.itemId)}"]`);
    // Not drawn (above the last turns): draw from its turn; this runs again once it is there.
    if (!target) { const index = turnOf.get(focusItem.itemId); if (index !== undefined) reach(index); return; }
    // A hit inside folded words: open them first; this runs again once they are open.
    if (target.querySelector(".request-text .markdown.folded") && revealedFor.current !== focusItem.nonce) {
      revealedFor.current = focusItem.nonce;
      reveal(focusItem.itemId);
      return;
    }
    if (flashTarget.current) { window.clearTimeout(flashTarget.current.timer); flashTarget.current.element.classList.remove("flash"); }
    pinned.current = false;
    restorePending.current = null;
    target.scrollIntoView({ block: "center" });
    if (scroller.current) {
      ownTop.current = scroller.current.scrollTop;
      lastTop.current = scroller.current.scrollTop;
      readingAnchor.current = captureReadingAnchor(scroller.current);
    }
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
    const timer = window.setTimeout(() => { target.classList.remove("flash"); flashTarget.current = null; }, 2400);
    flashTarget.current = { element: target, timer };
    onFocusDone?.();
  }, [focusItem, loading, items.length, onFocusDone, revealed, from]); // eslint-disable-line react-hooks/exhaustive-deps

  // Enter / Esc answer the pending approval (or plan), only from the page itself or from inside
  // this conversation away from controls: never a key meant for the sidebar, a menu, another pane.
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pending || pending.officeInteraction || readOnly) return;
    const onKey = (event: KeyboardEvent) => {
      if (!approvalKeyApplies(event, wrap.current)) return;
      if (event.key === "Enter") onAnswer(pending.id, "accept");
      else if (event.key === "Escape") onAnswer(pending.id, "decline");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, onAnswer, readOnly]);

  const toTop = () => {
    const element = scroller.current;
    if (!element) return;
    pinned.current = false;
    readingAnchor.current = null;
    element.scrollTo({ top: 0, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const jumpTo = (turnId: string) => {
    // An undrawn turn (the outline, the pinned band): drawn first, the jump made once it is there.
    if (!reach(turns.findIndex((turn) => turn.id === turnId))) { pendingJump.current = turnId; return; }
    const section = sections.current.get(turnId);
    const element = scroller.current;
    if (!section || !element) return;
    pinned.current = false;
    readingAnchor.current = null;
    reveal(turnId);
    element.scrollTo({ top: section.offsetTop - 8, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  useLayoutEffect(() => {
    const turnId = pendingJump.current;
    if (!turnId || !sections.current.has(turnId)) return;
    pendingJump.current = null;
    jumpTo(turnId);
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps

  /** "이전 대화 보기": TURN_STEP turns more above; the reader stays on what they were reading. */
  const showEarlier = () => {
    const element = scroller.current;
    if (element) { pinned.current = false; restorePending.current = null; readingAnchor.current = captureReadingAnchor(element); }
    setDrawn({ sessionId, from: earlierFrom(from) });
  };

  // The outline (right sidebar, a compact request list) jumps here with the same path.
  const jumpRef = useRef(jumpTo);
  jumpRef.current = jumpTo;
  useEffect(() => registerNoteTarget(`chat:${sessionId}`, { element: () => scroller.current, jump: (turnId) => jumpRef.current(turnId) }), [sessionId]);

  const toBottom = () => {
    const element = scroller.current;
    if (!element) return;
    pinned.current = true;
    readingAnchor.current = null;
    element.scrollTo({ top: element.scrollHeight, behavior: "auto" });
    ownTop.current = element.scrollTop;
    onPosition?.({ top: element.scrollTop, follow: true });
  };

  /** Drawn as components: a turn that is not finished or holds something open, the one a search hit or a jump lands in, one kept live. */
  const mustBeLive = (turn: Turn, index: number, turnReveal: number, waiting: boolean) =>
    !lightView.on || keptLive.current.ids.has(turn.id) || turnReveal > 0 || waiting || (focusItem ? turnOf.get(focusItem.itemId) === index : false) || turnIsLive(turn, index === turns.length - 1, running);
  // "이 요청 전으로" comes and goes with the engine's work (WorkView passes no onFork while it runs). The markup keeps the
  // key once this conversation could fork, and CSS hides it while it cannot (data-forks-off): no turn is drawn again for it.
  if (forkable.current.sessionId !== sessionId) { forkable.current = { sessionId, on: false }; keys.current.clear(); }
  if (onFork) forkable.current.on = true;
  const forks = forkable.current.on ? fork : undefined;
  /** A finished turn's markup key; computed once per turn object and conversation facts (every render of every open conversation asks). */
  // Turn objects are made anew whenever the items change (each streamed step); a finished turn's items stay the same objects.
  const keyOf = (turn: Turn) => {
    const items = turnItems(turn);
    const known = keys.current.get(turn.id);
    if (known && known.ctx === turnContext && known.env === env && known.forks === Boolean(forks) && known.items.length === items.length && known.items.every((item, index) => item === items[index])) return known.key;
    const key = markupKey(turn, turnContext, env, Boolean(forks));
    keys.current.set(turn.id, { items, ctx: turnContext, env, forks: Boolean(forks), key });
    return key;
  };
  const drawOf = (turn: Turn) => drawTurn(env, { turn, ctx: { ...turnContext, focusItemId: undefined }, waiting: false, reveal: 0, onFork: forks, onOpenSession: openSession });
  /** A finished turn's markup (kept, or drawn now); null: it cannot be drawn statically and stays components. */
  const markupOf = (turn: Turn) => staticMarkup(keyOf(turn), () => drawOf(turn));
  // A turn far out of view: a woken static turn goes back to its markup (StaticTurn), a turn kept live becomes static —
  // only while its conversation is on screen, nobody is in it, and it looks exactly as its markup does.
  farAway.current = (section: HTMLElement) => {
    // Checked once each time it goes far: what stays live is not compared again until it has come near the view.
    quiet.add(section);
    if (section.hasAttribute("data-static")) { sleepers.get(section)?.(); return; }
    const index = turns.findIndex((turn) => sections.current.get(turn.id) === section);
    const turn = turns[index];
    if (!turn || !keptLive.current.ids.has(turn.id) || inUse(section)) return;
    keptLive.current.ids.delete(turn.id);
    const html = mustBeLive(turn, index, 0, waitingFirst && index === turns.length - 1) ? null : markupOf(turn);
    if (html !== null && looksAsMarkup(section, html)) { redraw((count) => count + 1); return; }
    keptLive.current.ids.add(turn.id);
  };
  // The drawn turns, the same elements while nothing they depend on moved: every open conversation renders again on the
  // app's state changes, and with the light view a turn's element costs a few checks; this keeps such renders at none.
  const forkKey = onFork ? fork : undefined;
  // Turns enter the page in groups of TURN_STEP, each group one element made whole before it is inserted: a conversation
  // shown for the first time, or a page of earlier turns, is ONE insertion into the page instead of one per turn (WebKit
  // with 10 conversations open: ~10 ms per insertion). Groups count from the first turn drawn in this conversation.
  if (anchor.current.sessionId !== sessionId || anchor.current.from === null) anchor.current = { sessionId, from: drawn?.sessionId === sessionId ? from : null };
  const turnElements = useMemo(() => drawnTurns.map((turn, drawnAt) => {
            const index = from + drawnAt;
            const turnReveal = turn.user && revealed?.id === turn.user.id ? revealed.nonce : 0;
            const waiting = waitingFirst && index === turns.length - 1;
            const props: TurnProps = { turn, ctx: turnContext, waiting, reveal: turnReveal, onFork: forkKey, onOpenSession: openSession };
            if (mustBeLive(turn, index, turnReveal, waiting)) { keptLive.current.ids.add(turn.id); return <TurnSection key={turn.id} {...props} register={registerSection} />; }
            return <StaticTurn key={turn.id} {...props} onFork={forks} markup={keyOf(turn)} draw={() => drawOf(turn)} onFail={keepLive} settles={turnSettles(turn, state.artifacts)} env={env} register={registerSection} />;
          }), // eslint-disable-next-line react-hooks/exhaustive-deps
  [turns, from, turnContext, env, running, focusItem, revealed, waitingFirst, forkKey, forks, state.artifacts, drawCount]);
  const turnGroups = useMemo(() => {
    const groups: { id: number; elements: ReactNode[] }[] = [];
    const base = anchor.current.from ?? from;
    turnElements.forEach((element, drawnAt) => {
      const id = Math.floor((from + drawnAt - base) / TURN_STEP);
      if (groups.at(-1)?.id !== id) groups.push({ id, elements: [] });
      groups.at(-1)!.elements.push(element);
    });
    return groups.map((group) => <div key={group.id} className="turn-group">{group.elements}</div>);
  }, [turnElements, from]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ConversationPictures.Provider value={pictures}>
    <div className="transcript-wrap" ref={wrap} data-screen="S03" data-follow-output={pinned.current} data-forks-off={forkable.current.on && !onFork ? "" : undefined}>
      <div
        className="transcript"
        role="region"
        aria-label={`${PROVIDER_LABEL[provider]} 대화`}
        aria-busy={loading}
        tabIndex={0}
        ref={scroller}
        onClickCapture={() => { if (scroller.current && !pinned.current) readingAnchor.current = captureReadingAnchor(scroller.current); }}
        onWheel={(event) => {
          // Wheel inside the opened band scrolls the band, not the conversation.
          if (event.deltaY < 0 && !(event.target as HTMLElement).closest(".turn-pin")) pinned.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") pinned.current = false;
        }}
        onTouchMove={() => {
          pinned.current = false;
        }}
        onPointerDown={(event) => {
          // A press on the scroll bar (the strip beside what the scroller holds): the reader takes the
          // view. The bar's move tells itself a frame later (its scroll event), and while an answer is
          // written a render came first and put the view back at the end.
          const element = event.currentTarget;
          if (event.target === element && element.offsetWidth > element.clientWidth && event.clientX >= element.getBoundingClientRect().left + element.clientLeft + element.clientWidth) pinned.current = false;
        }}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (element.closest(".pane[hidden]")) return;
          const top = element.scrollTop;
          const own = ownTop.current !== null && Math.abs(top - ownTop.current) < 1;
          ownTop.current = null;
          if (!own) {
            // A move up that leaves the very end is the reader's, however small: a touchpad, a finger, a
            // slowly dragged scroll bar and a wheel the browser animates move a few pixels at a time. Inside
            // the end's margin it used to count as "at the end", and the next render put the view back —
            // the reader could not scroll up at all. Still at the very end after a move up: the content got
            // shorter and the browser clamped the position, so following goes on.
            const left = top < lastTop.current - 0.5 && element.scrollHeight - top - element.clientHeight > 1;
            if (left) pinned.current = false;
            else if (nearTranscriptEnd(element)) pinned.current = true;
            // Scrolling up within a screen of the top draws the earlier turns (as markup, cheap), the reader staying where they are.
            if (left && from > 0 && top < element.clientHeight) { lastTop.current = top; showEarlier(); }
          }
          lastTop.current = top;
          readingAnchor.current = captureReadingAnchor(element);
          if (pinned.current) readAt.delete(sessionId);
          else readAt.set(sessionId, { top, ...(readingAnchor.current ? { anchor: readingAnchor.current } : {}) });
          if (restorePending.current === null) onPosition?.({ top, follow: pinned.current, ...(readingAnchor.current ? { anchor: readingAnchor.current } : {}) });
          measure();
        }}
      >
        <div className="turn-pin-slot">
          {sticky?.user || (headGone && band) ? (
            <div className={`turn-pin${pinOpen && sticky?.user ? " open" : ""}`}>
              <div className="column turn-pin-inner">
                {sticky?.user ? (
                  <>
                    <button type="button" className="turn-pin-main" onClick={() => jumpTo(sticky.id)} title="이 요청으로 올라가기">
                      <span className="turn-no">{sticky.index}</span>
                      {pinOpen ? null : <span className="turn-pin-text">{firstLine(sticky.user.text)}</span>}
                    </button>
                    {pinOpen ? (
                      <div className="turn-pin-full">
                        <RequestText text={sticky.user.text} fold={false} />
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="icon-button small turn-pin-toggle"
                      onClick={() => {
                        setPinOpen(!pinOpen);
                        localStorage.setItem(PIN_OPEN_KEY, pinOpen ? "0" : "1");
                      }}
                      aria-expanded={pinOpen}
                      title={pinOpen ? "요청 접기" : "요청 전체 보기"}
                      aria-label={pinOpen ? "요청 접기" : "요청 전체 보기"}
                    >
                      <Icon name={pinOpen ? "chevronUp" : "chevronDown"} size={15} />
                    </button>
                  </>
                ) : (
                  <button type="button" className="turn-pin-main turn-pin-title" onClick={toTop} title="맨 위(제목)로">
                    <span className="turn-pin-text">{band!.title}</span>
                  </button>
                )}
                {headGone && band ? <div className="turn-pin-tail">{band.tail}</div> : null}
              </div>
            </div>
          ) : null}
        </div>
        <div className="column transcript-inner">
          {head}
          {loading ? <div className="empty-hint" role="status">대화를 불러오는 중…</div> : null}
          {!loading && !blocks.length ? <div className="empty-hint">요청을 보내면 여기에 대화가 이어집니다.</div> : null}
          {!loading && !blocks.length && emptyNote ? emptyNote : null}
          {from > 0 ? (
            <div className="turns-earlier">
              <button type="button" className="jump-end" onClick={showEarlier} title={`요청 ${from}개가 위에 더 있습니다`}>
                <Icon name="chevronUp" size={15} /> 이전 대화 보기
              </button>
            </div>
          ) : null}
          {turnGroups}
          {foot}
        </div>
      </div>
      {/* Back to the newest output: a band of its own under the conversation, the button inside the
          reading column — it ends the scroll area there instead of floating over the words. */}
      {!atBottom ? (
        <div className="jump-band">
          <div className="jump-band-inner">
            <button type="button" className="jump-end" onClick={toBottom} title="맨 아래로">
              <Icon name="chevronDown" size={15} /> {running ? "새 응답 보기" : "맨 아래로"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
    </ConversationPictures.Provider>
  );
}
