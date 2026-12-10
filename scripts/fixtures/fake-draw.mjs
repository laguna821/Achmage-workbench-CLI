// The stand-in engines' "그림을 말로" (0.6.2 B3, ux/briefs/062-draw.md): what a model asked "… 개념도 그려 줘" does with
// `workbench-draw`, played by rules instead of a model, for the rig (scripts/imagegen-check.ts). Told about the tool (its
// instructions name workbench-draw), it runs `workbench-draw '<what to draw>' [--template 개념도] [--aspect 가로|세로]`,
// waits again with `workbench-draw wait <id>` while the answer says the picture is not done, and answers with the saved
// file's path; not told, it says it has no drawing tool. A request that names no picture (개념도, 그림, 삽화, 일러스트,
// 아이콘, 포스터) and "그려 줘" answers null and the engine answers as before ("도식 그려 줘" stays the Mermaid answer).

const ASK = /(개념도|그림|삽화|일러스트|아이콘|포스터)[^\n]*그려\s?(?:줘|주세요)/;
const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

/**
 * The answer for this request, or null when it is not such a request.
 * `run(command)` runs a command line as the engine's tool would and gives { code, output };
 * `told`: the instructions the engine was started with (whether it was told about the tool).
 */
export async function drawTurn(text, run, told) {
  if (!ASK.test(text) || text.startsWith("[Achmage Workbench · 그림]")) return null;
  if (typeof told !== "string" || !told.includes("workbench-draw")) return "그림 도구 안내: 없음\n이 대화에서는 그림을 그릴 도구가 없습니다.\n";
  // What to draw: the request without its "그려 줘" (a model would write it out from the conversation).
  const brief = text.replace(/\s*그려\s?(?:줘|주세요)[.!。]*/g, " ").replace(/\s+/g, " ").trim();
  const flags = [...(/개념도/.test(text) ? ["--template", "개념도"] : []), ...(/가로/.test(text) ? ["--aspect", "가로"] : /세로/.test(text) ? ["--aspect", "세로"] : [])];
  let result = await run(["workbench-draw", quote(brief), ...flags].join(" "));
  for (let round = 0; round < 5 && result.code === 0 && /workbench-draw wait (\S+)/.test(result.output); round += 1) {
    result = await run(`workbench-draw wait ${quote(/workbench-draw wait (\S+)/.exec(result.output)[1])}`);
  }
  const path = /^- (\/\S+\.(?:png|jpg|webp|gif))/m.exec(result.output)?.[1] ?? null;
  return `그림 도구 안내: 받음\n${result.code === 0 && path ? `그렸습니다: ${path}` : `그리지 못했습니다: ${result.output.trim().split("\n")[0]}`}\n`;
}
