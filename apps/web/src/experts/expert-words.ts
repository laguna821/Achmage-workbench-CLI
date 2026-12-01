import { type CaseSource, type EvidenceRef, type Expert, type MemoryCandidate, type MissionWake, type RequestActor, type Schedule, type ScheduleWhen, type Session, type Watch, type Work } from "@workbench/contracts";
import { rowState } from "../row-state.ts";
import { when } from "../team/team-words.ts";
import type { ExpertRow } from "./use-experts.ts";

// The plain sentences the expert screens say (plan § 2.2 words): never an id, a code or JSON.

export const AUTONOMY_WORD = { read_only: "읽고 알리기만(둘러보기)", draft: "책상에 초안까지", within_grant: "허락 범위 안에서" } as const;
export const WAKE_WORD: Record<MissionWake, string> = { schedule: "예약한 때", folder: "지켜보는 폴더가 바뀔 때", hub: "외부 사건이 올 때", asked: "부를 때" };
export const IMPACT_WORD = { low: "작음", medium: "중간", high: "큼" } as const;
export const MIN_IMPACT_WORD = { medium: "중간 이상", high: "큰 것만" } as const;

export function whenWords(value: ScheduleWhen): string {
  if (value.kind === "daily") return `매일 ${value.time}`;
  if (value.kind === "every") return value.hours === 24 ? "하루마다" : value.hours % 24 === 0 ? `${value.hours / 24}일마다` : `${value.hours}시간마다`;
  return `${when(value.at)} 한 번`;
}

/** When a mission wakes, in words: its schedules (on or off), then its other wakes. */
export function wakeLine(wakeOn: MissionWake[], schedules: Schedule[]): string {
  const parts = wakeOn.flatMap((wake) => {
    if (wake !== "schedule") return [WAKE_WORD[wake]];
    if (!schedules.length) return ["예약(아직 없음)"];
    return schedules.map((schedule) => `${whenWords(schedule.when)}${schedule.enabled ? "" : " (꺼짐)"}`);
  });
  return parts.join(", ") || "부를 때만";
}

export function watchWords(watch: Watch, works: Record<string, Work>): string {
  switch (watch.kind) {
    case "folder": return `폴더 ${watch.path.split(/[\\/]/).filter(Boolean).pop() ?? watch.path}`;
    case "url": { try { return `웹 ${new URL(watch.url).host}`; } catch { return "웹 주소"; } }
    case "project": return `프로젝트 「${works[watch.workId]?.title ?? "찾지 못한 프로젝트"}」`;
    case "engine_tool": return `엔진의 도구: ${watch.note}`;
  }
}

/** A case's source by the name a person knows (a file's name, a host), never a hash. */
export function sourceWords(source: CaseSource): string {
  switch (source.kind) {
    case "file": return source.ref.split(/[\\/]/).filter(Boolean).pop() ?? "파일";
    case "url": { try { return new URL(source.ref).host + new URL(source.ref).pathname.replace(/\/$/, ""); } catch { return "웹 주소"; } }
    case "document": return "문서";
    case "message": return `메시지 ${source.ref.slice(0, 40)}`;
    case "event": return `외부 사건 ${source.ref.slice(0, 40)}`;
  }
}

/** Where a memory candidate came from, as a name a person can open. */
export function candidateSource(candidate: MemoryCandidate, names: { session: (id: string) => Session | null; document: (id: string) => string | null }): string | null {
  const ref = candidate.evidence[0];
  if (!ref) return null;
  return evidenceName(ref, names);
}

export function evidenceName(ref: EvidenceRef, names: { session: (id: string) => Session | null; document: (id: string) => string | null }): string {
  switch (ref.kind) {
    case "item": return `대화 「${names.session(ref.sessionId)?.purpose ?? "지난 대화"}」`;
    case "document": return `문서 「${names.document(ref.artifactId) ?? "문서"}」${ref.revision ? ` ${ref.revision}판` : ""}`;
    case "file": return `파일 ${ref.path.split(/[\\/]/).pop() ?? ref.path}`;
    case "url": { try { return `웹 ${new URL(ref.url).host}`; } catch { return "웹 주소"; } }
    case "external": return `${ref.system} 기록`;
  }
}

/** What waits for the person in one row: memory candidates + open cases + proposals. */
export const needsOf = (row: Pick<ExpertRow, "candidates" | "cases" | "proposals">) => row.candidates + row.cases.length + row.proposals;

/** One of the expert's conversations (desk, missions' runs) works now. */
export const expertWorking = (expert: Expert, sessions: Record<string, Session>) =>
  Object.values(sessions).some((session) => session.workId === expert.homeWorkId && !session.archivedAt && rowState(session)?.id === "running");

/**
 * The sender line above a request an expert (or its mission) sent: 「이름」 전문가가 보냄 · 상시 임무. Null for other senders
 * (the shared actorLine says those).
 */
export function expertSenderLine(actor: RequestActor | null | undefined, name: string | null | undefined): string | null {
  if (actor?.kind !== "expert") return null;
  const who = name?.trim() ? `「${name.trim()}」 전문가가 보냄` : "전문가가 보냄";
  return actor.missionId ? `${who} · 상시 임무` : who;
}

/** What stays when the expert is retired / paused (said in the confirm). */
export const RETIRE_STAYS = "퇴역하면 상시 임무와 예약이 꺼지고 책상 대화는 읽기만 됩니다. 역할 노트, 기억, 지난 대화, 참여한 프로젝트의 기록은 그대로 남습니다. 나중에 「다시 부르기」로 되돌릴 수 있습니다(꺼진 예약은 직접 켭니다).";
export const PAUSE_STAYS = "일시 멈춤 동안에는 상시 임무가 깨어나지 않습니다. 책상 대화에서 말을 거는 것은 그대로 됩니다. 역할 노트와 기억은 그대로입니다.";
export const PC_ONLY = "이 일은 PC에서 합니다.";
