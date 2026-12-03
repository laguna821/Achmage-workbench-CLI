// The fixture Markdown of the result unit's tests and rig (0.5.8 53c): headings, a table, Korean, a picture, front matter.

/** The fixture Markdown: headings, a table, Korean, a picture — what a team hands in. */
export const REPORT_MD = [
  "---", "title: 수정 요청서", "---",
  "# HNMR 수정 요청서", "",
  "## 1. 요청 배경", "",
  "업체 회신(12월 2일)에 따라 측정 조건을 다시 맞춥니다. 한글 문장과 숫자 3.5 mm를 함께 씁니다.", "",
  "## 2. 대조표", "",
  "| 항목 | 요청 | 근거 |", "| --- | --- | --- |", "| 온도 | 298 K | 회신 2쪽 |", "| 용매 | CDCl₃ | 요청표 3판 |", "",
  "![측정 장치 사진](그림/장치.png)", "",
  "- 첫째 목록", "- 둘째 목록", "",
].join("\n");
