import { routeCommand } from '../stella/appCommands.mjs';
import { isItemCommand } from '../stella/itemCommands.mjs';
import { isProjectCommand } from '../stella/projectCommands.mjs';

const DOCUMENT = /^(?:(?:새\s*)?문서\s*(?:만들기|생성|추가)\s*[:：]|문서\s*제목\s*변경\s*[:：]|(?:상위 문서 변경|문서 연결(?: 해제)?)\s*[:：]|최상위로 이동$)/u;
const BLOCK = /^(?:\d+\s*번\s*블록|(?:문단|본문|제목|목록|체크|표)\s*블록\s*(?:추가|생성))/u;
const CREATE = /^(?:새\s*)?문서\s*(?:만들기|생성|추가)\s*[:：]/u;

export function planChatCommand(input, { memos, recentSources = [] }) {
  const text = input.trim();
  const named = /^["“](.+?)["”]\s*문서(?:에서|의|에)\s*(.+)$/u.exec(text);
  const commandText = named?.[2] ?? text;
  const routed = routeCommand(commandText);
  const blockType = /^(\d+)\s*번\s*블록(?:을|를)?\s*(문단|본문|제목|목록|체크)(?:\s*블록)?\s*(?:으)?로\s*(?:바꿔|변경해|전환해)(?:\s*(?:줘|주세요))?[.!?]?$/u.exec(commandText);
  // "회의록 문서 하나 만들어줘", "Test문서", "회의록이라는 문서", "새 문서 만들어줘"(제목 없음)
  const newDocument = !named && /^(?:(.+?)(?:\s*(?:이라는|라는))?\s*)?(?:새\s*)?문서(?:를|을)?\s*(?:(?:하나|한\s*개|좀|새로)\s*)*(?:만들어|생성해|작성해|추가해)\s*(?:줘|주세요)[.!?]?$/u.exec(commandText);
  if (newDocument && !routed.command && !blockType) {
    // "Test1 문서와 Test2 문서를" → 문서마다 확인 카드 (‘문서’를 되풀이하거나 쉼표로 나눈 경우만; "A와 B"는 한 제목일 수 있다)
    const titles = (newDocument[1] ?? '').split(/\s*문서\s*(?:와|과|하고|랑|이랑|및|,)\s*|\s*[,，]\s*/u)
      .map(title => title.trim().replace(/^새$/u, '') || '제목 없는 문서').slice(0, 5);
    // 요청 원문을 규칙으로 직접 읽은 결과라 모델 출력 검증(originalRequest)을 거치지 않는다
    const [first, ...rest] = titles.map(title => ({ command: `문서 만들기: ${title}`, originalRequest: `문서 만들기: ${title}` }));
    return { ...first, ...(rest.length && { rest }) };
  }
  const command = blockType ? `${blockType[1]}번 블록 종류 변경: ${blockType[2]}`
    : routed.command || commandText;
  if (!(DOCUMENT.test(command) || BLOCK.test(command) || isItemCommand(command) || isProjectCommand(command))) return null;
  if (CREATE.test(command)) return { command, originalRequest: commandText };
  const needsDocument = DOCUMENT.test(command) || BLOCK.test(command);
  if (!needsDocument) return { command, originalRequest: commandText };
  const key = (value = '') => String(value ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/gu, '');
  const selected = named ? memos.filter(memo => key(memo.title) === key(named[1]))
    : memos.filter(memo => recentSources.some(source => source.type === 'memo' && source.id === memo.id));
  if (selected.length !== 1) return { message: '수정할 문서를 하나 지정해 주세요. 예: “회의록” 문서에서 제목 블록 추가: 결정 사항' };
  return { command, originalRequest: commandText, memoId: selected[0].id, revision: selected[0].revision };
}
