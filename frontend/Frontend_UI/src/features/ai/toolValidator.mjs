// AI 도구 호출 검증: 문장 모양이 아니라 "이 값을 정할 근거와 권한이 있는가"를 본다.
// 값의 출처: 직접 입력(요청 원문에 있음) · 계산(날짜 표현으로 설명됨) · 대상(현재 공간에 하나로 존재) · 생성 위임(요청이 AI에게 글을 맡김).
// 조회 결과(문서 본문 등)는 근거가 되지 않는다: 작업 의도와 값은 사용자 요청에서만 나온다(프롬프트 인젝션 방어).
// 반환: { ok: true, warnings } | { ok: false, clarify }. 마지막 안전장치는 여전히 사용자 승인 카드다.
import { originalEvidence, statedTimes } from '../../integration/recordEvidence.mjs';
import { dayOffset } from './taskChatIntent.mjs';

const WRITE_INTENT = /만들|추가|생성|등록|넣|잡|적어|써|작성|기록|바꿔|바꾸|변경|수정|고쳐|삭제|지워|지우|없애|빼|완료|끝냈|끝났|했어|다\s*했|체크|취소|미완료|옮겨|옮기|미뤄|당겨|열어|보여|설정|연결|즐겨찾기|이름/;
const NEGATED = /(?:하지|말고|지우지|추가하지|처리하지|만들지|삭제하지)\s*(?:마|말|않)|말고\s|그대로\s*둬/;
const DELEGATED = /정리해|요약해|작성해|만들어\s*서|써\s*서|자연스럽게|알아서|추천|채워|초안|계획\s*세워/;
const REFERS_BACK = /(?:^|\s)(?:그|이|저)(?:거|것|걸)|아까|방금/;
const pad = n => String(n).padStart(2, '0');

// ---- 날짜: AI가 뜻을 구조(when)로 고르고, 프로그램은 언어와 무관한 계산만 한다 ----
// when = { evidence: 요청의 날짜 구절 그대로, start: 날짜, end: 날짜|null, durationDays: 정수|null }
// 날짜 = { offsetDays } | { week, weekday } | { month, day, year? }  (week: 0 이번 주, 1 다음 주, null = 다가오는 그 요일)
const WEEKDAY = '월화수목금토일';
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
export function computeDate(spec, today) {
  if (!spec || typeof spec !== 'object') return null;
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
  if (int(spec.month, 1, 12) && int(spec.day, 1, 31)) {
    const y = int(spec.year, 1900, 2999) ? spec.year : Number(today.slice(0, 4));
    const d = dayOffset(`${y}-${pad(spec.month)}-${pad(spec.day)}`, 0);
    return d && !int(spec.year, 1900, 2999) && d < today ? dayOffset(`${y + 1}-${pad(spec.month)}-${pad(spec.day)}`, 0) : d;
  }
  const w = WEEKDAY.indexOf(spec.weekday);
  if (spec.weekday && w >= 0) {
    if (spec.week === null || spec.week === undefined) return dayOffset(today, ((w - dow + 7) % 7) || 7);
    return int(spec.week, -1, 52) ? dayOffset(today, 7 * spec.week - dow + w) : null;
  }
  return int(spec.offsetDays, -366, 3660) ? dayOffset(today, spec.offsetDays) : null;
}
/** when → { date, endDate } 또는 null(계산할 수 없음) */
export function computeWhen(when, today) {
  const date = computeDate(when?.start, today);
  if (!date) return null;
  const endDate = when.end ? computeDate(when.end, today) : int(when.durationDays, 2, 366) ? dayOffset(date, when.durationDays - 1) : null;
  if (when.end && !endDate) return null;
  return { date, endDate: endDate && endDate > date ? endDate : null, bad: !!endDate && endDate < date };
}

/** when을 계산해 date·endDate를 채운다 (create_item·reschedule_item) */
export function normalizeToolArgs(call, today) {
  if (!['create_item', 'reschedule_item'].includes(call.name) || !call.arguments?.when) return { call, resolved: false };
  const r = computeWhen(call.arguments.when, today);
  const a = { ...call.arguments, date: r?.date ?? null, endDate: r?.endDate ?? null, dateError: !r || r.bad };
  return { call: { ...call, arguments: a }, resolved: true };
}

export function validateToolCall(call, { request, today, memos = [], tasks = [], projects = [] }) {
  const a = call.arguments ?? {};
  const warnings = [];
  const ask = clarify => ({ ok: false, clarify });
  const said = value => !!originalEvidence(request, String(value ?? ''));
  const delegated = DELEGATED.test(request);
  const one = (rows, title, label) => {
    const found = rows.filter(row => row.title === title && !row.deletedAt);
    if (!said(title)) return REFERS_BACK.test(request) ? `어느 ${label}인지 이름으로 알려 주세요.` : `요청에 없는 ${label}(${title})는 바꿀 수 없어요.`;
    if (found.length !== 1) return found.length ? `같은 이름의 ${label}이 여러 개예요. 하나를 골라 주세요.` : `‘${title}’ ${label}을 찾지 못했어요.`;
    return '';
  };

  // 의도: 변경은 사용자가 변경을 요청했을 때만 (질문·부정·문서 본문 지시로는 안 됨)
  // "…할 일", "…일정"처럼 동사 없이 끝나는 짧은 요청도 만들기 요청으로 본다. "만들어줄래?"는 요청이다.
  const intent = WRITE_INTENT.test(request) || /(?:할\s*일|일정|문서)\s*[.!]?\s*$/.test(request);
  if (!intent || NEGATED.test(request)) return ask('변경을 요청한 것인지 확인해 주세요.');

  // 대상: 현재 공간에 이름 그대로 하나
  const items = kind => tasks.filter(t => !kind || t.kind === kind);
  const target = {
    rename_document: () => one(memos, a.document, '문서'), add_block: () => one(memos, a.document, '문서'),
    set_favorite: () => one(memos, a.document, '문서'),
    move_document: () => one(memos, a.document, '문서') || (a.parent ? one(memos, a.parent, '문서') : ''),
    set_item_status: () => one(items(a.kind), a.title, '항목'), rename_item: () => one(items(a.kind), a.title, '항목'),
    reschedule_item: () => one(items(a.kind), a.title, '항목'), delete_item: () => one(items(a.kind), a.title, '항목'),
    set_priority: () => one(items('task'), a.title, '할 일'), set_alarm: () => one(items(a.kind), a.title, '항목'),
    set_project_status: () => one(projects, a.project, '프로젝트'),
    assign_project: () => one(items('task'), a.task, '할 일') || one(projects, a.project, '프로젝트'),
  }[call.name]?.();
  if (target) return ask(target);

  // 직접 입력 값: 원문에 있어야 함. 글을 AI에게 맡긴 요청이면 생성 허용(카드에 표시)
  const given = { create_document: a.title, rename_document: a.title, add_block: a.text, create_item: a.title,
    rename_item: a.newTitle, create_project: a.title }[call.name];
  if (given && !said(given)) {
    if (!delegated) return ask(`요청에 없는 이름이나 내용(${given})이에요. 정확한 값을 알려 주세요.`);
    warnings.push('AI가 만든 내용이에요. 확인하고 승인해 주세요.');
  }

  // 날짜: AI가 고른 근거 구절이 요청에 있고 계산이 되어야 함. 시각은 요청에 있는 시각이어야 함
  if (['create_item', 'reschedule_item'].includes(call.name)) {
    if (a.when) {
      if (!said(a.when.evidence)) return ask(`요청에 없는 날짜 표현(${a.when.evidence ?? ''})이에요. 날짜를 다시 알려 주세요.`);
      if (a.dateError) return ask('날짜를 계산할 수 없어요. 날짜를 다시 알려 주세요.');
    } else if (call.name === 'reschedule_item' || a.kind === 'event') return ask(call.name === 'reschedule_item' ? '바꿀 날짜를 알려 주세요.' : '일정 날짜를 알려 주세요.');
    const times = new Set(statedTimes(request).flat());
    if (a.start && !times.has(a.start) && !request.includes(a.start) && !/정오|자정/.test(request)) return ask(`요청에 없는 시각(${a.start})이에요. 시각을 다시 알려 주세요.`);
  }
  return { ok: true, warnings };
}
