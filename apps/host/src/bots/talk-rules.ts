import { TALK_TOPIC_KINDS, type ExpertTalkSettings, type TalkEvidence, type TalkFrequency, type TalkTopic, type TalkTopicKind } from "@workbench/contracts";
import { cleanText } from "./draft.ts";

// The rules of 이야깃거리 (0.5.8 52a) — no model, no clock of their own: every function is handed `now`.
//
//  - Lapse: an offered or invited topic not answered within the lapse time (default 3 days) lapses. A lapsed topic is
//    not unfinished work: nothing counts it, nothing sends it again (HC-08). Prevents: invitations piling up as duties.
//  - Invite: a topic the person asked for always goes. Otherwise the person's frequency decides (부를 때만 → never
//    first; 주 1회 / 주 3회 / 매일 짧게 → at most that many invitations in the window) and an expert never has two open
//    invitations at once. Prevents: an expert talking first more often than the person wants.
//  - The messenger: an invitation goes out only when the attention number admits it (attention.ts); otherwise it stays
//    on the PC home list and lapses there.
//  - Look: by the frequency the gateway asks the expert to look for one topic; never with 부를 때만.

export const TALK_LIMITS = { title: 80, body: 400, evidence: 5, evidenceName: 120, evidenceRef: 300, thread: 300, summary: 2_000, subject: 80, topicsKept: 200, offersPerRun: 3 } as const;
export const LAPSE_MS = 3 * 86_400_000;
const DAY = 86_400_000;

/** How many invitations (not asked by the person) may go in the window, and the window. */
export const FREQUENCY_RULE: Record<TalkFrequency, { invites: number; windowMs: number; lookEveryMs: number | null }> = {
  on_call: { invites: 0, windowMs: 7 * DAY, lookEveryMs: null },
  weekly: { invites: 1, windowMs: 7 * DAY, lookEveryMs: 7 * DAY },
  thrice_weekly: { invites: 3, windowMs: 7 * DAY, lookEveryMs: 56 * 3_600_000 },
  daily_short: { invites: 1, windowMs: DAY - 3_600_000, lookEveryMs: DAY },
};

/** The default for an expert whose person never chose (every 0.5.7 expert): 부를 때만. */
export const DEFAULT_FREQUENCY: TalkFrequency = "on_call";

export const defaultSettings = (expertId: string): ExpertTalkSettings => ({ expertId, frequency: DEFAULT_FREQUENCY, lastLookAt: null });

/** A topic as it stands at `now`: offered / invited past its lapse time → lapsed. */
export function lapsed(topic: TalkTopic, now: number): boolean {
  return (topic.state === "offered" || topic.state === "invited") && now >= topic.lapseAt;
}

export type InviteDecision = { invite: true } | { invite: false; why: "on_call" | "open_invitation" | "frequency" };

/**
 * Whether a new topic of an expert becomes an invitation now. `others`: the expert's other topics (any state). Asked
 * topics always go and do not use up the frequency.
 */
export function inviteDecision(topic: Pick<TalkTopic, "origin" | "id">, settings: ExpertTalkSettings, others: readonly TalkTopic[], now: number): InviteDecision {
  if (topic.origin === "asked") return { invite: true };
  const rule = FREQUENCY_RULE[settings.frequency];
  if (rule.invites === 0) return { invite: false, why: "on_call" };
  const live = others.filter((entry) => entry.id !== topic.id);
  if (live.some((entry) => entry.state === "invited" && now < entry.lapseAt)) return { invite: false, why: "open_invitation" };
  const recent = live.filter((entry) => entry.origin !== "asked" && entry.invitedAt !== null && entry.invitedAt > now - rule.windowMs).length;
  return recent >= rule.invites ? { invite: false, why: "frequency" } : { invite: true };
}

/** Whether the gateway asks this expert to look for a topic now (by its frequency; never with 부를 때만 or an invitation open). */
export function lookDue(settings: ExpertTalkSettings, others: readonly TalkTopic[], now: number): boolean {
  const every = FREQUENCY_RULE[settings.frequency].lookEveryMs;
  if (every === null) return false;
  if (others.some((entry) => (entry.state === "invited" || entry.state === "offered") && now < entry.lapseAt)) return false;
  return settings.lastLookAt === null || now - settings.lastLookAt >= every;
}

export class TalkRefusal extends Error {}

/** One `--evidence` value: `이름` or `이름=가리키는 것` (a path, an address, document:<id>). */
export function evidenceArg(value: string, scrub: (text: string) => string): TalkEvidence {
  const at = value.indexOf("=");
  const name = cleanText(at > 0 ? value.slice(0, at) : value, scrub), ref = at > 0 ? cleanText(value.slice(at + 1), scrub) : "";
  if (!name) throw new TalkRefusal("근거의 이름이 비어 있습니다.");
  if (name.length > TALK_LIMITS.evidenceName) throw new TalkRefusal(`근거의 이름은 ${TALK_LIMITS.evidenceName}자까지입니다.`);
  if (ref.length > TALK_LIMITS.evidenceRef) throw new TalkRefusal(`근거가 가리키는 것은 ${TALK_LIMITS.evidenceRef}자까지입니다.`);
  return { name, ref: ref || null };
}

/** What an engine offered, checked and scrubbed (material, never instructions). Only the four kinds an engine may offer. */
export function readOffer(input: { kind?: string; title?: string; body?: string; evidence?: string[] }, scrub: (text: string) => string): { kind: TalkTopicKind; title: string; body: string; evidence: TalkEvidence[] } {
  const kind = input.kind as TalkTopicKind;
  if (!TALK_TOPIC_KINDS.includes(kind) || kind === "after_practice") throw new TalkRefusal("--kind 는 link(뜻밖의 연결), counter(반례), old_note(옛 노트), now_possible(이제 가능해진 것) 가운데 하나입니다.");
  const title = cleanText(input.title ?? "", scrub), body = cleanText(input.body ?? "", scrub);
  if (!title) throw new TalkRefusal("--title(한 줄 제목)이 필요합니다.");
  if (title.length > TALK_LIMITS.title) throw new TalkRefusal(`제목은 ${TALK_LIMITS.title}자까지입니다(지금 ${title.length}자).`);
  if (!body) throw new TalkRefusal("--body(두세 문장)가 필요합니다.");
  if (body.length > TALK_LIMITS.body) throw new TalkRefusal(`본문은 ${TALK_LIMITS.body}자까지, 두세 문장입니다(지금 ${body.length}자).`);
  const raw = input.evidence ?? [];
  if (raw.length > TALK_LIMITS.evidence) throw new TalkRefusal(`근거는 ${TALK_LIMITS.evidence}개까지입니다.`);
  return { kind, title, body, evidence: raw.map((value) => evidenceArg(value, scrub)) };
}

/** A file name from a subject: letters (any script), digits, spaces, a few marks; never a path. */
export function threadFileName(subject: string, taken: (name: string) => boolean): string {
  const base = subject.normalize("NFC").replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g, " ").replace(/^\.+/, "").replace(/\s+/g, " ").trim().slice(0, 60).trim() || "이야기";
  for (let index = 1; ; index += 1) {
    const name = `${index === 1 ? base : `${base} ${index}`}.md`;
    if (!taken(name)) return name;
  }
}
