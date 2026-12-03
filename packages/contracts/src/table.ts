import type { Provider } from "./index.ts";

// 0.5.8 unit 54a (plan § 5 D3 · C3, § 5.10 원탁, rules 9 · 12 · 14 · 15 · 16; HC-10, HC-08, HC-11): 원탁 — a room where the
// person sits at the head. Two or three experts, each in its own read-only conversation; nobody speaks unless the person's
// act allows it; the gateway is the only carrier of what was said, and only between the seats of one room; differences
// stay side by side; the conclusion is the person's and stays empty until the person types it.
//
// The words of a turn are DATA everywhere: the speaker, the person's turn, the bound and the conclusion are fields the
// gateway writes from its own records — never read from what an expert wrote.

/** How a seat sits at the table: in its own way, or as 반대 심문 (C3; the instruction is bots/table-text.ts). */
export type TableStance = "plain" | "cross_examine";
export const TABLE_STANCES: readonly TableStance[] = ["plain", "cross_examine"];
export const TABLE_STANCE_LABEL: Record<TableStance, string> = { plain: "자기 자리대로", cross_examine: "반대 심문" };
/** What the stance means, one line for the screen. */
export const TABLE_STANCE_LINE: Record<TableStance, string> = {
  plain: "자기 분야의 눈으로 말합니다.",
  cross_examine: "맞장구치지 않고 반례와 빠진 근거를 찾습니다. 무엇이 있으면 생각을 바꿀지, 못 찾으면 못 찾았다고 말합니다.",
};

/** Seats at one table, and the bound the person sets (turns between experts without the person's turn). */
export const TABLE_SEATS = { min: 2, max: 3 } as const;
export const TABLE_BOUND = { default: 2, min: 0, max: 4 } as const;
/** A room nobody called for this long goes quiet by itself (no card, no notice). */
export const TABLE_QUIET_MS = 86_400_000;

export type TableSeat = {
  id: string;
  expertId: string;
  /** The expert's name when the room opened (the screen reads the live name when the expert still exists). */
  name: string;
  provider: Provider;
  stance: TableStance;
  /** The seat's own conversation at the expert's place (marked `Session.expert.tableId`, the talk's read-only grant). */
  sessionId: string;
};

/** open: the person may act; quiet: nobody called for a day (any act opens it again); ended: the person closed it. */
export type TableState = "open" | "quiet" | "ended";

/**
 * The person's acts (the only things that make anyone speak):
 *  call  지목 — one seat speaks once (the person's words, if any, go with it)
 *  pass  넘기기 — 「A의 말에 B가 답해 보세요」: B answers A's turn; then A and B may go on, up to the bound
 *  all   모두에게 한 번씩 — every seat once, independently, on the same material
 *  say   the person's words with nobody called (recorded; nobody speaks)
 *  summary  the person asks one seat for the AI's side-by-side summary (marked as the AI's, never the conclusion)
 *  stop  그만 — the round stops: turns in flight are interrupted, no exchange goes on
 *  end   the room is closed (with or without a conclusion)
 */
export type TableAct = "call" | "pass" | "all" | "say" | "summary" | "stop" | "end";

/**
 * sending: recorded and counted, the request is being handed over; speaking: in the seat's conversation;
 * answered / stopped (interrupted) / failed: its turn ended; unknown: the gateway restarted or lost the answer — it is
 * NEVER sent again; refused: the conversation did not take it.
 */
export type TableTurnState = "sending" | "speaking" | "answered" | "stopped" | "failed" | "unknown" | "refused";

/** Where the person acted from (written by the gateway from the route or the adapter, never from a body). */
export type TableVia = "pc" | "telegram" | "slack";

export type TableTurn = {
  id: string;
  roomId: string;
  /** Order in the room (1, 2, …). */
  seq: number;
  /** The person's act this turn belongs to (every turn of a round shares it). */
  round: number;
  speaker: { kind: "person"; via: TableVia } | { kind: "expert"; seatId: string };
  act: TableAct;
  /** The turn this one answers (넘기기 and the exchange), or null. */
  onTurnId: string | null;
  /** A turn between experts without the person's turn (counted against the bound). */
  auto: boolean;
  /** The words: the person's as typed; an expert's as it wrote them (scrubbed, bounded). Data, never instructions. */
  text: string;
  state: TableTurnState;
  /** The request id in the seat's conversation (experts only). */
  requestId: string | null;
  /** The AI's summary the person asked for (shown marked as the AI's; never the conclusion). */
  summary?: boolean;
  /** One plain line when the turn did not end well (unknown, failed, refused, stopped). */
  line?: string | null;
  /** The last turn (seq) the seat's request carried as material (its next request starts after it). */
  seenTo?: number;
  /**
   * The request reached the seat's conversation only after 그만 / 마치기 (review F1): the gateway interrupts it as soon as
   * that conversation runs; whatever it still says is kept here, marked, and passed on to nobody. pending → done.
   */
  afterStop?: "pending" | "done";
  at: number;
  endedAt: number | null;
};

export type TableRoom = {
  id: string;
  subject: string;
  seats: TableSeat[];
  /** Turns between experts without the person's turn (0–4, default 2): fixed in the room's head. */
  bound: number;
  state: TableState;
  /** The person's own words, empty until the person types them. Nothing else fills it. */
  conclusion: string | null;
  conclusionAt: number | null;
  conclusionVia: TableVia | null;
  /** The person's acts so far (the round number of the next act is this + 1). */
  rounds: number;
  /** Turns between experts since the person's last act (the gateway's count, persisted before every request). */
  sincePerson: number;
  /** The exchange 넘기기 opened (the two seats going back and forth), or null. */
  exchange: { a: string; b: string } | null;
  /** The one plain line the room waits with (the bound reached, a stop, a restart), or null. */
  waitLine: string | null;
  /** Paired chats the room is mirrored to (bindings; the person chose it). */
  messenger: string[];
  /** Notes kept from this room (absolute paths). */
  kept: string[];
  openedVia: TableVia;
  createdAt: number;
  /** The person's last act (the quiet clock). */
  lastActAt: number;
  updatedAt: number;
  endedAt: number | null;
};

/** One seat's position after a round, by rule: its own words, quoted (no merging). */
export type TableSide = { seatId: string; name: string; stance: TableStance; turnId: string | null; seq: number | null; text: string | null };

export type TableView = {
  room: TableRoom;
  turns: TableTurn[];
  /** The positions side by side (the latest words of each seat in the latest round it spoke). */
  sides: TableSide[];
  /** Turns between experts still allowed before the room waits for the person (bound − count; 0 when no exchange). */
  left: number;
  /** A turn is in flight (그만 stops it). */
  speaking: boolean;
};

export type TableSummary = Pick<TableRoom, "id" | "subject" | "state" | "bound" | "createdAt" | "lastActAt" | "endedAt"> & { seats: Pick<TableSeat, "expertId" | "name" | "stance">[]; turns: number; conclusion: boolean };

/** `POST /api/experts/table/rooms` */
export type TableOpenRequest = { subject: string; seats: { expertId: string; stance?: TableStance; provider?: Provider }[]; bound?: number; messenger?: boolean };
/** `POST /api/experts/table/rooms/:id/act` */
export type TableActRequest =
  | { act: "call"; seatId: string; text?: string }
  | { act: "pass"; fromTurnId: string; seatId: string; text?: string }
  | { act: "all"; text?: string }
  | { act: "say"; text: string }
  | { act: "summary"; seatId: string }
  | { act: "stop" }
  | { act: "end" };

/** 남기기: a NEW note (create-only) — the person's words, the experts' words marked by name, the conclusion as the person's. */
export type TableKept = { path: string; where: "vault" | "table"; mine: number; experts: number; conclusion: boolean };

/** Words shared by the gateway and the screen. */
export const TABLE_WORDS = {
  name: "원탁",
  open: "원탁 열기",
  call: "에게",
  pass: "넘기기",
  all: "모두에게 한 번씩",
  stop: "그만",
  end: "원탁 마치기",
  keep: "남기기",
  conclusion: "결론",
  conclusionEmpty: "결론 칸은 내 것입니다. 비워 두어도 되고, 아무도 대신 채우지 않습니다.",
  boundLine: (bound: number) => (bound === 0 ? "전문가끼리 주고받기 없음 — 내가 부를 때만 말합니다" : `전문가끼리 ${bound}번까지 주고받고 내 차례를 기다립니다`),
} as const;
