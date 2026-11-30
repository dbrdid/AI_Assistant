// AI 도구 호출 검증: 문장 모양이 아니라 "이 값을 정할 근거와 권한이 있는가", "요청한 것이 빠지지 않았는가"를 본다.
// 값의 출처: 직접 입력(요청 원문에 있음) · 계산(날짜·시각 구절을 프로그램이 읽음) · 대상(현재 공간에 하나로 존재) · 생성 위임.
// 조회 결과(문서 본문 등)는 근거가 되지 않는다: 작업 의도와 값은 사용자 요청에서만 나온다(프롬프트 인젝션 방어).
// 반환: { ok: true, warnings } | { ok: false, code, recoverable, clarify }
//   recoverable: AI에 오류를 돌려 다시 고치게 할 수 있음. 아니면 사용자에게 되묻거나 막는다.
import { originalEvidence, statedTimes } from '../../integration/recordEvidence.mjs';
import { VAGUE_DATE, computeWhen, readDateEvidence, readTimeEvidence } from './temporal.mjs';

const WRITE_INTENT = /만들|추가|생성|등록|넣|잡|적어|써|작성|기록|바꿔|바꾸|변경|수정|고쳐|삭제|지워|지우|없애|빼|완료|끝냈|끝났|했어|다\s*했|체크|취소|미완료|옮겨|옮기|미뤄|당겨|열어|보여|설정|연결|즐겨찾기|이름/;
const NEGATED = /(?:하지|말고|지우지|추가하지|처리하지|만들지|삭제하지)\s*(?:마|말|않)|말고\s|그대로\s*둬/;
const DELEGATED = /정리해|요약해|작성해|만들어\s*서|써\s*서|자연스럽게|알아서|추천|채워|초안|계획\s*세워/;
const EN_NEGATED = /\b(?:don'?t|do not|never|stop|cancel that)\b/i;
const EN_QUESTION = /^\s*(?:what|when|where|which|who|why|how|is|are|was|were|do|does|did|have|has)\b/i;
const REFERS_BACK =/(?:^|\s)(?:그|이|저)(?:거|것|걸)|아까|방금/;
const DATED = ['create_item', 'reschedule_item'];

/**
 * 날짜·시각을 프로그램이 확정한다. 근거 구절을 직접 읽을 수 있으면 그 값이 AI의 뜻보다 우선한다(DATE_MISMATCH 자동 복구).
 * 반환: { call, fixes: ['DATE_MISMATCH', 'TIME_FILLED', ...] }
 */
export function normalizeToolArgs(call, today) {
  if (!DATED.includes(call.name)) return { call, fixes: [] };
  const a = { ...call.arguments }, fixes = [];
  if (a.when) {
    const read = readDateEvidence(a.when.evidence, today);
    const meant = computeWhen(a.when, today);
    const chosen = read ?? meant;
    if (read && meant && (read.date !== meant.date || (read.endDate ?? null) !== (meant.endDate ?? null))) fixes.push('DATE_MISMATCH');
    a.date = chosen?.date ?? null;
    a.endDate = call.name === 'create_item' ? chosen?.endDate ?? null : undefined;
    a.dateError = !chosen || !!meant?.bad && !read;
  }
  // 시각을 timeEvidence 대신 날짜 구절(또는 when 안)에만 넣은 경우: 그 구절의 시각이 하나면 그것을 근거로 쓴다
  if (!a.timeEvidence && !a.start) {
    const inWhen = typeof a.when?.timeEvidence === 'string' ? a.when.timeEvidence : a.when?.evidence;
    if (typeof inWhen === 'string' && statedTimes(inWhen).length === 1) a.timeEvidence = inWhen;
  }
  if (a.timeEvidence) {
    const { time, candidates } = readTimeEvidence(a.timeEvidence);
    // 오전·오후 없는 1~7시는 오후로 읽는다("3시 회의" → 15:00). 그 밖의 두 가지 읽기는 AI의 선택을 따른다.
    const afternoonDefault = candidates.length === 2 && time === candidates[1];
    if (time && a.start !== time && (afternoonDefault || !candidates.includes(a.start))) { if (a.start) fixes.push('TIME_MISMATCH'); else fixes.push('TIME_FILLED'); a.start = time; }
  }
  return { call: { ...call, arguments: a }, fixes };
}

export function validateToolCall(call, { request, memos = [], tasks = [], projects = [] }) {
  const a = call.arguments ?? {};
  const warnings = [];
  const fail = (code, clarify, recoverable = false) => ({ ok: false, code, recoverable, clarify });
  const said = value => !!originalEvidence(request, String(value ?? ''));
  const delegated = DELEGATED.test(request);
  const one = (rows, title, label) => {
    const found = rows.filter(row => row.title === title && !row.deletedAt);
    if (!said(title)) return REFERS_BACK.test(request) ? fail('TARGET_UNNAMED', `어느 ${label}인지 이름으로 알려 주세요.`)
      : fail('UNGROUNDED_VALUE', `요청에 없는 ${label}(${title})는 바꿀 수 없어요.`, true);
    if (found.length !== 1) return found.length ? fail('AMBIGUOUS_TARGET', `같은 이름의 ${label}이 여러 개예요. 하나를 골라 주세요.`)
      : fail('TARGET_NOT_FOUND', `‘${title}’ ${label}을 찾지 못했어요.`);
    return null;
  };

  // 의도: 변경은 사용자가 변경을 요청했을 때만 (질문·부정·문서 본문 지시로는 안 됨). "…할 일", "…일정"으로 끝나는 짧은 요청은 만들기.
  // 한국어가 아닌 요청은 AI가 변경 도구를 고른 판단을 따르고, 질문·부정만 막는다(대상·값은 아래 근거 검사가 막는다).
  const intent = /[가-힣]/.test(request)
    ? (WRITE_INTENT.test(request) || /(?:할\s*일|일정|문서)\s*[.!]?\s*$/.test(request)) && !NEGATED.test(request)
    : !EN_NEGATED.test(request) && !EN_QUESTION.test(request);
  if (!intent) return fail('NO_WRITE_INTENT', '변경을 요청한 것인지 확인해 주세요.');

  // 대상: 현재 공간에 이름 그대로 하나
  const items = kind => tasks.filter(t => !kind || t.kind === kind);
  const target = {
    rename_document: () => one(memos, a.document, '문서'), add_block: () => one(memos, a.document, '문서'), add_section: () => one(memos, a.document, '문서'),
    set_favorite: () => one(memos, a.document, '문서'),
    move_document: () => one(memos, a.document, '문서') || (a.parent ? one(memos, a.parent, '문서') : null),
    set_item_status: () => one(items(a.kind), a.title, '항목'), rename_item: () => one(items(a.kind), a.title, '항목'),
    reschedule_item: () => one(items(a.kind), a.title, '항목'), delete_item: () => one(items(a.kind), a.title, '항목'),
    set_priority: () => one(items('task'), a.title, '할 일'), set_alarm: () => one(items(a.kind), a.title, '항목'),
    set_project_status: () => one(projects, a.project, '프로젝트'),
    assign_project: () => one(items('task'), a.task, '할 일') || one(projects, a.project, '프로젝트'),
  }[call.name]?.();
  if (target) return target;

  // 직접 입력 값: 원문에 있어야 함. 글을 AI에게 맡긴 요청이면 생성 허용(카드에 표시)
  const given = { create_document: a.title, rename_document: a.title, add_block: a.text, create_item: a.title,
    rename_item: a.newTitle, create_project: a.title }[call.name];
  // 문단 추가: 문장마다 요청 근거가 있어야 한다(글을 맡긴 요청이면 AI가 만든 문장 허용)
  if (call.name === 'add_section') {
    if (!Array.isArray(a.items) || !a.items.length) return fail('INVALID_SCHEMA', '문단에 넣을 문장이 없어요.', true);
    const invented = a.items.filter(item => !said(item?.text));
    if (invented.length && !delegated) return fail('UNGROUNDED_VALUE', `요청에 없는 내용(${invented[0]?.text ?? ''})이에요. 정확한 값을 알려 주세요.`, true);
    if (invented.length) warnings.push('AI가 만든 내용이에요. 확인하고 승인해 주세요.');
  }
  if (given && !said(given)) {
    if (!delegated) return fail('UNGROUNDED_VALUE', `요청에 없는 이름이나 내용(${given})이에요. 정확한 값을 알려 주세요.`, true);
    warnings.push('AI가 만든 내용이에요. 확인하고 승인해 주세요.');
  }

  if (DATED.includes(call.name)) {
    // 날짜: 근거 구절이 요청에 있어야 하고, 원래 애매한 표현이면 정하지 않는다
    if (a.when) {
      if (!said(a.when.evidence)) return fail('UNGROUNDED_DATE', `요청에 없는 날짜 표현(${a.when.evidence ?? ''})이에요.`, true);
      if (VAGUE_DATE.test(a.when.evidence)) return fail('DATE_VAGUE', `‘${a.when.evidence}’는 날짜를 하나로 정할 수 없어요. 날짜를 알려 주세요.`);
      if (a.dateError) return fail('DATE_INVALID', '날짜를 계산할 수 없어요.', true);
    } else if (call.name === 'reschedule_item') return fail('DATE_MISSING', '바꿀 날짜를 알려 주세요.', true);
    else if (a.kind === 'event') return fail('DATE_MISSING', '일정 날짜를 알려 주세요.', true);
    // 시각: 지어낸 시각은 막고, 요청한 시각이 빠지면 누락으로 본다
    const stated = statedTimes(request).flat();
    if (a.start && a.timeEvidence && !said(a.timeEvidence)) return fail('UNGROUNDED_TIME', `요청에 없는 시각 표현(${a.timeEvidence})이에요.`, true);
    if (a.start && !stated.includes(a.start) && !request.includes(a.start) && !/정오|자정/.test(request)) return fail('UNGROUNDED_TIME', `요청에 없는 시각(${a.start})이에요.`, true);
    if (!a.start && stated.length && !/종일/.test(request)) return fail('TIME_MISSING', '요청에 시각이 있는데 start가 비었어요. timeEvidence에 시각 구절을 넣어 주세요.', true);
  }
  return { ok: true, warnings };
}
