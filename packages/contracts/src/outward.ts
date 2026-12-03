// 초안은 AI, 보내는 것은 나 (0.5.8 unit 53b; plan ux/backlog-058.md § 5 C4, § 5.10 「초안 보내기」, rules 5, 6, 16; HC-07,
// HC-22, HC-23).
//
// What goes outside is written by a member as a DRAFT and read and sent BY THE PERSON, from their own mail program or
// messenger. Workbench never sends mail or posts anything: a member can only DRAFT (`workbench-team draft`), the person's
// card offers 「내가 보낸다」 (Workbench hands the draft over, ready: a `mailto:` link when it fits, the body to copy, the
// attachments), 「고쳐서 다시」 (one line back to the member: a new revision) or 「보내지 않기」. Then one quiet follow-up:
// 「보냈음」 / 「아직」 — nothing is recorded as sent until the person says so, and the journal then says "사람이 보냄".
// Under a grant, a member's own attempt at an outside effect (a mail program, `git push`, a send-type tool …) is never
// run, whatever the grant says: it is refused with a line that points to the draft (or asks for one).

/** What kind of thing goes out. */
export type OutwardKind = "mail" | "message" | "post" | "other";
export const OUTWARD_KINDS: OutwardKind[] = ["mail", "message", "post", "other"];
export const OUTWARD_KIND_LABEL: Record<OutwardKind, string> = { mail: "메일", message: "메시지", post: "게시", other: "그 밖" };

/** A file that goes with the draft: inside the project, hashed by the gateway when the draft was made. */
export type OutwardAttachment = {
  /** The file's name as the person reads it (the document's name when it is a project document). */
  name: string;
  /** Relative to the project folder. */
  path: string;
  sha256: string;
  bytes: number;
  /** The project document's revision (판) when the file is one; null otherwise. */
  revision: number | null;
  /**
   * Review F1 / F4: a plain line the card shows beside this file — it holds text that looks like a stored secret (then it
   * never goes to a messenger), or it is hard-linked under another name. Null: nothing to say.
   */
  warning?: string | null;
  /** Review F1: the file holds what looks like a stored secret — it is never uploaded to a messenger. */
  secret?: boolean;
};

/** Where a draft is: open (on the card), handed over (the person said 「내가 보낸다」), then sent / declined, or replaced. */
export type OutwardState = "open" | "handed" | "sent" | "declined" | "rewrite" | "superseded";

/** One revision of a member's draft. Everything in it is MATERIAL written by an engine (scrubbed, bounded, one-line names). */
export type OutwardDraft = {
  /** The draft (one per step and series; revisions keep the id). */
  id: string;
  revision: number;
  /** sha256 over what is sent (kind, to, subject, body, format, attachments' names and hashes, reply): decisions bind to it. */
  hash: string;
  runId: string;
  stepId: string;
  workId: string;
  /** The member's conversation that drafted it. */
  sessionId: string;
  /** Who made it, as the run names them. */
  madeBy: { role: string; seq: number };
  kind: OutwardKind;
  /** Recipients as the member wrote them (text; Workbench does not look them up). */
  to: string[];
  subject: string;
  body: string;
  format: "markdown" | "plain";
  attachments: OutwardAttachment[];
  /** The member expects an answer: after 「보냈음」 the step waits as 회신 대기. */
  reply: boolean;
  state: OutwardState;
  at: number;
  /** The person's decisions on this revision (place written by the gateway). */
  handed?: { place: string; at: number } | null;
  /** 「아직」 pressed this many times (each moves the follow-up card's revision; nothing else changes). */
  later?: number;
  /** Review F5: lines the card shows about the recipients (an address with non-ASCII letters, shown as punycode). */
  warnings?: string[];
};

/** What the person is handed for their own channel (PC: links and keys; messenger: the text and the files). */
export type OutwardHandoff = {
  draftId: string;
  revision: number;
  hash: string;
  kind: OutwardKind;
  /** A `mailto:` link when the draft is mail, every recipient looks like an address and the link stays short; else null. */
  mailto: string | null;
  /** The body to copy (exactly the draft's body). */
  body: string;
  /** Recipients and subject as one text block to copy beside the body. */
  head: string;
  /** The attachments by name, with the absolute path the PC reveals in the file manager. */
  files: { name: string; path: string; sha256: string; /** Review F1: shown beside the key (a stored secret inside). */ warning?: string | null }[];
};

/** Bounds (the gateway refuses beyond them; an engine's text is material, never instructions). */
export const OUTWARD_LIMITS = {
  recipients: 30, recipient: 200, subject: 300, body: 60_000, attachments: 10,
  attachmentBytes: 25 * 1024 * 1024, totalBytes: 50 * 1024 * 1024, requestBytes: 120 * 1024, mailtoLength: 1_800,
} as const;

/** The line a member (and the conversation) gets when it tries to send something itself under a grant. */
export const OUTWARD_DRAFT_FIRST = "바깥으로 보내는 일은 초안으로 올려 주세요: workbench-team draft --file <초안.json> (받는 사람 · 제목 · 본문 · 첨부). 보내는 것은 사람이 합니다.";
/** The same where a member already has a draft waiting on the person's card. */
export const outwardPointer = (subject: string) => `이 일은 「${subject}」 초안으로 사람의 카드에 올라와 있습니다. 바깥으로 보내는 것은 사람이 그 카드에서 읽고 직접 합니다. 직접 보내지 말고 기다리세요.`;
/** For a conversation that has no draft tool (an expert, a talk): it may not send, and cannot draft here. */
export const OUTWARD_NOT_HERE = "바깥으로 보내는 일은 하지 않습니다. 보낼 글이 필요하면 그 글을 대화에 적어 사람에게 보여 주세요. 보내는 것은 사람이 합니다.";

/** The routes (apps/host/src/bots/outward-http.ts): read-only for the hand-off; deciding goes through the cards' decide. */
export const OUTWARD_ROUTES = {
  handoff: "GET /api/bots/outward/:id/handoff?revision=<n>",
} as const;
