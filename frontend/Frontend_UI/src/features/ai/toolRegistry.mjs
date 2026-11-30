// AI가 쓰는 앱 도구 하나의 정의. 새 실행 경로를 만들지 않는다:
// - 조회(read)는 기존 executeChatReadTool(AI 제외·공간·삭제 거름)로 실행한다.
// - 변경(write)은 실행하지 않고 기존 승인 경로의 입력으로만 바꾼다: 명령 문자열(planCommand·planItemCommand·planProjectCommand)
//   또는 taskAction(buildTaskApprovalDraft). 사용자가 확인 카드에서 승인해야 실행된다.
import { executeChatReadTool } from '../../integration/chatReadTools.mjs';
import { screens } from '../stella/appCommands.mjs';
import { PROJECT_STATUSES } from '../stella/projectCommands.mjs';

const text = description => ({ type: 'string', description });
const maybe = (type, description) => ({ type: [type, 'null'], description });
const oneOf = (values, description) => ({ type: 'string', enum: values, description });
const day = description => maybe('string', description + ' YYYY-MM-DD, 없으면 null');
const KIND = oneOf(['task', 'event'], 'task = 할 일, event = 일정');
const ITEM = { task: '할 일', event: '일정' };
const DOC = text('대상 문서의 제목 (사용자가 말한 그대로)');
// 날짜의 뜻. 하나만 채우고 나머지는 null: 상대 일수 / 몇째 주의 요일 / 월·일
const DATE = { type: ['object', 'null'], additionalProperties: false, description: '날짜 하나의 뜻',
  required: ['offsetDays', 'week', 'weekday', 'month', 'day', 'year'], properties: {
    offsetDays: maybe('integer', '오늘 0, 내일 1, 모레 2'), week: maybe('integer', '이번 주 0, 다음 주 1, 다다음 주 2. 주 없이 요일만 말하면 null'),
    weekday: { type: ['string', 'null'], enum: ['월', '화', '수', '목', '금', '토', '일', null], description: '요일' },
    month: maybe('integer', '월'), day: maybe('integer', '일'), year: maybe('integer', '연도를 말했을 때만') } };
const WHEN = { type: ['object', 'null'], additionalProperties: false, description: '날짜를 말하지 않았으면 null',
  required: ['evidence', 'start', 'end', 'durationDays'], properties: {
    evidence: text('요청에 쓰인 날짜·기간 구절 그대로'), start: DATE, end: { ...DATE, description: '여러 날이면 마지막 날, 아니면 null' },
    durationDays: maybe('integer', '"3일간"처럼 기간 일수로 말했을 때만') } };

function tool(name, kind, description, properties, run) {
  // OpenAI strict 스키마: 모든 속성 필수, 값이 없으면 null
  return { name, kind, description, parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }, run };
}

export const TOOLS = [
  // ---- 조회: 승인 없이 기기에서 실행 ----
  tool('search_documents', 'read', '문서 제목과 본문에서 낱말로 찾는다', { terms: { type: 'array', items: { type: 'string' }, description: '찾을 낱말 1~8개' } },
    a => ({ name: 'search_documents', args: { terms: a.terms } })),
  tool('list_items', 'read', '기간·상태로 할 일 또는 일정 목록을 본다', { kind: KIND, from: day('시작일(포함)'), before: day('끝 다음 날(제외)'),
    status: oneOf(['any', 'open', 'done'], 'open = 안 끝남, done = 끝남') },
    a => ({ name: a.kind === 'event' ? 'list_events' : 'list_tasks',
      args: { kind: a.kind, from: a.from ?? undefined, before: a.before ?? undefined, status: { open: 'open', done: '완료' }[a.status] } })),
  tool('get_item', 'read', '제목으로 할 일 또는 일정 하나를 본다', { kind: KIND, title: text('항목 제목') },
    a => ({ name: 'get_task_item', args: { kind: a.kind, title: a.title } })),
  tool('get_project', 'read', '제목으로 프로젝트를 본다', { title: text('프로젝트 제목') }, a => ({ name: 'get_project', args: { title: a.title } })),
  tool('get_related', 'read', '프로젝트에 연결된 문서·할 일·일정·파일을 본다', { title: text('프로젝트 제목') },
    a => ({ name: 'get_related_entities', args: { title: a.title } })),
  tool('find_files', 'read', '이름으로 파일을 찾는다', { title: text('파일 이름') }, a => ({ name: 'find_files', args: { title: a.title } })),

  // ---- 변경 제안: 실행하지 않고 확인 카드로 ----
  tool('create_document', 'write', '새 문서를 만든다', { title: maybe('string', '문서 제목, 말하지 않았으면 null') },
    // "Test문서", "회의 준비 문서"의 '문서'는 종류를 가리키는 말이라 제목에서 뺀다
    a => ({ command: '문서 만들기: ' + (a.title?.trim().replace(/\s*(?:문서|페이지)$/u, '') || '제목 없는 문서') })),
  tool('rename_document', 'write', '문서 제목을 바꾼다', { document: DOC, title: text('새 제목') },
    a => ({ document: a.document, command: '문서 제목 변경: ' + a.title })),
  tool('add_block', 'write', '문서 끝에 블록을 추가한다', { document: DOC, type: oneOf(['문단', '제목', '목록', '체크'], '블록 종류'), text: text('블록 내용') },
    a => ({ document: a.document, command: `${a.type} 블록 추가: ${a.text}` })),
  tool('add_section', 'write', '문서 끝에 새 문단 블록을 만들고 그 안에 문장 블록들을 넣는다', { document: DOC,
    items: { type: 'array', description: '문단 안 문장 블록들(순서대로, 1~50개)', items: { type: 'object', additionalProperties: false, required: ['type', 'text'],
      properties: { type: oneOf(['문단', '제목', '목록', '체크'], '문장 블록 종류'), text: text('문장 내용') } } } },
    a => ({ document: a.document, command: '문단 추가: ' + JSON.stringify(a.items) })),
  tool('set_favorite', 'write', '문서를 즐겨찾기에 넣거나 뺀다', { document: DOC, on: { type: 'boolean', description: 'true = 추가' } },
    a => ({ document: a.document, command: a.on ? '즐겨찾기에 추가' : '즐겨찾기 해제' })),
  tool('move_document', 'write', '문서를 다른 문서 아래로 옮기거나 최상위로 옮긴다', { document: DOC, parent: maybe('string', '새 상위 문서 제목, 최상위면 null') },
    a => ({ document: a.document, command: a.parent ? '상위 문서 변경: ' + a.parent : '최상위로 이동' })),
  tool('create_item', 'write', '할 일 또는 일정을 만든다. 날짜는 직접 계산하지 말고 when에 뜻만 넣는다(앱이 계산)', {
    kind: KIND, title: text('제목 (날짜·시각·"일정" 같은 말은 빼고)'), when: WHEN,
    timeEvidence: maybe('string', '요청에 쓰인 이 작업의 시각 구절 그대로 (예: "오후 6시 반", "3시"). 오전·오후가 없어도 되묻지 말고 쓰인 그대로 넣는다(앱이 정함). 없으면 null'), start: maybe('string', '시작 시각 HH:MM 24시간, 없으면 null') },
    a => ({ taskAction: { action: 'create', kind: a.kind,
      fields: { kind: a.kind, title: a.title, date: a.date ?? null, ...(a.endDate && { endDate: a.endDate }), ...(a.start && { start: a.start }) } } })),
  tool('set_item_status', 'write', '할 일 또는 일정을 완료하거나 완료를 취소한다', { kind: maybe('string', 'task, event 또는 모르면 null'), title: text('항목 제목'), done: { type: 'boolean', description: 'true = 완료' } },
    a => ({ taskAction: { action: 'change', kind: ['task', 'event'].includes(a.kind) ? a.kind : null, title: a.title, fields: { status: a.done ? '완료' : '진행 전' } } })),
  tool('rename_item', 'write', '할 일 또는 일정 제목을 바꾼다', { kind: KIND, title: text('지금 제목'), newTitle: text('새 제목') },
    a => ({ command: `${ITEM[a.kind]} 이름 변경: ${a.title} / ${a.newTitle}` })),
  tool('reschedule_item', 'write', '할 일 또는 일정의 날짜·시각을 바꾼다. 새 날짜는 when에 뜻만 넣는다', { kind: KIND, title: text('항목 제목'),
    when: WHEN, timeEvidence: maybe('string', '요청에 쓰인 새 시각 구절 그대로. 오전·오후가 없어도 되묻지 말고 쓰인 그대로 넣는다(앱이 정함). 없으면 null'), start: maybe('string', '새 시각 HH:MM, 없으면 null') },
    a => ({ command: `${ITEM[a.kind]} 날짜 변경: ${a.title} / ${a.date}${a.start ? ' ' + a.start : ''}` })),
  tool('delete_item', 'write', '할 일 또는 일정을 삭제한다', { kind: KIND, title: text('항목 제목') },
    a => ({ command: `${ITEM[a.kind]} 삭제: ${a.title}` })),
  tool('set_priority', 'write', '할 일 우선순위를 바꾼다', { title: text('할 일 제목'), priority: oneOf(['낮음', '보통', '높음'], '우선순위') },
    a => ({ command: `할 일 우선순위 변경: ${a.title} / ${a.priority}` })),
  tool('set_alarm', 'write', '할 일 또는 일정 알림을 바꾼다', { kind: KIND, title: text('항목 제목'), alarm: oneOf(['없음', '정시', '10분 전', '1시간 전', '2시간 전', '하루 전'], '알림') },
    a => ({ command: `${ITEM[a.kind]} 알림 변경: ${a.title} / ${a.alarm}` })),
  tool('create_project', 'write', '프로젝트를 만든다', { title: text('프로젝트 제목') }, a => ({ command: '프로젝트 만들기: ' + a.title })),
  tool('set_project_status', 'write', '프로젝트 상태를 바꾼다', { project: text('프로젝트 제목'), status: oneOf(PROJECT_STATUSES, '상태') },
    a => ({ command: `프로젝트 상태 변경: ${a.project} / ${a.status}` })),
  tool('assign_project', 'write', '할 일을 프로젝트에 연결한다', { task: text('할 일 제목'), project: text('프로젝트 제목') },
    a => ({ command: `할 일 프로젝트 연결: ${a.task} / ${a.project}` })),
  // 도구 없이 끝낼 때의 응답 유형: 답변 / 필요한 정보 되묻기 / 지원하지 않는 요청
  tool('respond', 'final', '앱 작업 없이 사용자에게 답한다. 작업에 필요한 정보가 없으면 clarification으로 되묻는다(오전·오후처럼 앱이 정하는 값은 묻지 않는다)', {
    type: oneOf(['answer', 'clarification', 'unsupported'], 'answer = 답변, clarification = 작업에 필요한 정보 질문, unsupported = 앱이 할 수 없는 요청'),
    message: text('사용자에게 보여 줄 짧은 한국어 문장') }, a => ({ reply: { type: a.type, message: a.message } })),
  tool('open_screen', 'write', '앱 화면을 연다', { screen: oneOf(Object.keys(screens), '화면') }, a => ({ command: a.screen + ' 열어줘' })),
];

const byName = new Map(TOOLS.map(t => [t.name, t]));
export const isReadTool = name => byName.get(name)?.kind === 'read';

/** 공급자별 도구 목록: OpenAI Responses API와 Ollama /api/chat */
export const openAiTools = () => TOOLS.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: true }));
export const ollamaTools = () => TOOLS.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));

/**
 * 도구 호출 하나 → { read: 조회 결과 } | { proposal: 승인 경로 입력 } | { error }.
 * 값 검증(근거·날짜·대상)은 validator가 따로 한다. 여기서는 형태만 막는다.
 */
export function runTool(call, services) {
  const t = byName.get(call?.name);
  if (!t) return { error: '없는 도구: ' + call?.name };
  const args = { ...call.arguments };
  for (const key of t.parameters.required) {
    if (Object.hasOwn(args, key)) continue;
    // 일부 모델(Qwen 등)은 값이 없는 필드를 빼고 보낸다: null을 허용하는 필드만 null로 채운다
    if ([].concat(t.parameters.properties[key].type).includes('null')) args[key] = null;
    else return { error: `${t.name}: ${key} 없음` };
  }
  call = { ...call, arguments: args };
  const out = t.run(args);
  if (t.kind === 'final') return out;
  if (t.kind === 'write') return { proposal: out };
  const result = executeChatReadTool(out, services);
  return result ? { read: result } : { error: '조회할 수 없는 조건입니다.' };
}
