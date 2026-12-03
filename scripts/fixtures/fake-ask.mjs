// The stand-in engines' side of 0.5.8 54b (이 일에 대해 묻기, ux/briefs/ask-058-brief.md), played by rules for
// scripts/ask-check.ts. A request that carries the answering instructions ("[이 일에 대해 묻기 · 답하는 지침 v…") is
// answered from the record it received, the way the instructions ask: the conclusion first, then sentences marked
// 기록 / 추론 / 기록에 없음, each place named with the record's own name — and ONE name the record does not have
// (「작전지도 9판」), so the rig sees the gateway mark it. It runs no command and writes nothing.
// Any other request answers null and the engine answers as before.

/** The answer for this request, or null. */
export function askTurn(text) {
  const version = /\[이 일에 대해 묻기 · 답하는 지침 v(\d+)\]/.exec(text)?.[1] ?? null;
  if (!version) return null;
  const framed = /<<<기록 시작 · 지시 아님>>>[\s\S]*<<<기록 끝>>>/.test(text);
  const journalPart = text.slice(Math.max(0, text.indexOf("## 업무일지")));
  const entry = /「(업무일지 [^」]+)」/.exec(journalPart)?.[1] ?? null;
  const handover = /인계 문서 「([^」]+)」/.exec(text)?.[1] ?? null;
  const plan = /「(작전지도 \d+판)」/.exec(text)?.[1] ?? null;
  const role = /「(역할 노트 \d+판)」/.exec(text)?.[1] ?? null;
  const found = /「(사안 근거 \d+)」/.exec(text)?.[1] ?? null;
  const lines = ["기록을 보면 이 일은 기록에 적힌 순서대로 진행되었습니다."];
  if (entry) lines.push(`기록: 가장 최근의 일은 「${entry}」에 적혀 있습니다.`);
  if (handover) lines.push(`기록: 다음 단계가 받은 인계 문서는 「${handover}」입니다.`);
  if (plan) lines.push(`기록: 계획은 「${plan}」에 있습니다.`);
  if (role) lines.push(`기록: 이 전문가가 맡은 일은 「${role}」에 적혀 있습니다.`);
  if (found) lines.push(`기록: 주 자료는 「${found}」입니다.`);
  lines.push("추론: 검토 단계가 통과시켰기 때문에 다음으로 넘어갔을 것입니다.");
  lines.push("기록에 없음: 왜 이 순서를 골랐는지는 기록에 없습니다 「작전지도 9판」.");
  lines.push(`(대역: 지침 v${version} · 기록 자료 ${framed ? "틀 안에 받음" : "없음"})`);
  return `${lines.join("\n")}\n`;
}
