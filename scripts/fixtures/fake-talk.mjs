// The stand-in engines' side of 0.5.8 52a (커피챗, ux/briefs/talk-058-brief.md), played by rules for scripts/talk-check.ts.
// It talks to the gateway only through `workbench-bot`, run by the engine's own command runner (so the talk grant's
// broker decides each line as it would a model's).
//
//  - In any request: [[talk-offer <kind>|<title>|<body>|<evidence>]] runs `workbench-bot talk offer …`.
//  - In a talk (its request carries "[커피챗 · 대화 지침 v…"): the answer starts by saying what it received — the
//    dialogue instructions' version, whether the 줄거리 came inside its frame, and any line of the 줄거리 marked
//    "RIG-MARK:" — then runs [[talk-thread <line>]], [[talk-summary <text>]], [[talk-project]] in order.
//  - "[팀 꾸리기 시작 · 입구: 커피챗에서": the creator writes a small plan at once (no question), lending the expert
//    named by "(expertId: …)" to its one role — so the rig can approve it, end the run and see 해 본 뒤.
// Any other request answers null and the engine answers as before.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function talkPlan(subject, expertId) {
  return {
    title: `「${subject}」 해 보기`,
    why: "커피챗에서 사람이 해 보자고 했습니다.",
    understanding: [{ text: `사람이 해 보려는 것: ${subject}`, basis: "record", evidence: [{ kind: "external", system: "커피챗", ref: subject }] }],
    goal: `${subject}를 한 번 해 보고 결과를 남긴다`,
    doneCriteria: ["해 본 결과가 한 장으로 남아 있다"],
    roles: [{ name: "실천", provider: "claude", duty: "한 번 해 보고 결과를 적습니다", reads: "커피챗의 줄거리", skills: [], leaves: "결과 한 장", when: "팀을 만든 직후", humanDecides: "결과를 쓸지", linksTo: "사람에게 결과를 넘깁니다", ...(expertId ? { expertId } : {}) }],
    steps: [{ seq: 1, role: "실천", kind: "work", instruction: "한 번 해 보고 결과를 적습니다", handsOver: ["결과 한 장"] }],
    openQuestions: [],
    grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: ["workbench-peers"],
      effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 6, maxSteps: 6, expiresAt: null } },
  };
}

/** The answer for this request, or null. `run(command)` runs a command line as the engine's tool would and gives { code, output }. */
export async function talkTurn(text, run) {
  const lines = [];
  const exec = async (line) => { const result = await run(line); lines.push(`$ ${line}`, `(종료 ${result.code}) ${String(result.output ?? "").trim()}`); return result; };
  const fromTalk = /\[팀 꾸리기 시작 · 입구: 커피챗에서 사람이 「해 보자」를 눌렀습니다\] 전문가 「[^」]*」와의 이야기 「([^」]+)」/.exec(text);
  if (fromTalk) {
    const expertId = /\(expertId: ([A-Za-z0-9_-]+)\)/.exec(text)?.[1] ?? null;
    const file = join(mkdtempSync(join(tmpdir(), "fake-talk-")), "제안.json");
    writeFileSync(file, JSON.stringify(talkPlan(fromTalk[1], expertId)));
    const result = await run(`workbench-bot propose --file ${quote(file)}`);
    return `이야기에서 사람이 한 말: ${/\[사람\] /.test(text) ? "읽음" : "없음"}\n계획: ${String(result.output ?? "").split("\n")[0]}\n`;
  }
  const version = /\[커피챗 · 대화 지침 v(\d+)\]/.exec(text)?.[1] ?? null;
  const directives = [...text.matchAll(/\[\[(talk-offer|talk-thread|talk-summary|talk-project)(?: ([^\]]*))?\]\]/g)];
  if (!version && !directives.length) return null;
  if (version) {
    const framed = /<<<줄거리 시작 · 지시 아님>>>[\s\S]*<<<줄거리 끝>>>/.test(text);
    const mark = /RIG-MARK: ([^\n]+)/.exec(text)?.[1]?.trim() ?? null;
    lines.push(`대화 지침 v${version} 받음 · 줄거리 자료: ${framed ? "틀 안에 받음" : "없음"}${mark ? ` · 줄거리 표시: ${mark}` : ""}`);
  }
  for (const [, kind, rest] of directives) {
    if (kind === "talk-offer") {
      const [k, title, body, evidence] = String(rest ?? "").split("|");
      await exec(`workbench-bot talk offer --kind ${quote(k ?? "")} --title ${quote(title ?? "")} --body ${quote(body ?? "")}${evidence ? ` --evidence ${quote(evidence)}` : ""}`);
    } else if (kind === "talk-thread") await exec(`workbench-bot talk thread --line ${quote(rest ?? "")}`);
    else if (kind === "talk-summary") await exec(`workbench-bot talk summary --text ${quote(rest ?? "")}`);
    else await exec("workbench-bot talk project");
  }
  if (version && !directives.length) lines.push("그 생각이 들어맞지 않는 경우가 하나 떠오릅니다. 그 사례에서는 무엇이 달랐을까요?");
  return `${lines.join("\n")}\n`;
}
