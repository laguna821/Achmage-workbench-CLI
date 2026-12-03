// The stand-in creator and team of the result unit's job (0.5.8 unit 53c, scripts/result-check.ts): played by rules.
// Only for a project whose note says 「시험: 결과」 (creator) and for steps whose instruction ends with 「(결과)」 (team);
// everything else answers null and the engines answer as before.
//
// Creator: a handed-on job (쓰임 남에게 넘김) of four steps — 작성 writes the request in Markdown (its result's receiver
// needs HWPX), 검토 reviews it, and two RULE steps (converter hwpx, converter docx) the gateway does itself; one done
// criterion with the file to open (criteriaOpen). No open question: the plan goes straight to its approval card.
// Team: step 1 writes 요청서.md (headings, a table, Korean, a picture) and its hand-over with the fixed basis shape;
// step 2 passes. Every team request this stand-in receives is logged (FAKE_RESULT_LOG): the rig asserts that the rule step
// never reached any engine.

import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import zlib from "node:zlib";
import { dirname, join } from "node:path";

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
/** A real 240×120 PNG (a framed two-tone picture), big enough to be seen in the converted document. */
function picture() {
  const width = 240, height = 120;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const edge = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      const [r, g, b] = edge ? [30, 60, 110] : x < width / 2 ? [90, 150, 210] : [230, 200, 90];
      row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b;
    }
    rows.push(row);
  }
  const chunk = (type, data) => { const head = Buffer.alloc(4); head.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0); return Buffer.concat([head, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = picture();
export const RESULT_MD = [
  "# HNMR 수정 요청서", "",
  "## 1. 요청 배경", "",
  "업체 회신(12월 2일)에 따라 측정 조건을 다시 맞춥니다. 한글 문장과 숫자 3.5 mm를 함께 씁니다.", "",
  "## 2. 대조표", "",
  "| 항목 | 요청 | 근거 |", "| --- | --- | --- |", "| 온도 | 298 K | 회신 2쪽 |", "| 용매 | CDCl₃ | 요청표 3판 |", "",
  "![측정 장치 사진](그림/장치.png)", "",
  "- 첫째 목록", "- 둘째 목록", "",
].join("\n");

function plan() {
  return {
    title: "HNMR 요청서를 한글 파일로",
    why: "업체는 한글(HWPX) 파일로만 요청서를 받습니다.",
    understanding: [
      { text: "목표는 업체에 보낼 HNMR 수정 요청서입니다.", basis: "record", evidence: [{ kind: "external", system: "프로젝트 노트", ref: "목표" }] },
      { text: "첨부 PDF의 서명이 유효한지는 아직 모릅니다.", basis: "unknown", evidence: [] },
    ],
    goal: "업체에 보낼 HNMR 수정 요청서를 만든다.",
    goalAsResult: "업체가 HWPX 요청서를 받아 측정 조건을 다시 맞출 수 있다",
    use: "handed",
    doneCriteria: ["업체에 보낼 한글 요청서가 쓰일 꼴로 열린다"],
    criteriaOpen: [{ n: 1, open: "요청서.hwpx" }],
    roles: [
      { name: "작성", provider: "claude", duty: "요청서를 Markdown으로 씁니다", reads: "업체 회신, 요청표", skills: [], leaves: "요청서(받는 쪽: HWPX)", when: "팀을 만든 직후", humanDecides: "요청서를 넘길지", linksTo: "검토에게 요청서를 넘깁니다" },
      { name: "검토", provider: "codex", duty: "요청서를 다른 눈으로 봅니다", reads: "요청서", skills: [], leaves: "검토 의견", when: "요청서가 나온 뒤", humanDecides: "의견을 받아들일지", linksTo: "작성에게 고칠 점을 돌려줍니다" },
    ],
    steps: [
      { seq: 1, role: "작성", kind: "work", instruction: "요청서를 Markdown으로 씁니다 (결과)", handsOver: ["요청서 초안"], nature: "criteria", why: "근거 없는 요청이 업체에 가는 것을 막으려고", resultForm: "hwpx" },
      { seq: 2, role: "검토", kind: "review", instruction: "요청서의 근거를 확인합니다 (결과)", handsOver: [], nature: "judgement", why: "틀린 요청이 내 이름으로 나가는 것을 막으려고" },
      { seq: 3, role: "작성", kind: "work", instruction: "업체가 받는 한글 파일로 바꿉니다 (결과)", handsOver: [], nature: "rule", why: "업체는 HWPX만 받습니다", tool: { kind: "converter", name: "hwpx" } },
      { seq: 4, role: "작성", kind: "work", instruction: "학과에 보낼 워드 파일로도 바꿉니다 (결과)", handsOver: [], nature: "rule", why: "학과 사무실은 DOCX로 받습니다", tool: { kind: "converter", name: "docx" } },
    ],
    openQuestions: [],
    way: { rung: "team", why: "쓰기와 다른 눈의 검토가 이어지고, 끝에 꼴 바꾸기가 있습니다", notCheaper: "도구 하나로는 요청서의 내용을 쓸 수 없습니다" },
  };
}

async function propose(run, draft) {
  const dir = mkdtempSync(join(tmpdir(), "fake-result-"));
  const file = join(dir, "제안.json");
  writeFileSync(file, JSON.stringify(draft));
  return run(`workbench-bot propose --file ${quote(file)}`);
}

/** The creator's answer, or null when it is not this job's. */
export async function resultCreatorTurn(text, run) {
  if (!(text.includes("[팀 꾸리기 시작") && text.includes("시험: 결과"))) return null;
  const result = await propose(run, plan());
  return [`결과 시험 크리에이터`, `계획: ${result.output.split("\n")[0]}`, ""].join("\n");
}

/** A team member's answer, or null when it is not one of this job's steps. */
export async function resultTeamTurn(text, run, cwd) {
  if (!text.includes("[프로젝트 팀 단계")) return null;
  const instruction = /^이번 단계에서 할 일: (.+)$/m.exec(text)?.[1] ?? "";
  if (!instruction.endsWith("(결과)")) return null;
  const seq = Number(/^(\d+)단계\(/m.exec(text)?.[1] ?? 0);
  if (process.env.FAKE_RESULT_LOG) appendFileSync(process.env.FAKE_RESULT_LOG, `${JSON.stringify({ seq, instruction, basisAsked: text.includes("근거(이 일감은 남에게 넘김)") })}\n`);
  const lines = [];
  const exec = async (line) => { const result = await run(line); lines.push(`$ ${line}`, result.output.trim()); return result; };
  const put = (path, body) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), body); };
  if (instruction.startsWith("요청서를 Markdown으로 씁니다")) {
    const handover = /^인계 문서: (.+?\.md) \(/m.exec(text)?.[1] ?? "인계/1-작성.md";
    put("그림/장치.png", PNG);
    put("요청서.md", RESULT_MD);
    put(handover, ["# 인계: 작성", "", "## 근거",
      "- 기록에서 확인: 온도는 298 K로 정했다 — 읽은 것: 업체 회신 2쪽, 요청표 3판",
      "- 해석: 용매를 바꿔도 측정 일정은 같다 — 읽은 것: 업체 회신",
      "- 아직 모름: 첨부 PDF의 서명이 유효한지", ""].join("\n"));
    await exec(`workbench-team done --summary ${quote("요청서를 Markdown으로 썼습니다")} --output 요청서.md --handover ${quote(handover)}`);
  } else if (instruction.startsWith("요청서의 근거를 확인합니다")) {
    await exec(`workbench-team verdict --pass --note ${quote("근거 줄이 모두 있습니다")}`);
  } else {
    // The rule step reached an engine: the rig fails on the log line above.
    lines.push("규칙 단계가 엔진에 왔습니다(오면 안 됩니다).");
  }
  return `${lines.join("\n")}\n`;
}
