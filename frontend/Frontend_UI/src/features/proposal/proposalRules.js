// 받침이 있으면 '과', 없으면 '와'(리허설과, 회의와). 한글이 아니면 '와'
const withWa = title => { const code = String(title).trim().slice(-1).charCodeAt(0) - 0xac00; return `“${title}”${code >= 0 && code <= 11171 && code % 28 ? '과' : '와'}`; };

export function reviewReason(p, { findDuplicate, findOverlap }) {
  if (p.kind === 'memo') return null;
  // 할 일은 날짜 없이 저장할 수 있음. 일정이거나 시각이 있으면 날짜가 필요
  if (!p.date && (p.kind === 'event' || p.start)) return '날짜를 정해 주세요';
  try {
    const duplicate = findDuplicate(p);
    if (duplicate) return `이미 있는 ${withWa(duplicate.title)} 같아요`;
    const clash = p.start ? findOverlap(p) : null;
    if (clash) return `${withWa(clash.title)} 시간이 겹쳐요`;
  } catch {
    return '내용을 확인해 주세요';
  }
  return null;
}
