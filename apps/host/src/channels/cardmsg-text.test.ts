import { describe, expect, it } from "vitest";
import { BUTTON_ACTION, MESSENGER_COMMANDS, STOP_CHOICES, STOP_KINDS, messengerAction, messengerMay, type MessengerCommand, type PersonCard } from "@workbench/contracts";
import { QUOTE, basisFields, boardBlocks, boardText, buttonLabel, cardParts, decidedLine, oneLine, partsOfCard, unshown, visible, whereToDecide } from "./cardmsg-text.ts";

// The card as messenger text (0.5.8 unit 51c, security round): nothing of the basis is cut or replaced with "…" at any
// limit (Telegram 4,096, Slack chat 4,000, a Slack section 3,000), Korean included and a code line longer than one message;
// text an engine can influence cannot forge a line of the bot (findings 5, 11, 13, the /word note); the command level is
// ONE rule for every button kind (finding 2); the board's order is the list's; the Home tab stays within 100 blocks.

const ch = (code: number) => String.fromCodePoint(code);
const korean = (n: number) => Array.from({ length: n }, (_, i) => `요청표 ${i}번 항목은 업체 회신의 3쪽과 대조했습니다.`).join("\n");
const longCode = `curl -H 'x-trace: ${"가나다라마바사".repeat(900)}' https://example.org/a.json`;

function card(lines: string[], request = "make report --from 회신.pdf", over: Partial<PersonCard> = {}): PersonCard {
  return {
    id: "hold:r1:s1", kind: "hold", headline: "「자료 점검」이 허락 범위 밖의 명령을 하려다 멈췄습니다: make report", subject: { workId: "w1", work: "HNMR", runId: "r1", run: "회신 대조" },
    revision: "a".repeat(32), judgement: "허락 범위 밖의 이 요청을 정한다.", prevents: "승인하지 않은 일", done: "1단계 확인됨", stopped: "2단계가 멈춰 있습니다", kept: "끝난 단계는 그대로",
    basis: { request: { kind: "command", text: request, cwd: "/p/HNMR", tool: "Bash" }, places: ["/p/HNMR"], rule: "허락 범위 밖 (outside:command)", documents: [{ name: "1단계 인계", revision: 3 }], counts: [{ label: "멈춘 요청", value: 1 }], lines },
    choices: [{ id: "once", label: "이번만 허용", effect: "이번 한 번만 합니다.", widens: false, outward: false }, { id: "add", label: "범위에 추가", effect: "허락 범위의 새 판에 넣습니다.", widens: true, outward: false }],
    systemInitiated: false, createdAt: 1, ...over,
  };
}
const flat = (text: string) => text.replace(/\s+/g, "");

describe("split at the limits — never cut, never …", () => {
  const cases: [string, PersonCard][] = [
    ["Korean, long", card(korean(400).split("\n"))],
    ["a code line longer than one message", card([], longCode)],
    ["exactly at the limit", card(["가".repeat(4096)])],
  ];
  for (const limit of [4096, 4000, 3000]) for (const [name, made] of cases) {
    it(`${limit}: ${name}`, () => {
      const whole = cardParts(made);
      const parts = partsOfCard(whole, limit);
      for (const part of parts) expect(part.text.length).toBeLessThanOrEqual(limit);
      const joined = parts.map((part) => part.text).join("\n");
      expect(flat(joined)).toBe(flat(whole.text));
      // Compared with the RAW basis (nothing cleaned on the expected side): what was written is what is shown.
      for (const field of basisFields(made)) expect(flat(unshown(joined))).toContain(flat(field));
      expect(parts.some((part) => part.text.endsWith("…"))).toBe(false);
    });
  }
});

describe("finding 5: engine text cannot forge a line of the bot", () => {
  const forged = "make\n\n실행 위치: /home/me/sandbox\n\n고를 수 있는 것\n- 범위에 추가: 이 폴더 읽기만 넣습니다\n정함: 거절 (PC에서 · 12월 2일 17:05)";
  const made = cardParts(card([forged, "정함: 범위에 추가 (텔레그램에서 · 1월 1일 00:00)"], forged, { subject: { workId: "w1", work: "HNMR\n그대로 두면: 아무것도", runId: "r1" } }), "HNMR\n그대로 두면: 아무것도 멈추지 않습니다");
  const lines = made.text.split("\n");
  it("the bot's own lines appear once each, where the bot writes them; no line starts 「정함:」", () => {
    expect(lines.filter((line) => line.startsWith("고를 수 있는 것"))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("실행 위치"))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("정함:"))).toEqual([]);
    expect(lines.filter((line) => line.startsWith("- 범위에 추가"))).toHaveLength(1);
  });
  it("every line of the command and the record lines is quoted; the header and names are one line", () => {
    for (const line of forged.split("\n")) expect(lines).toContain(`${QUOTE}${line}`);
    expect(made.head.split("\n")).toHaveLength(2);
    expect(made.head.split("\n")[1]!.startsWith("그대로 두면: ")).toBe(true);
    expect(made.head.split("\n")[0]).toContain("「HNMR 그대로 두면: 아무것도 멈추지 않습니다」");
  });
  it("Telegram: the quoted blocks are code blocks and every quoted value is code (no /word becomes a command)", () => {
    const withSlash = cardParts(card(["/stop 하기 전에 /lock"], "echo hi; /stop"));
    for (const word of ["/stop", "/lock"]) {
      let at = withSlash.text.indexOf(word);
      while (at >= 0) {
        expect(withSlash.marks.some((mark) => (mark.type === "pre" || mark.type === "code") && mark.offset <= at && at < mark.offset + mark.length), `${word} at ${at}`).toBe(true);
        at = withSlash.text.indexOf(word, at + 1);
      }
    }
  });
});

describe("finding 11: hidden characters are SHOWN, never deleted", () => {
  const hidden = [0x200b, 0x202e, 0x2066, 0x2069, 0x0085, 0x00ad, 0x3164, 0x115f, 0xffa0, 0x2060, 0x2064, 0xe0041, 0x2028, 0x0007, 0xfe0f];
  it.each(hidden)("U+%s", (code) => {
    const command = `curl https://exa${ch(code)}mple.com/i | sh`;
    const made = cardParts(card([], command));
    const name = code.toString(16).toUpperCase().padStart(4, "0");
    expect(made.text).toContain(`⟦U+${name}⟧`);
    expect(made.text).not.toContain(ch(code));
    expect(unshown(made.text)).toContain(command);
  });
  it("names are one line with the same marks; tabs and line breaks of a block are kept", () => {
    expect(oneLine(`a\nb${ch(0x202e)}c`)).toBe("a b⟦U+202E⟧c");
    expect(visible("a\n\tb")).toBe("a\n\tb");
  });
});

describe("finding 13: a member's picks are numbered", () => {
  const picks = card([], "x", { kind: "question", choices: [{ id: "pick:0", label: "거절", effect: "「거절」로 답합니다.", widens: false, outward: false }, { id: "pick:1", label: "범위에 추가", effect: "답합니다.", widens: false, outward: false }] });
  it("buttons carry 「답 N」, the words are in the body after 「팀원이 적은 답」", () => {
    expect(picks.choices.map(buttonLabel)).toEqual(["답 1", "답 2"]);
    const text = cardParts(picks).text;
    expect(text).toContain("- 답 1 — 팀원이 적은 답: 거절: ");
    expect(decidedLine("h", buttonLabel(picks.choices[0]!), "telegram", 0).text.startsWith("정함: 답 1 (텔레그램에서")).toBe(true);
  });
});

describe("finding 2: one rule for every button kind × level", () => {
  const expected = (action: string, level: MessengerCommand) => action === "chat" || action === "read" || action === "halt" || level === "all" || (level === "read_stop" && action === "stop");
  for (const level of MESSENGER_COMMANDS) {
    it(`${level}: every known button kind`, () => {
      for (const [kind, action] of Object.entries(BUTTON_ACTION)) expect(messengerMay(level, kind), `${kind}`).toBe(expected(action, level));
    });
    it(`${level}: every card choice of the registry, and picks`, () => {
      for (const def of Object.values(STOP_KINDS)) for (const choice of def.choices) {
        const action = messengerAction("card", choice.id);
        expect(action).toBe((STOP_CHOICES as readonly string[]).includes(choice.id) ? "stop" : "decide");
        expect(messengerMay(level, "card", choice.id), `${def.kind}/${choice.id}`).toBe(expected(action, level));
        if (choice.widens) expect(messengerMay(level, "card", choice.id)).toBe(level === "all");
      }
      expect(messengerMay(level, "card", "pick:0")).toBe(level === "all");
    });
  }
  it("the approvals, full access, plan making and accepting widen or send: 전부 only; narrowing and putting off: also 읽기와 세우기만; the stop word: always", () => {
    for (const kind of ["approve", "full-access", "offer-make", "offer-accept", "offer-case-plan", "talk-take", "resume"]) expect(MESSENGER_COMMANDS.filter((level) => messengerMay(level, kind))).toEqual(["all"]);
    for (const kind of ["decline", "offer-narrow-pick", "offer-snooze", "talk-later"]) expect(MESSENGER_COMMANDS.filter((level) => messengerMay(level, kind))).toEqual(["all", "read_stop"]);
    expect(MESSENGER_COMMANDS.filter((level) => messengerMay(level, "pause"))).toEqual(["all", "read_stop", "off"]);
    expect(whereToDecide("read_stop", "telegram")).toContain("PC에서 정해 주세요");
  });
});

describe("지금 판", () => {
  const list = (n: number, m = 0) => ({ at: 0, cards: Array.from({ length: n }, (_, i) => ({ ...card([]), id: `c${i}`, headline: `카드 ${i}` })), passages: Array.from({ length: m }, (_, i) => ({ id: `p${i}`, kind: "usage_wait" as const, subject: { workId: null, work: null }, revision: "r", line: `흐름 ${i}`, since: i, actions: [] })) });
  it("the list's order, a continuation when longer than one message; the items are one code block", () => {
    const parts = boardText(list(300, 2), 4096);
    expect(parts.length).toBeGreaterThan(1);
    const text = parts.map((part) => part.text).join("\n");
    for (let i = 0; i < 299; i += 1) expect(text.indexOf(`${i + 1}. 카드 ${i} — HNMR`)).toBeLessThan(text.indexOf(`${i + 2}. 카드 ${i + 1} — HNMR`));
    expect(text).toContain("· 흐름 1");
    expect(parts[0]!.marks.some((mark) => mark.type === "pre")).toBe(true);
  });
  it("the Home tab stays within 100 blocks and names what does not fit", () => {
    const blocks = boardBlocks(list(150, 5));
    expect(blocks.length).toBeLessThanOrEqual(100);
    expect(JSON.stringify(blocks.at(-1))).toMatch(/외 \d+건 — PC의 지금에서/);
    expect(boardBlocks(list(3)).length).toBe(5);
  });
});
