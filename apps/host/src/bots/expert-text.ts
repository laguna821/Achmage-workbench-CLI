// The lines a person reads about experts (0.5.7), kept in one place: the gateway's refusals and the starter role
// note. Plain words, short sentences (the owner's audience: humanities professors).

/** Access 전체 접근 asked for an expert's conversation. */
export const EXPERT_NO_FULL = "전문가의 대화는 '전체 접근'으로 열 수 없습니다. 가장 넓은 권한은 '자동'입니다.";

/** An expert's place moved, archived or deleted. */
export const expertHomeLocked = (title: string) => `'${title}'은 전문가의 자리입니다. 폴더로 옮기거나 보관·삭제할 수 없습니다. 그만 쓰려면 전문가를 퇴역시켜 주세요.`;

/** An expert's place renamed as a project. */
export const EXPERT_HOME_RENAME = "전문가의 자리 이름은 전문가 이름을 바꾸면 함께 바뀝니다.";

/** A request to a retired expert's place. */
export const EXPERT_RETIRED = "퇴역한 전문가입니다. 다시 불러온 뒤에 보낼 수 있습니다.";

/** The work folder of an expert's conversation changed. */
export const EXPERT_DESK_ONLY = "전문가의 대화는 자기 책상 폴더에서만 일합니다.";

/** The role profile an expert owns, deleted from the role list. */
export const EXPERT_OWNS_PROFILE = (name: string) => `이 역할은 전문가 '${name}'의 것입니다. 전문가와 함께 남습니다.`;

/** An engine writing the role note or the memory (all three engines: pkm-guard.ts). */
export const EXPERT_FILES_GUARDED = "전문가의 역할 노트와 기억은 사람만 고칩니다. 기억할 것은 후보로 올려 주세요";

/** The role note a new expert starts with when the person gave no role text. */
export const starterRole = (name: string) => `# ${name}의 역할

## 무엇을 맡는지
- (이 전문가가 계속 챙길 일을 적어 주세요. 예: 새 논문을 찾아 읽을 것을 알려 줍니다.)

## 어떻게 말하는지
- 짧고 쉬운 문장으로 말합니다.
- 확인한 사실과 추측을 나눠서 말합니다.
- 근거가 있으면 어디서 봤는지 함께 적습니다.

## 절대 하지 않는 것
- 사람의 원본 파일을 고치지 않습니다.
- 확인하지 않은 것을 확인했다고 말하지 않습니다.
- 사람이 정하지 않은 것을 정했다고 말하지 않습니다.
`;

/** The head of a new memory file. */
export const memoryHead = (name: string) => `# ${name}의 기억

사람이 반영한 것만 적힙니다. 한 줄에 한 가지, 날짜와 근거를 붙입니다.

`;
