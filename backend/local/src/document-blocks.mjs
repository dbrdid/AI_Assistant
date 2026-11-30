export const MAX_BLOCKS = 1000;
export function tableRows(rows = [['', ''], ['', '']]) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50 || !Array.isArray(rows[0]) || rows[0].length < 1 || rows[0].length > 20) throw new Error('표는 1~50행, 1~20열로 작성해 주세요.');
  const columns = rows[0].length;
  return rows.map(row => {
    if (!Array.isArray(row) || row.length !== columns || row.some(cell => typeof cell !== 'string' || cell.length > 10000)) throw new Error('표의 셀 내용이 올바르지 않습니다.');
    return [...row];
  });
}
export function insertBlock(blocks, afterId, block, first = false) {
  if (blocks.length >= MAX_BLOCKS) throw new Error('블록은 1,000개까지 추가할 수 있습니다.');
  if (first) return [block, ...blocks];
  const index = afterId == null ? blocks.length - 1 : blocks.findIndex(item => item.id === afterId);
  if (index < 0 && blocks.length) throw new Error('삽입할 위치가 없습니다.');
  return [...blocks.slice(0, index + 1), block, ...blocks.slice(index + 1)];
}
export function moveBlock(blocks, id, beforeId) {
  if (id === beforeId) return blocks;
  const block = blocks.find(item => item.id === id);
  if (!block || (beforeId != null && !blocks.some(item => item.id === beforeId))) throw new Error('이동할 블록이 없습니다.');
  const result = blocks.filter(item => item.id !== id);
  const index = beforeId == null ? result.length : result.findIndex(item => item.id === beforeId);
  result.splice(index, 0, block);
  return result;
}
// 입력 한 번으로 늘어난 줄바꿈 중 블록 경계가 될 곳. Enter(줄바꿈 한 글자)는 그 자리에서만 나누고,
// 붙여넣기는 빈 줄로 나뉜 문단마다 나누며 문단 안 줄바꿈은 블록 안에 둔다 (문장마다 블록이 생기지 않게). 나눌 곳이 없으면 null.
export function blockBreaks(before, after) {
  const prev = String(before).replace(/\r\n/g, '\n'), next = String(after).replace(/\r\n/g, '\n');
  if ((next.match(/\n/g)?.length ?? 0) <= (prev.match(/\n/g)?.length ?? 0)) return null;
  if (next.length === prev.length + 1) {
    let i = 0;
    while (i < prev.length && prev[i] === next[i]) i++;
    while (i > 0 && next[i - 1] === '\n') i--;
    if (next[i] === '\n') return [next.slice(0, i), next.slice(i + 1)];
  }
  const parts = next.split(/\n[ \t]*\n\s*/);
  return parts.length > 1 ? parts : null;
}

export function splitBlock(blocks, id, text, newId, parts) {
  const index = blocks.findIndex(item => item.id === id), current = blocks[index];
  if (!current || current.type === 'table') throw new Error('분할할 텍스트 블록이 없습니다.');
  const lines = parts ?? text.replace(/\r\n/g, '\n').split('\n');
  if (blocks.length + lines.length - 1 > MAX_BLOCKS) throw new Error('블록은 1,000개까지 추가할 수 있습니다.');
  const replacement = lines.map((line, offset) => ({ ...current, id: offset ? newId() : current.id, text: line, type: offset && current.type === 'heading' ? 'paragraph' : current.type, checked: offset ? false : current.checked }));
  return [...blocks.slice(0, index), ...replacement, ...blocks.slice(index + 1)];
}

// ---- 문단 블록(같은 groupId를 가진 연속 블록) 연산. 편집 화면과 AI가 같이 쓴다. groupId가 없는 블록은 혼자 하나의 문단이다.
const sameGroup = (a, b) => Boolean(a?.groupId) && a.groupId === b?.groupId;
/** 블록이 속한 문단의 [시작, 끝) 범위 */
export function sectionRange(blocks, id) {
  let start = blocks.findIndex(item => item.id === id);
  if (start < 0) throw new Error('블록이 없습니다.');
  let end = start + 1;
  while (start > 0 && sameGroup(blocks[start - 1], blocks[start])) start--;
  while (end < blocks.length && sameGroup(blocks[end - 1], blocks[end])) end++;
  return [start, end];
}
/** 새 문단: 고른 블록이 속한 문단 뒤(없으면 문서 끝)에 빈 문장 블록 하나로 된 문단을 만든다 */
export function addSection(blocks, afterId, block, groupId) {
  if (blocks.length >= MAX_BLOCKS) throw new Error('블록은 1,000개까지 추가할 수 있습니다.');
  const end = afterId == null || !blocks.some(item => item.id === afterId) ? blocks.length : sectionRange(blocks, afterId)[1];
  return [...blocks.slice(0, end), { ...block, groupId }, ...blocks.slice(end)];
}
/**
 * 문단 나누기·합치기: 문단 중간의 블록이면 거기서부터 새 문단으로 나누고,
 * 문단 첫 블록이면 앞 문단과 합친다(앞 문단 블록의 문단 ID를 따름). 첫 블록 하나뿐이면 그대로.
 */
export function toggleSectionBreak(blocks, id, newGroupId) {
  const [start, end] = sectionRange(blocks, id);
  const index = blocks.findIndex(item => item.id === id);
  const result = blocks.map(item => ({ ...item }));
  if (index > start) {
    for (let i = index; i < end; i++) result[i].groupId = newGroupId;
    return result;
  }
  if (index === 0) return blocks;
  const previous = result[index - 1];
  if (previous.type === 'table' || result[index].type === 'table') return blocks;
  const target = previous.groupId ?? newGroupId;
  for (let i = sectionRange(blocks, previous.id)[0]; i < index; i++) result[i].groupId = target;
  for (let i = start; i < end; i++) result[i].groupId = target;
  return result;
}
/**
 * 위·아래 이동: 문단 안에서는 이웃과 자리를 바꾸고, 문단 끝에 닿으면 이웃 문단으로 넘어간다(자리는 그대로, 소속만 바뀜).
 * 문단이 없는 기존 문서 블록끼리는 지금처럼 자리를 바꾼다.
 */
export function moveInSections(blocks, id, direction) {
  const index = blocks.findIndex(item => item.id === id);
  const neighbor = blocks[index + direction];
  if (index < 0 || !neighbor) return blocks;
  const block = blocks[index];
  if (!block.groupId && !neighbor.groupId) return moveBlock(blocks, id, direction < 0 ? neighbor.id : blocks[index + 2]?.id ?? null);
  if (!sameGroup(block, neighbor) && block.type !== 'table' && neighbor.type !== 'table') {
    // 문단 경계: 이웃 문단으로 들어간다
    return blocks.map(item => item.id === id ? { ...item, groupId: neighbor.groupId ?? block.groupId } : item.id === neighbor.id && !neighbor.groupId ? { ...item, groupId: block.groupId } : item);
  }
  return moveBlock(blocks, id, direction < 0 ? neighbor.id : blocks[index + 2]?.id ?? null);
}
/** 문단 통째로 위·아래 이웃 문단(또는 문단 없는 블록)과 자리를 바꾼다 */
export function moveSection(blocks, id, direction) {
  const [start, end] = sectionRange(blocks, id);
  if (direction < 0 ? start === 0 : end >= blocks.length) return blocks;
  const [nStart, nEnd] = sectionRange(blocks, blocks[direction < 0 ? start - 1 : end].id);
  const section = blocks.slice(start, end), neighbor = blocks.slice(nStart, nEnd);
  return direction < 0 ? [...blocks.slice(0, nStart), ...section, ...neighbor, ...blocks.slice(end)]
    : [...blocks.slice(0, start), ...neighbor, ...section, ...blocks.slice(nEnd)];
}
/** 문단 복제: 바로 뒤에 새 문단 ID·새 블록 ID로 */
export function duplicateSection(blocks, id, newId, newGroupId) {
  const [start, end] = sectionRange(blocks, id);
  if (blocks.length + end - start > MAX_BLOCKS) throw new Error('블록은 1,000개까지 추가할 수 있습니다.');
  const groupId = blocks[start].groupId ? newGroupId : undefined;
  const copy = blocks.slice(start, end).map(item => ({ ...item, id: newId(), ...(groupId && { groupId }), ...(item.rows && { rows: item.rows.map(row => [...row]) }) }));
  return [...blocks.slice(0, end), ...copy, ...blocks.slice(end)];
}
/** 문단 삭제: 문서에 블록이 하나는 남아야 한다 */
export function deleteSection(blocks, id) {
  const [start, end] = sectionRange(blocks, id);
  if (end - start >= blocks.length) throw new Error('마지막 문단은 지울 수 없습니다.');
  return [...blocks.slice(0, start), ...blocks.slice(end)];
}
