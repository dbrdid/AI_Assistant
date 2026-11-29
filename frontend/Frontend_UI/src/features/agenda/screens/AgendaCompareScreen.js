// ============================================================
// AgendaCompareScreen.js — 안건 비교
// ============================================================

import { useEffect, useMemo, useState } from 'react';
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
  added: { label: '추가됨', color: '#e6e6e3', bg: '#2f3134' },
  changed: { label: '내용 바뀜', color: '#e8cc84', bg: '#3b3523' },
  removed: { label: '삭제됨', color: colors.coral, bg: colors.coralSoft },
};
const JUDGE = {
  discussed: { label: '논의됨', color: '#e6e6e3', bg: '#2f3134' },
  open: { label: '미논의', color: colors.coral, bg: colors.coralSoft },
};
const KIND = { memo: '메모', task: '일정/할 일', file: '파일' };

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
      const result = await summarizeAgendaChangesForDevice({
        changes: summaryChanges,
        projectTitle: project.title,
        workspaceId,
        detectedAt,
        question: `${project.title || '프로젝트'}에서 선택한 안건 변경을 요약해 주세요.`,
      });
      setAgendaSummary(result);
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
              {ordered.map((p) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: p.id === project.id }}
                  onPress={() => { setPid(p.id); setDay(today); setOpen({}); }}
                  style={[styles.chip, p.id === project.id && styles.chipOn]}
                >
                  <Text style={[styles.chipText, p.id === project.id && { color: colors.onPrimary }]} numberOfLines={1}>
                    {p.members.length >= 2 ? '👥 ' : ''}{p.title || '(제목 없음)'}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.dayRow}>
              <Pressable accessibilityRole="button" accessibilityLabel="이전 기록 날짜" disabled={idx <= 0} onPress={() => move(-1)} style={[styles.arrow, idx <= 0 && { opacity: 0.3 }]}>
                <Icon name="chevronLeft" size={20} />
              </Pressable>
              <View style={{ alignItems: 'center', flex: 1 }}>
                <Text style={styles.dayText}>{longDateKey(day)}{day === today ? ' (오늘)' : ''}</Text>
                <Text style={styles.daySub}>{prevDay ? `${shortDateKey(prevDay)} 기록과 비교` : basis === 'timestamp' ? '이전 기록 없음, 작성/수정 시각 기준' : ' '}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="다음 기록 날짜" disabled={idx >= days.length - 1} onPress={() => move(1)} style={[styles.arrow, idx >= days.length - 1 && { opacity: 0.3 }]}>
                <Icon name="chevronRight" size={20} />
              </Pressable>
            </View>

            <View style={styles.summary} accessibilityLabel={`추가 ${count.added}, 내용 바뀜 ${count.changed}, 삭제 ${count.removed}`}>
              <Text style={styles.summaryText}>추가 {count.added}, 내용 바뀜 {count.changed}, 삭제 {count.removed}</Text>
              {judging ? <Text style={styles.summarySub}>회의 메모와 비교하는 중…</Text>
                : judgedVals.length > 0 && <Text style={styles.summarySub}>논의됨 {nDiscussed}, 미논의 {nOpen}</Text>}
              {!!changes.length && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={selectedChanges.length
                    ? `선택한 안건 ${selectedChanges.length}개 AI 요약`
                    : '요약할 항목을 선택하세요'}
                  disabled={summarizingAgenda || selectedChanges.length === 0}
                  onPress={summarizeChanges}
                  style={[styles.summaryAction, (summarizingAgenda || selectedChanges.length === 0) && { opacity: 0.55 }]}
                >
                  <Text style={styles.summaryActionText}>
                    {summarizingAgenda
                      ? '변경을 요약하는 중…'
                      : selectedChanges.length
                        ? `선택 항목 ${selectedChanges.length}개 AI 요약`
                        : '요약할 항목을 선택하세요'}
                  </Text>
                </Pressable>
              )}
            </View>

            {!!agendaSummary && (
              <View style={styles.summaryResult}>
                <Text style={styles.summaryResultTitle}>변경 요약 · {project.title || '프로젝트'}</Text>
                <Text style={styles.summaryResultText} selectable>{agendaSummary.text}</Text>
                {!!agendaSummary.sources?.some(source => source.route) && (
                  <View style={styles.summarySources}>
                    {agendaSummary.sources.filter(source => source.route).map(source => (
                      <Pressable
                        key={source.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${source.title} 원본 열기`}
                        onPress={() => openSummarySource(source)}
                        style={styles.summarySource}
                      >
                        <Text style={styles.summarySourceText} numberOfLines={1}>{source.title} 열기</Text>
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
                <View key={c.key} style={styles.card}>
                  <View style={styles.cardHead}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${KIND[c.kind]} ${c.title}, ${st.label}, ${isOpen ? '접기' : '자세히 보기'}`}
                      onPress={() => setOpen((o) => ({ ...o, [c.key]: !o[c.key] }))}
                      style={styles.cardMain}
                    >
                      <Text style={styles.icon}>{TYPE_INFO[c.kind].icon}</Text>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.cardTitle} numberOfLines={isOpen ? 3 : 1}>{c.title || '(제목 없음)'}</Text>
                        <Text style={styles.cardKind}>{KIND[c.kind]}</Text>
                      </View>
                      <View style={{ gap: 4, alignItems: 'flex-end' }}>
                        <View style={[styles.badge, { backgroundColor: st.bg }]}><Text style={[styles.badgeText, { color: st.color }]}>{st.label}</Text></View>
                        {j && <View style={[styles.badge, { backgroundColor: j.bg }]}><Text style={[styles.badgeText, { color: j.color }]}>{j.label}</Text></View>}
                      </View>
                    </Pressable>
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: isSelected }}
                      accessibilityLabel={`${c.title || '제목 없는 안건'} ${isSelected ? 'AI 요약에서 제외' : 'AI 요약에 포함'}`}
                      onPress={() => toggleSummarySelection(c)}
                      style={styles.selectionButton}
                    >
                      <Icon name={isSelected ? 'checkSquare' : 'square'} size={20} color={isSelected ? colors.mintDark : colors.muted} />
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
                          style={styles.openBtn}
                        >
                          <Text style={styles.openText}>열기</Text>
                        </Pressable>
                      )}
                    </View>
                  )}
                </View>
              );
            })}
            {!!judgeNote && <Text style={styles.hint}>{judgeNote}</Text>}
            <Text style={styles.foot}>
              '논의됨'과 '미논의'는 그날 이 프로젝트에 연결된 회의 메모(제목에 '회의'가 들어가거나 녹음으로 만든 메모)를 AI 가 읽고 판단해요. 확실하지 않으면 미논의로 표시돼요.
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
      <View style={[styles.diffBox, { backgroundColor: '#2f3134' }]}><Text style={styles.diffText}>이후  {after || '(비어 있음)'}</Text></View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md },
  chips: { gap: spacing.sm, paddingVertical: spacing.xs },
  chip: { maxWidth: 220, paddingHorizontal: spacing.lg, minHeight: 44, borderRadius: 4, backgroundColor: colors.card, borderWidth: 0, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: colors.action, borderColor: colors.actionBorder },
  chipText: { fontSize: font.body, fontWeight: '500', color: colors.ink },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  arrow: { width: 44, height: 44, borderRadius: 4, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  dayText: { fontSize: font.title, fontWeight: '600', color: colors.ink },
  daySub: { fontSize: font.caption, color: colors.muted },
  summary: { padding: spacing.lg, borderRadius: radius.md, backgroundColor: colors.mintSoft, alignItems: 'center', gap: 4 },
  summaryText: { fontSize: font.bodyLg, fontWeight: '600', color: colors.mintDark },
  summarySub: { fontSize: font.body, fontWeight: '500', color: colors.mintDark },
  summaryAction: { alignSelf: 'stretch', minHeight: 44, marginTop: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.sm, backgroundColor: colors.action, alignItems: 'center', justifyContent: 'center' },
  summaryActionText: { fontSize: font.body, fontWeight: '600', color: colors.onPrimary },
  summaryResult: { padding: spacing.lg, gap: spacing.sm, backgroundColor: colors.card, borderRadius: radius.md },
  summaryResultTitle: { fontSize: font.bodyLg, fontWeight: '600', color: colors.ink },
  summaryResultText: { fontSize: font.body, lineHeight: 21, color: colors.ink },
  summarySources: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  summarySource: { minHeight: 40, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.sm, backgroundColor: colors.raised },
  summarySourceText: { fontSize: font.caption, color: colors.ink },
  hint: { fontSize: font.body, color: colors.muted, textAlign: 'center', paddingVertical: spacing.lg },
  empty: { padding: spacing.xl, borderRadius: radius.lg, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, gap: spacing.sm, alignItems: 'center' },
  emptyTitle: { fontSize: 13, fontWeight: '400', color: colors.subtle },
  emptySub: { fontSize: font.body, color: colors.muted, textAlign: 'center', lineHeight: 20 },
  card: { borderRadius: radius.md, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.lg, minHeight: 60 },
  cardMain: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  selectionButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  icon: { fontSize: 20 },
  cardTitle: { fontSize: font.bodyLg, fontWeight: '500', color: colors.ink },
  cardKind: { fontSize: font.caption, color: colors.muted },
  badge: { paddingHorizontal: spacing.md, minHeight: 26, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: font.caption, fontWeight: '600' },
  detail: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.sm },
  detailText: { fontSize: font.body, color: colors.ink, lineHeight: 20 },
  diff: { gap: 4 },
  diffLabel: { fontSize: font.caption, fontWeight: '600', color: colors.muted },
  diffBox: { padding: spacing.md, borderRadius: radius.sm || 8 },
  diffText: { fontSize: font.body, color: colors.ink, lineHeight: 20 },
  openBtn: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: spacing.lg, borderRadius: radius.md, borderWidth: 0, borderColor: colors.mint, alignItems: 'center', justifyContent: 'center' },
  openText: { fontSize: font.body, fontWeight: '600', color: colors.mintDark },
  foot: { fontSize: font.caption, color: colors.muted, lineHeight: 18, marginTop: spacing.sm },
});
