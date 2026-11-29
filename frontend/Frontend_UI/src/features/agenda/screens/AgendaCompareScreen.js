// ============================================================
// AgendaCompareScreen.js — 안건 비교
// ============================================================

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ScreenHeader from '../../../shared/components/ScreenHeader';
import Icon from '../../../shared/components/Icon';
import { colors, font, radius, spacing } from '../../../shared/theme/theme';
import { toKey } from '../../calendar/utils/DateUtils';
import { TYPE_INFO, openParams, useMemos } from '../../../data/memos/MemoStore';
import { captureNow, computeChanges, daysFor, subscribeAgenda } from '../../../data/agenda/AgendaStore';
import { useFiles } from '../../../data/files/FileStore';
import { useProjects } from '../../../data/projects/ProjectStore';
import { useTasks } from '../../../data/tasks/TaskStore';
import { enterSpace } from '../../../data/workspaces/WorkspaceStore';
import { runtime } from '../../../data/hooks';
import { judgeDiscussion } from '../../../services/ai/AgendaJudge';
import { agendaChangeReport, agendaChangeSelectionKey, selectedAgendaChanges } from '../../../services/ai/agendaChangeSummary.mjs';
import { summarizeAgendaChangesForDevice } from '../../../integration/runtime';
import { diffExcerpt, longDateKey, shortDateKey } from '../utils/AgendaUtils';

const STATUS = {
  added: { label: '추가됨', color: colors.ink, bg: colors.raised },
  changed: { label: '내용 바뀜', color: '#e8cc84', bg: '#322d20' },
  removed: { label: '삭제됨', color: colors.coral, bg: colors.coralSoft },
};
const JUDGE = {
  discussed: { label: '논의됨', color: colors.ink, bg: colors.raised },
  open: { label: '미논의', color: colors.coral, bg: colors.coralSoft },
};
const KIND = { memo: '메모', task: '일정과 할 일', file: '파일' };
const KIND_ICON = { memo: 'file', task: 'checkCircle', event: 'calendar', file: 'paperclip' };

function useAgendaTick() {
  const [, setN] = useState(0);
  useEffect(() => subscribeAgenda(() => setN((n) => n + 1)), []);
}

export default function AgendaCompareScreen({ navigation, route }) {
  const projects = useProjects();
  const memos = useMemos();
  const tasks = useTasks();
  const files = useFiles();
  useAgendaTick();

  const today = toKey(new Date());
  const ordered = useMemo(
    () => projects.slice().sort((a, b) => (b.members.length >= 2) - (a.members.length >= 2) || b.updatedAt - a.updatedAt),
    [projects],
  );
  const [pid, setPid] = useState(route?.params?.projectId || null);
  const project = ordered.find((p) => p.id === pid) || ordered[0] || null;
  const [day, setDay] = useState(today);
  const [open, setOpen] = useState({}); // 펼친 항목 key
  const [judged, setJudged] = useState({});
  const [selectedChangeKeys, setSelectedChangeKeys] = useState(() => new Set());
  const [agendaSummary, setAgendaSummary] = useState(null);
  const [summarizingAgenda, setSummarizingAgenda] = useState(false);

  // 화면을 열 때 오늘 기록을 한 번 갱신
  useEffect(() => {
    captureNow();
  }, []);

  const days = project ? daysFor(project.id) : [today];
  const idx = Math.max(0, days.indexOf(day));
  const result = useMemo(
    () => computeChanges(project, day),
    // 메모·할 일·파일·프로젝트가 바뀌면 다시 계산
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project, day, memos, tasks, files, projects],
  );
  const noticeChange = route?.params?.agendaChange;
  const changes = useMemo(() => {
    if (!noticeChange || day !== today || result.changes.some(change => change.key === noticeChange.key)) return result.changes;
    return [...result.changes, noticeChange];
  }, [day, noticeChange, result.changes, today]);
  const { basis, prevDay } = result;

  useEffect(() => {
    setAgendaSummary(null);
    setSelectedChangeKeys(new Set());
  }, [project?.id, day, noticeChange?.key]);

  const selectedChanges = selectedAgendaChanges(changes, selectedChangeKeys);

  const summarizeChanges = async () => {
    if (!project || !selectedChanges.length || summarizingAgenda) return;
    const detectedAt = noticeChange?.detectedAt ?? Date.now();
    const workspaceId = runtime().store.getCurrentWorkspace().id;
    const summaryChanges = selectedChanges.map(change => ({
      ...change,
      workspaceId,
      projectTitle: project.title,
      detectedAt,
    }));
    setSummarizingAgenda(true);
    setAgendaSummary({ text: agendaChangeReport(summaryChanges), sources: [] });
    try {
      const summaryResult = await summarizeAgendaChangesForDevice({
        changes: summaryChanges,
        projectTitle: project.title,
        workspaceId,
        detectedAt,
        question: `${project.title || '프로젝트'}에서 선택한 안건 변경을 요약해 주세요.`,
      });
      setAgendaSummary(summaryResult);
    } catch (error) {
      setAgendaSummary({
        text: `${agendaChangeReport(summaryChanges)}\n\nAI 요약에 실패했어요: ${error?.message ?? '요청을 완료하지 못했습니다.'}`,
        sources: [],
        error,
      });
    } finally {
      setSummarizingAgenda(false);
    }
  };

  const toggleSummarySelection = change => {
    const key = agendaChangeSelectionKey(change);
    setSelectedChangeKeys(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setAgendaSummary(null);
  };

  const openSummarySource = source => {
    if (!source.route) return;
    if (source.workspaceId) enterSpace(source.workspaceId);
    navigation.navigate(source.route, openParams(source.kind, source.itemId));
  };

  // AI 판단: 그날 이 프로젝트의 회의 메모를 근거로 항목마다 논의됨/미논의 (같은 내용은 캐시라 다시 열어도 횟수를 안 씀)
  const [judgeNote, setJudgeNote] = useState('');
  const [judging, setJudging] = useState(false);
  // 내용이 바뀌었을 때만 다시 판단 (memos 배열은 자주 새로 만들어지므로 바뀐 항목·회의 메모의 내용으로 비교)
  const judgeInput = changes.map((c) => `${c.key}:${c.status}:${c.title}:${(c.bodyAfter ?? '').length}`).join('|')
    + '#' + memos.filter((m) => /회의|^녹음\s/.test(m.title ?? '')).map((m) => `${m.id}:${m.updatedAt}`).join('|');
  useEffect(() => {
    let alive = true;
    setJudged({});
    setJudgeNote('');
    if (!changes.length || !project || noticeChange) return undefined;
    setJudging(true);
    judgeDiscussion({ project, day, changes, memos })
      .then((r) => { if (alive) { setJudged(r.judged || {}); setJudgeNote(r.note || ''); } })
      .catch(() => {})
      .finally(() => alive && setJudging(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, day, judgeInput, noticeChange]);

  const count = { added: 0, changed: 0, removed: 0 };
  changes.forEach((c) => (count[c.status] += 1));
  const judgedVals = Object.values(judged);
  const nDiscussed = judgedVals.filter((v) => v === 'discussed').length;
  const nOpen = judgedVals.filter((v) => v === 'open').length;

  const move = (n) => {
    const i = idx + n;
    if (i >= 0 && i < days.length) setDay(days[i]);
  };

  const order = { added: 0, changed: 1, removed: 2 };
  const sorted = changes.slice().sort((a, b) => order[a.status] - order[b.status]);
  const allSelected = changes.length > 0 && selectedChanges.length === changes.length;
  const toggleAllSelection = () => {
    setSelectedChangeKeys(allSelected ? new Set() : new Set(changes.map(agendaChangeSelectionKey)));
    setAgendaSummary(null);
  };

  return (
    <View style={styles.root}>
      <ScreenHeader title="안건 비교" onBack={navigation.goBack} />
      <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.content}>
        {!project ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>비교할 프로젝트가 없어요</Text>
            <Text style={styles.emptySub}>프로젝트를 만들고 메모, 할 일, 파일을 연결하면{'\n'}하루 단위로 달라진 점을 알려드려요.</Text>
          </View>
        ) : (
          <>
            <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {ordered.map((p) => {
                const active = p.id === project.id;
                return (
                  <Pressable
                    key={p.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => { setPid(p.id); setDay(today); setOpen({}); }}
                    style={[styles.chip, active && styles.chipOn]}
                  >
                    {p.members.length >= 2 && <Icon name="users" size={13} color={active ? colors.ink : colors.subtle} />}
                    <Text style={[styles.chipText, active && styles.chipTextOn]} numberOfLines={1}>
                      {p.title || '(제목 없음)'}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.dayRow}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.dayText}>{longDateKey(day)}{day === today ? ' (오늘)' : ''}</Text>
                <Text style={styles.daySub}>{prevDay ? `${shortDateKey(prevDay)} 기록과 비교` : basis === 'timestamp' ? '이전 기록 없음, 최근 수정 시각 기준' : ' '}</Text>
              </View>
              <View style={styles.dayNav}>
                <Pressable accessibilityRole="button" accessibilityLabel="이전 기록 날짜" disabled={idx <= 0} onPress={() => move(-1)} style={[styles.arrow, idx <= 0 && { opacity: 0.28 }]}>
                  <Icon name="chevronLeft" size={18} color={colors.ink} />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="다음 기록 날짜" disabled={idx >= days.length - 1} onPress={() => move(1)} style={[styles.arrow, idx >= days.length - 1 && { opacity: 0.28 }]}>
                  <Icon name="chevronRight" size={18} color={colors.ink} />
                </Pressable>
              </View>
            </View>

            <View style={styles.summaryBar} accessibilityLabel={`추가 ${count.added}, 내용 바뀜 ${count.changed}, 삭제 ${count.removed}`}>
              <View style={styles.summaryMeta}>
                <Text style={styles.summaryText}>추가 {count.added}, 내용 바뀜 {count.changed}, 삭제 {count.removed}</Text>
                {judging ? <Text style={styles.summarySub}>회의 메모와 비교하는 중…</Text>
                  : judgedVals.length > 0 && <Text style={styles.summarySub}>논의됨 {nDiscussed}, 미논의 {nOpen}</Text>}
              </View>
              {!!changes.length && (
                <View style={styles.summaryControls}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={allSelected ? '선택 모두 해제' : '모든 항목 선택'}
                    onPress={toggleAllSelection}
                    style={({ pressed }) => [styles.selectAllBtn, pressed && { opacity: 0.65 }]}
                  >
                    <Text style={styles.selectAllText}>{allSelected ? '선택 해제' : '전체 선택'}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={selectedChanges.length
                      ? `선택한 안건 ${selectedChanges.length}개 AI 요약`
                      : '요약할 항목을 선택하세요'}
                    disabled={summarizingAgenda || selectedChanges.length === 0}
                    onPress={summarizeChanges}
                    style={({ pressed }) => [
                      styles.summaryAction,
                      selectedChanges.length > 0 && styles.summaryActionReady,
                      (summarizingAgenda || selectedChanges.length === 0) && { opacity: 0.48 },
                      pressed && { opacity: 0.72 },
                    ]}
                  >
                    <Icon name="sparkles" size={14} color={colors.ink} />
                    <Text style={styles.summaryActionText}>
                      {summarizingAgenda
                        ? '요약하는 중…'
                        : selectedChanges.length
                          ? `선택 항목 ${selectedChanges.length}개 AI 요약`
                          : '요약할 항목을 선택하세요'}
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>

            {!!agendaSummary && (
              <View style={styles.summaryResult}>
                <View style={styles.summaryResultHead}>
                  <View style={styles.summaryResultTitleWrap}>
                    <Icon name="sparkles" size={14} color={colors.muted} />
                    <Text style={styles.summaryResultTitle} numberOfLines={1}>{project.title || '프로젝트'} 변경 요약</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="변경 요약 닫기"
                    onPress={() => setAgendaSummary(null)}
                    hitSlop={8}
                    style={({ pressed }) => [styles.summaryClose, pressed && { opacity: 0.6 }]}
                  >
                    <Icon name="x" size={15} color={colors.subtle} />
                  </Pressable>
                </View>
                <Text style={styles.summaryResultText} selectable>{agendaSummary.text}</Text>
                {!!agendaSummary.sources?.some(source => source.route) && (
                  <View style={styles.summarySources}>
                    {agendaSummary.sources.filter(source => source.route).map(source => (
                      <Pressable
                        key={source.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${source.title} 원본 열기`}
                        onPress={() => openSummarySource(source)}
                        style={({ pressed }) => [styles.summarySource, pressed && { backgroundColor: colors.raised }]}
                      >
                        <Icon name={KIND_ICON[source.kind] ?? 'file'} size={15} color={colors.muted} />
                        <Text style={styles.summarySourceText} numberOfLines={1}>{source.title}</Text>
                        <Icon name="chevronRight" size={14} color={colors.subtle} />
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}

            {changes.length === 0 && (
              <Text style={styles.hint}>
                {Object.keys(project.links.memos).length + project.links.tasks.length + project.links.files.length === 0
                  ? '이 프로젝트에 연결된 메모, 할 일, 파일이 아직 없어요.'
                  : '이 날은 달라진 내용이 없어요.'}
              </Text>
            )}

            <View style={styles.listWrap}>
              {sorted.map((c) => {
                const st = STATUS[c.status];
                const j = JUDGE[judged[c.key]];
                const isOpen = !!open[c.key];
                const selectionKey = agendaChangeSelectionKey(c);
                const isSelected = selectedChangeKeys.has(selectionKey);
                const title = diffExcerpt(c.titleBefore, c.title);
                const body = diffExcerpt(c.bodyBefore, c.bodyAfter);
                const canOpen = c.status !== 'removed';
                return (
                  <View key={c.key} style={styles.rowItem}>
                    <View style={styles.rowHead}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${KIND[c.kind]} ${c.title}, ${st.label}, ${isOpen ? '접기' : '자세히 보기'}`}
                        onPress={() => setOpen((o) => ({ ...o, [c.key]: !o[c.key] }))}
                        style={({ pressed }) => [styles.rowMain, pressed && { opacity: 0.7 }]}
                      >
                        <View style={styles.rowIcon}>
                          <Icon name={KIND_ICON[c.kind] ?? 'file'} size={18} color={colors.muted} />
                        </View>
                        <View style={{ flex: 1, gap: 4 }}>
                          <Text style={styles.rowTitle} numberOfLines={isOpen ? 3 : 1}>{c.title || '(제목 없음)'}</Text>
                          <View style={styles.rowMeta}>
                            <Text style={styles.rowKind}>{KIND[c.kind]}</Text>
                            <View style={[styles.badge, { backgroundColor: st.bg }]}>
                              <Text style={[styles.badgeText, { color: st.color }]}>{st.label}</Text>
                            </View>
                            {j && (
                              <View style={[styles.badge, { backgroundColor: j.bg }]}>
                                <Text style={[styles.badgeText, { color: j.color }]}>{j.label}</Text>
                              </View>
                            )}
                          </View>
                        </View>
                      </Pressable>
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: isSelected }}
                        accessibilityLabel={`${c.title || '제목 없는 안건'} ${isSelected ? 'AI 요약에서 제외' : 'AI 요약에 포함'}`}
                        onPress={() => toggleSummarySelection(c)}
                        style={({ pressed }) => [styles.selectionButton, pressed && { opacity: 0.65 }]}
                      >
                        <Icon name={isSelected ? 'checkSquare' : 'square'} size={19} color={isSelected ? colors.ink : colors.subtle} />
                      </Pressable>
                    </View>

                    {isOpen && (
                      <View style={styles.detail}>
                        {c.status === 'changed' && c.hasBefore && (
                          <>
                            {c.titleChanged && <Diff label="제목" before={title.before} after={title.after} />}
                            {c.bodyChanged && <Diff label="내용" before={body.before} after={body.after} />}
                          </>
                        )}
                        {c.status === 'changed' && !c.hasBefore && <Text style={styles.detailText}>이 날 수정됐어요. (이전 내용 기록이 없어 비교는 어려워요)</Text>}
                        {c.status === 'added' && <Text style={styles.detailText} numberOfLines={6}>{c.bodyAfter ? c.bodyAfter : '내용이 없어요.'}</Text>}
                        {c.status === 'removed' && <Text style={styles.detailText}>이 항목은 프로젝트에서 빠졌어요(삭제되었거나 연결이 해제됨).</Text>}
                        {canOpen && (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => navigation.navigate(TYPE_INFO[c.kind].route, openParams(c.kind, c.id))}
                            style={({ pressed }) => [styles.openBtn, pressed && { opacity: 0.65 }]}
                          >
                            <Text style={styles.openText}>원본 열기</Text>
                            <Icon name="chevronRight" size={14} color={colors.muted} />
                          </Pressable>
                        )}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
            {!!judgeNote && <Text style={styles.hint}>{judgeNote}</Text>}
            <Text style={styles.foot}>
              '논의됨'과 '미논의'는 그날 이 프로젝트에 연결된 회의 메모(제목에 '회의'가 들어가거나 녹음으로 만든 메모)를 AI가 읽고 판단해요. 확실하지 않으면 미논의로 표시돼요.
            </Text>
          </>
        )}
      </ScrollView>
    </View>
  );
}

function Diff({ label, before, after }) {
  return (
    <View style={styles.diff}>
      <Text style={styles.diffLabel}>{label}</Text>
      <View style={[styles.diffBox, { backgroundColor: colors.coralSoft }]}><Text style={styles.diffText}>이전  {before || '(비어 있음)'}</Text></View>
      <View style={[styles.diffBox, { backgroundColor: colors.card }]}><Text style={styles.diffText}>이후  {after || '(비어 있음)'}</Text></View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  content: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: spacing.xxl, gap: 16 },
  chips: { gap: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  chip: { flexDirection: 'row', gap: 5, maxWidth: 200, minHeight: 40, paddingBottom: 8, borderBottomWidth: 2, borderBottomColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  chipOn: { borderBottomColor: colors.ink },
  chipText: { flexShrink: 1, fontSize: 14, fontWeight: '500', color: colors.muted },
  chipTextOn: { color: colors.ink, fontWeight: '700' },
  dayRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  dayNav: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  arrow: { width: 38, height: 38, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  dayText: { fontSize: 18, fontWeight: '600', color: colors.ink, letterSpacing: -0.3 },
  daySub: { fontSize: 12, color: colors.subtle },
  summaryBar: { paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line, gap: 10 },
  summaryMeta: { gap: 3 },
  summaryText: { fontSize: 13, fontWeight: '500', color: colors.ink, fontVariant: ['tabular-nums'] },
  summarySub: { fontSize: 12, color: colors.subtle },
  summaryControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  selectAllBtn: { minHeight: 38, justifyContent: 'center', paddingRight: 8 },
  selectAllText: { fontSize: 12, color: colors.muted, fontWeight: '500' },
  summaryAction: { flexDirection: 'row', gap: 6, minHeight: 38, paddingHorizontal: 14, borderRadius: 22, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  summaryActionReady: { backgroundColor: colors.action },
  summaryActionText: { fontSize: 13, fontWeight: '600', color: colors.onPrimary },
  summaryResult: { padding: 16, gap: 10, backgroundColor: colors.card, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  summaryResultHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  summaryResultTitleWrap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  summaryResultTitle: { flex: 1, fontSize: 12, fontWeight: '600', color: colors.subtle },
  summaryClose: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginRight: -4 },
  summaryResultText: { fontSize: 14, lineHeight: 22, color: colors.ink },
  summarySources: { paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, gap: 2 },
  summarySource: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 6 },
  summarySourceText: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.ink },
  hint: { fontSize: 13, color: colors.subtle, textAlign: 'center', paddingVertical: spacing.lg, lineHeight: 20 },
  empty: { paddingVertical: 48, gap: spacing.sm, alignItems: 'center' },
  emptyTitle: { fontSize: 14, fontWeight: '500', color: colors.muted },
  emptySub: { fontSize: 13, color: colors.subtle, textAlign: 'center', lineHeight: 20 },
  listWrap: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  rowItem: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 60, paddingVertical: 8 },
  rowMain: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowIcon: { width: 22, alignItems: 'center' },
  rowTitle: { fontSize: 15, fontWeight: '500', color: colors.ink, lineHeight: 21 },
  rowMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  rowKind: { fontSize: 12, color: colors.subtle },
  selectionButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
  badge: { paddingHorizontal: 7, minHeight: 20, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, fontWeight: '600' },
  detail: { paddingLeft: 34, paddingBottom: 14, gap: 8 },
  detailText: { fontSize: 13, color: colors.muted, lineHeight: 20 },
  diff: { gap: 4 },
  diffLabel: { fontSize: 11, fontWeight: '600', color: colors.subtle },
  diffBox: { padding: 10, borderRadius: 6 },
  diffText: { fontSize: 13, color: colors.ink, lineHeight: 19 },
  openBtn: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 38 },
  openText: { fontSize: 13, fontWeight: '500', color: colors.muted },
  foot: { fontSize: 12, color: colors.subtle, lineHeight: 19, marginTop: 4 },
});
