// AI 도구 호출 검증: 문장 모양이 아니라 "이 값을 정할 근거와 권한이 있는가"를 본다.
// 값의 출처: 직접 입력(요청 원문에 있음) · 계산(날짜 표현으로 설명됨) · 대상(현재 공간에 하나로 존재) · 생성 위임(요청이 AI에게 글을 맡김).
// 조회 결과(문서 본문 등)는 근거가 되지 않는다: 작업 의도와 값은 사용자 요청에서만 나온다(프롬프트 인젝션 방어).
// 반환: { ok: true, warnings } | { ok: false, clarify }. 마지막 안전장치는 여전히 사용자 승인 카드다.
import { originalEvidence, statedTimes } from '../../integration/recordEvidence.mjs';
import { dayOffset, taskDate } from './taskChatIntent.mjs';

const WRITE_INTENT = /만들|추가|생성|등록|넣|잡|적어|써|작성|기록|바꿔|바꾸|변경|수정|고쳐|삭제|지워|지우|없애|빼|완료|끝냈|끝났|했어|다\s*했|체크|취소|미완료|옮겨|옮기|미뤄|당겨|열어|보여|설정|연결|즐겨찾기|이름/;
const NEGATED = /(?:하지|말고|지우지|추가하지|처리하지|만들지|삭제하지)\s*(?:마|말|않)|말고\s|그대로\s*둬/;
const DELEGATED = /정리해|요약해|작성해|만들어\s*서|써\s*서|자연스럽게|알아서|추천|채워|초안|계획\s*세워/;
const PERIOD = /주말|한\s*달|\d+\s*일\s*간|동안|내내|전부|부터|까지|매일|하루\s*종일/;
const REFERS_BACK = /(?:^|\s)(?:그|이|저)(?:거|것|걸)|아까|방금/;
const pad = n => String(n).padStart(2, '0');

/** 요청의 날짜 표현으로 설명되는 날짜들 (연도 생략 날짜는 올해와 내년 둘 다) */
export function statedDates(request, today) {
  const dates = new Set();
  const add = d => d && dates.add(d);
  const year = Number(today.slice(0, 4));
  for (const m of request.matchAll(/\d{4}-\d{2}-\d{2}/g)) add(dayOffset(m[0], 0));
  for (const m of request.matchAll(/(?:(\d{4})\s*년\s*)?(\d{1,2})\s*(?:월\s*|\/)(\d{1,2})\s*일?/g)) {
    for (const y of m[1] ? [Number(m[1])] : [year, year + 1]) add(dayOffset(`${y}-${pad(m[2])}-${pad(m[3])}`, 0));
  }
  for (const m of request.matchAll(/(?:(이번|다음|다다음)\s*주\s*)?([월화수목금토일])요일/g)) add(taskDate(`${m[1] ? m[1] + ' 주 ' : ''}${m[2]}요일`, today));
  for (const m of request.matchAll(/오늘|내일|모레|글피|어제/g)) add(taskDate(m[0], today));
  // "다음 주 전부" 같은 한 주: 그 주 월~일 (이번 주는 오늘부터)
  for (const m of request.matchAll(/(이번|다음|다다음)\s*주/g)) {
    const weeks = { 이번: 0, 다음: 1, 다다음: 2 }[m[1]];
    const monday = dayOffset(today, 7 * weeks - (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7);
    for (let i = 0; i < 7; i++) add(dayOffset(monday, i));
  }
  return dates;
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
  if (!WRITE_INTENT.test(request) || NEGATED.test(request) || /[?？]\s*$/.test(request)) return ask('변경을 요청한 것인지 확인해 주세요.');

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

  // 계산 값: 날짜는 요청의 날짜 표현으로, 시각은 요청의 시각으로 설명돼야 함
  if (['create_item', 'reschedule_item'].includes(call.name)) {
    const dates = statedDates(request, today);
    const period = PERIOD.test(request);
    for (const d of [a.date, a.endDate].filter(Boolean)) {
      if (dates.has(d)) continue;
      if (period && (dates.size || /주말|한\s*달|\d+\s*일\s*간/.test(request))) { warnings.push(`날짜(${d})를 확인해 주세요.`); continue; }
      if (call.name === 'create_item' && a.kind === 'task' && d === today && !dates.size) continue; // 날짜를 말하지 않은 할 일은 오늘(앱 기본값)
      return ask(dates.size || period ? `요청의 날짜와 맞지 않아요(${d}). 날짜를 다시 알려 주세요.` : '날짜를 알려 주세요.');
    }
    if (call.name === 'create_item' && a.kind === 'event' && !a.date) return ask('일정 날짜를 알려 주세요.');
    if (a.endDate && a.endDate <= a.date) return ask('끝 날짜는 시작 날짜보다 뒤여야 해요.');
    const times = new Set(statedTimes(request).flat());
    if (a.start && !times.has(a.start) && !/정오|자정/.test(request)) return ask(`요청에 없는 시각(${a.start})이에요. 시각을 다시 알려 주세요.`);
  }
  return { ok: true, warnings };
}
