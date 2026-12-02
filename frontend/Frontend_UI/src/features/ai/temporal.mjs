// 날짜·시각: AI가 근거 구절(evidence)과 뜻(when 구조)을 주면, 범위가 정해진 표현은 프로그램이 직접 읽어 대조한다.
// 의도 판단이 아니라 날짜·시각 구절 하나만 읽는다. 읽지 못하면 AI의 뜻을 쓰고, 원래 애매한 표현이면 되묻는다.
import { statedTimes } from '../../integration/recordEvidence.mjs';
import { dayOffset, taskDate } from './taskChatIntent.mjs';

const pad = n => String(n).padStart(2, '0');
const WEEKDAY = '월화수목금토일';
const WEEKS = { 이번: 0, 다음: 1, 다다음: 2 };
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const weekdayIndex = today => (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
const mondayOf = (today, weeks) => dayOffset(today, 7 * weeks - weekdayIndex(today));

/** 원래 하루로 정할 수 없는 표현: 프로그램도 AI도 정하지 않고 되묻는다 */
// 그냥 "다음 달", "다음 주 중"은 어느 날인지 정할 수 없다. 그냥 "다음 주(에)"는 그 주 전체(월~일)로 읽는다(readDateEvidence)
export const VAGUE_DATE = /쯤|무렵|초순|중순|하순|(?:달|월)\s*(?:초|말)|언젠가|나중에|조만간|^\s*(?:이번|다음|다다음)\s*(?:주\s*중에?|달\s*(?:에|중에?)?)\s*$/;
// 날짜 구절에 붙은 시각("12월 7일 오후 3시"): 날짜만 읽으려고 떼어 낸다. 시각은 readTimeEvidence가 따로 읽는다
const TIME_PART = /\s*(?:오전|새벽|아침|오후|낮|저녁|밤)?\s*(?:\d{1,2}\s*시(?:\s*반|\s*\d{1,2}\s*분)?|\d{1,2}:\d{2})\s*(?:에)?\s*$/u;

// ---- AI가 고른 뜻(when) 계산: 언어와 무관한 산술 ----
export function computeDate(spec, today) {
  if (!spec || typeof spec !== 'object') return null;
  if (int(spec.month, 1, 12) && int(spec.day, 1, 31)) {
    const y = int(spec.year, 1900, 2999) ? spec.year : Number(today.slice(0, 4));
    const d = dayOffset(`${y}-${pad(spec.month)}-${pad(spec.day)}`, 0);
    return d && !int(spec.year, 1900, 2999) && d < today ? dayOffset(`${y + 1}-${pad(spec.month)}-${pad(spec.day)}`, 0) : d;
  }
  const w = WEEKDAY.indexOf(spec.weekday);
  if (spec.weekday && w >= 0) {
    if (spec.week === null || spec.week === undefined) return dayOffset(today, ((w - weekdayIndex(today) + 7) % 7) || 7);
    return int(spec.week, -1, 52) ? dayOffset(today, 7 * spec.week - weekdayIndex(today) + w) : null;
  }
  return int(spec.offsetDays, -366, 3660) ? dayOffset(today, spec.offsetDays) : null;
}
export function computeWhen(when, today) {
  const date = computeDate(when?.start, today);
  if (!date) return null;
  const endDate = when.end ? computeDate(when.end, today) : int(when.durationDays, 2, 366) ? dayOffset(date, when.durationDays - 1) : null;
  if (when.end && !endDate) return null;
  return { date, endDate: endDate && endDate > date ? endDate : null, bad: !!endDate && endDate < date };
}

// ---- 근거 구절 직접 읽기 (대조용) ----
function oneDate(text, today, monthHint) {
  const t = text.trim().replace(/(?:에|까지|부터)$/u, '').trim();
  let m;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return dayOffset(t, 0);
  if ((m = /^(?:(\d{4})\s*년\s*)?(\d{1,2})\s*(?:월\s*|\/)(\d{1,2})\s*일?$/.exec(t)) || (monthHint && (m = /^()()(\d{1,2})\s*일$/.exec(t)))) {
    const month = m[2] || monthHint, year = Number(m[1] || today.slice(0, 4));
    const day = dayOffset(`${year}-${pad(month)}-${pad(m[3])}`, 0);
    return day && !m[1] && day < today ? dayOffset(`${year + 1}-${pad(month)}-${pad(m[3])}`, 0) : day;
  }
  return taskDate(t.replace(/^(이번|다음|다다음)\s*주\s*/, '$1 주 '), today);
}
/** 날짜 구절 → { date, endDate } | null(읽지 못함) */
export function readDateEvidence(expression, today) {
  const e = String(expression ?? '').normalize('NFC').trim().replace(/\s*(?:에|에는|로|으로)$/u, '').replace(TIME_PART, '').replace(/\s*하루\s*종일$/u, '');
  if (!e) return null;
  let m;
  if ((m = /^(이번|다음|다다음)\s*주\s*(?:전부|내내|동안|전체|매일|통째로|월요일부터\s*일요일까지)?$/.exec(e))) {
    const monday = mondayOf(today, WEEKS[m[1]]), date = m[1] === '이번' ? today : monday, endDate = dayOffset(monday, 6);
    return { date, endDate: endDate > date ? endDate : null };
  }
  if ((m = /^(?:(이번|다음|다다음)\s*)?주말$/.exec(e))) {
    const monday = mondayOf(today, WEEKS[m[1] ?? '이번']);
    return { date: dayOffset(monday, 5), endDate: dayOffset(monday, 6) };
  }
  if ((m = /^(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(?:한\s*달|전체|내내)(?:\s*동안)?$/.exec(e))) {
    const year = Number(m[1] || today.slice(0, 4)), last = new Date(Date.UTC(year, Number(m[2]), 0)).getUTCDate();
    return { date: `${year}-${pad(m[2])}-01`, endDate: `${year}-${pad(m[2])}-${pad(last)}` };
  }
  if ((m = /^(.+?)\s*부터\s*(\d+)\s*일\s*(?:간|동안)$/.exec(e))) {
    const date = oneDate(m[1], today);
    return date && Number(m[2]) >= 1 ? { date, endDate: Number(m[2]) > 1 ? dayOffset(date, Number(m[2]) - 1) : null } : null;
  }
  if ((m = /^(.+?)\s*부터\s*(.+?)\s*까지$/.exec(e))) {
    const date = oneDate(m[1], today);
    const month = /(\d{1,2})\s*월/.exec(m[1])?.[1] ?? date?.slice(5, 7);
    const week = /^(이번|다음|다다음)\s*주/.exec(m[1])?.[0];
    const endDate = oneDate((week && /^[월화수목금토일]요일$/.test(m[2].trim()) ? week + ' ' : '') + m[2], today, month);
    return date && endDate && endDate >= date ? { date, endDate: endDate > date ? endDate : null } : null;
  }
  const date = oneDate(e, today);
  return date ? { date, endDate: null } : null;
}

/** 시각 구절의 가능한 값. "3시"처럼 오전·오후가 없으면 앱 기존 규칙(1~7시는 오후)으로 하나를 고른다 */
export function readTimeEvidence(evidence) {
  const sets = statedTimes(String(evidence ?? ''));
  if (sets.length !== 1) return { time: null, candidates: sets.flat() };
  const values = sets[0];
  if (values.length === 1) return { time: values[0], candidates: values };
  const hour = Number(values[0].slice(0, 2));
  return { time: hour >= 1 && hour <= 7 ? values[1] : values[0], candidates: values };
}
