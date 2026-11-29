function fingerprint(item) {
  return `${item.kind}\u0000${item.title ?? ''}\u0000${item.body ?? ''}\u0000${JSON.stringify(item.fields ?? null)}`;
}

function sameItem(before, after) {
  const sameText = before.kind === after.kind && before.title === after.title && before.body === after.body;
  if (!sameText) return false;
  // Older snapshots did not retain task fields; seed them once rather than report a migration as an edit.
  if (!Object.hasOwn(before, 'fields')) return true;
  return fingerprint(before) === fingerprint(after);
}

function blocksOf(text) {
  return String(text ?? '').split(/\r?\n/).filter(block => block.trim());
}

function changedBlocks(before, after, label) {
  const left = blocksOf(before);
  const right = blocksOf(after);
  const n = left.length, m = right.length;
  if (!n && !m) return [];
  if (n * m > 90000) {
    return [{ location: `${label} 1`, before: String(before ?? ''), after: String(after ?? '') }];
  }

  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = left[i] === right[j]
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const matches = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      matches.push([i, j]);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i += 1;
    else j += 1;
  }
  matches.push([n, m]);

  const changes = [];
  let beforeAt = 0, afterAt = 0;
  for (const [beforeMatch, afterMatch] of matches) {
    const beforeGap = left.slice(beforeAt, beforeMatch);
    const afterGap = right.slice(afterAt, afterMatch);
    for (let k = 0; k < Math.max(beforeGap.length, afterGap.length); k += 1) {
      const afterBlock = afterGap[k];
      changes.push({
        location: `${label} ${afterBlock === undefined ? beforeAt + k + 1 : afterAt + k + 1}`,
        before: beforeGap[k] ?? '',
        after: afterBlock ?? '',
      });
    }
    if (beforeMatch < n && afterMatch < m) {
      beforeAt = beforeMatch + 1;
      afterAt = afterMatch + 1;
    }
  }
  return changes;
}

const TASK_FIELDS = [
  ['date', '날짜'],
  ['start', '시작 시각'],
  ['endDate', '종료 날짜'],
  ['status', '상태'],
  ['assignee', '담당자'],
  ['place', '장소'],
  ['desc', '설명'],
];

/** Separate edits by title, task field, and text block for evidence-based AI summaries. */
export function agendaChangeSegments(change) {
  const before = change.before ?? {
    title: change.titleBefore ?? '',
    body: change.bodyBefore ?? '',
    fields: change.fieldsBefore,
  };
  const after = change.after ?? {
    title: change.title ?? '',
    body: change.bodyAfter ?? '',
    fields: change.fieldsAfter,
  };
  const hasBefore = change.status === 'added' ? false : (change.hasBefore ?? !!change.before);
  const segments = [];
  const addField = (location, oldValue, newValue) => {
    segments.push({ location, before: oldValue ?? '', after: newValue ?? '' });
  };

  if (change.status === 'added') {
    return [{ location: '프로젝트 안건', before: '', after: '추가됨' }];
  }

  if (change.status === 'removed') {
    if (before.title) addField('제목', before.title, '');
    if (before.fields && change.kind === 'task') {
      for (const [field, label] of TASK_FIELDS) {
        const value = before.fields[field];
        if (value) addField(label, String(value), '');
      }
    } else {
      segments.push(...changedBlocks(before.body, '', change.kind === 'file' ? '파일 정보' : '문단'));
    }
    return segments;
  }

  if (!hasBefore) {
    return segments;
  }

  if (before.title !== after.title) addField('제목', before.title, after.title);
  if (change.kind === 'task' && before.fields && after.fields) {
    for (const [field, label] of TASK_FIELDS) {
      const oldValue = before.fields[field] ?? '';
      const newValue = after.fields[field] ?? '';
      if (String(oldValue) === String(newValue)) continue;
      if (field === 'desc') segments.push(...changedBlocks(oldValue, newValue, '설명 블록'));
      else addField(label, String(oldValue), String(newValue));
    }
  } else {
    segments.push(...changedBlocks(before.body, after.body, change.kind === 'task' ? '필드/설명 블록' : '문단'));
  }
  return segments;
}

function hash(value) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

function asChange(workspaceId, projectId, project, itemKey, status, item, before = null) {
  return {
    workspaceId,
    projectId,
    projectTitle: project.title,
    itemKey,
    status,
    before,
    after: status === 'removed' ? null : item,
    ...item,
  };
}

export function diffAgendaSnapshots(previous, current, {
  readyWorkspaceIds = Object.keys(current),
  inaccessibleWorkspaceIds = [],
} = {}) {
  const ready = new Set(readyWorkspaceIds);
  const inaccessible = new Set(inaccessibleWorkspaceIds);
  const snapshot = {};
  const changes = [];

  for (const workspaceId of new Set([...Object.keys(previous ?? {}), ...Object.keys(current)])) {
    if (inaccessible.has(workspaceId)) continue;
    const beforeSpace = previous?.[workspaceId];
    const afterSpace = current[workspaceId];

    if (!beforeSpace) {
      if (afterSpace && ready.has(workspaceId)) snapshot[workspaceId] = afterSpace;
      continue;
    }
    if (!afterSpace) continue;

    const nextSpace = {};
    for (const projectId of new Set([...Object.keys(beforeSpace), ...Object.keys(afterSpace)])) {
      const beforeProject = beforeSpace[projectId];
      const afterProject = afterSpace[projectId];

      if (!beforeProject) {
        nextSpace[projectId] = afterProject;
        for (const [itemKey, item] of Object.entries(afterProject.items)) {
          changes.push(asChange(workspaceId, projectId, afterProject, itemKey, 'added', item));
        }
        continue;
      }

      if (!afterProject) {
        if (!ready.has(workspaceId)) {
          nextSpace[projectId] = beforeProject;
          continue;
        }
        for (const [itemKey, item] of Object.entries(beforeProject.items)) {
          changes.push(asChange(workspaceId, projectId, beforeProject, itemKey, 'removed', item));
        }
        continue;
      }

      const nextItems = { ...afterProject.items };
      for (const [itemKey, item] of Object.entries(afterProject.items)) {
        const before = beforeProject.items[itemKey];
        if (!before) changes.push(asChange(workspaceId, projectId, afterProject, itemKey, 'added', item));
        else if (!sameItem(before, item)) {
          changes.push(asChange(workspaceId, projectId, afterProject, itemKey, 'changed', item, before));
        }
      }
      for (const [itemKey, item] of Object.entries(beforeProject.items)) {
        if (Object.hasOwn(afterProject.items, itemKey)) continue;
        if (ready.has(workspaceId)) changes.push(asChange(workspaceId, projectId, afterProject, itemKey, 'removed', item, item));
        else nextItems[itemKey] = item;
      }
      nextSpace[projectId] = { ...afterProject, items: nextItems };
    }
    snapshot[workspaceId] = nextSpace;
  }

  return { snapshot, changes };
}

export function agendaNoticeKey(change) {
  const itemState = `${change.kind}\u0000${change.title ?? ''}\u0000${change.body ?? ''}`;
  return `agenda:${change.workspaceId}:${change.projectId}:${change.itemKey}:${change.status}:${hash(itemState)}`;
}
