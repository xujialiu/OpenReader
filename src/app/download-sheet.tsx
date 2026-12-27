import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { recordingProvider, speechProvider } from '../core/providers/recording';
import type { ReadingSpineItem } from '../core/document/contents';
import { chapterTextCount, descendants, isPdfPage, NETWORK_WAIT_MESSAGE, speaks, type Chapter, type DownloadTask, type OfflineVoice, type TaskState } from '../offline/model';
import * as downloads from '../offline/runtime';
import { fishModelOf, inFishModel, narrationLabel, openRouterPair, withFishModel } from '../offline/narration-voice';
import { useShell } from './routes';
import type { SamplePage } from './reading-view';
import { PROVIDER_LABELS } from './settings';
import { ChoiceMenu, INK, useAccent, useBorders } from './controls';
import { DownloadRing } from './download-ring';
import { chapterCount, downloadedChapters, listedInManage, marker, readingChapter, voiceChoices, voiceKey, type Marker } from './download-rows';
import { DRAWER, DrawerList, DrawerRow, DrawerRowText, type DrawerAction } from './drawer';
import { DRAWER_LIST } from './drawer-list';
import { Icon } from './icon';
import { CompactSelection, SelectionButton } from './selection-button';
import { useSweep } from './use-sweep';
import { TEXT } from './text-styles';

/**
 * The download's state, on its own line above the list for when its rows are
 * out of sight, with what went wrong. Paused has no words: Resume all, at the
 * end of the same line, already says it (#56).
 */
const STATE_LINE: Partial<Record<TaskState, string>> = {
  downloading: 'Downloading…', queued: 'Queued', waiting: NETWORK_WAIT_MESSAGE,
  blocked: 'Needs attention', interrupted: 'Interrupted · continues when available',
};
/** The two deletes share a row: each takes the row's height, and a little either side, to be pressed. */
const DELETE_SLOP = { top: DRAWER.row.padding, bottom: DRAWER.row.padding, left: 8, right: 8 };
const MARKER_WIDTH = 24;
// A column must fit the normal selection label and its two 25 pt side insets.
const MIN_DOWNLOAD_COLUMN = 220;
function stateLine(task: DownloadTask, unit: 'chapter' | 'page') {
  if (task.state === 'preparing') return `Preparing selected ${unit}…`;
  if (task.state === 'done') return chapterCount(task.failed.length, 'failed', unit);
  return STATE_LINE[task.state];
}

/**
 * **Download**, and **Manage**, two pages of a Document's actions drawer
 * (#117), laid out as Contents is.
 *
 * The chapters are the drawer's plain list (`DrawerList`, `DrawerRow`): each
 * title in full, set in by its level, the chapter being read marked as Contents
 * marks it, and the list opened at it (#88). Each row keeps its own controls at
 * its right, in one column so they line up: the selection circle, the check of
 * a chapter saved, the ring of one being written, and a volume's arrow before
 * them. Two fingers over the list select the rows under them (#57, ADR 0045).
 *
 * Over the list: the voice with Switch voice at its end, the count, and the
 * download's state with Pause all or Resume all at its end. Manage has a
 * row of bulk deletion actions below the chapters. A short, wide sheet puts
 * the details beside the chapters. On narrower sheets crowded details scroll
 * with the chapters. The selection action stays fixed.
 *
 * **Switch voice** (#329) is the phone's own menu of the Voices this Document
 * has Offline Narration in, in the Fish Audio Model shown: the way back to
 * saved audio in another Voice. On Download the Voice chosen becomes the one
 * Voice (ADR 0089); on Manage it is only the Voice managed. It replaced a row
 * per Voice under the list, which took a chapter row from the list for every
 * Voice saved. It is offered only when the menu holds a Voice other than the
 * one shown. Select all is the drawer's header
 * action, handed up through `onSelectAll`, because only this knows the rows.
 *
 * `manage` is which page this is. Manage lists only what has audio to delete
 * (#37), and is reached from Download's count line, since it manages what the
 * count counts.
 *
 * @param place Where the reading is, as the Contents is given it, or null when
 * there is none: the row it names is marked, and the list opens at it (#88,
 * #212).
 */
export function DownloadContent({ document, title, voice, playing, place, samplePage, manage, onManage, onSelectAll, onVoice }: {
  document: string; title: string; voice: OfflineVoice; playing?: boolean; place: ReadingSpineItem | null;
  samplePage?: SamplePage;
  manage: boolean;
  /** Go to Manage (`true`), or back to Download. */
  onManage(open: boolean): void;
  /** The header's Select all / Deselect all, or null when this page is gone. */
  onSelectAll: Dispatch<SetStateAction<DrawerAction | null>>;
  /** Switch voice on Download: the one Voice becomes this one, for every Document (ADR 0089, #329). */
  onVoice?(voice: OfflineVoice): void;
}) {
  downloads.useDownloads();
  const { settings } = useShell();
  const borders = useBorders();
  const accent = useAccent();
  const link = [styles.link, { color: accent.reading }];
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [managedVoice, setManagedVoice] = useState<OfflineVoice | null>(null);
  // Going to Manage and back starts a fresh selection, in the download's own voice.
  const [page, setPage] = useState(manage);
  const [shownModel, setShownModel] = useState(settings.fish.model);
  if (page !== manage || shownModel !== settings.fish.model) {
    setPage(manage);
    setShownModel(settings.fish.model);
    setSelected(new Set());
    setManagedVoice(null);
  }
  const saved = downloads.savedVoices(document);
  // A saved choice has a local name even when the Voice catalogue is unavailable.
  const playerVoice = voice.provider === 'openrouter' && !voice.label
    ? saved.find((v) => downloads.sameVoice(v, voice)) ?? { ...voice, label: voice.voice }
    : withFishModel({ ...voice, provider: recordingProvider(settings, voice.provider) }, settings.fish.model);
  const choice = manage && managedVoice ? withFishModel(managedVoice, settings.fish.model) : playerVoice;
  const model = fishModelOf(choice) ?? openRouterPair(choice)?.model;
  const name = narrationLabel(choice);
  // A live handover can land long after Switch voice, even on Manage.
  // Retire the previous Voice's selection and any pending restore (#893).
  const shownKey = voiceKey(choice);
  const [selectionVoice, setSelectionVoice] = useState(shownKey);
  if (selectionVoice !== shownKey) {
    setSelectionVoice(shownKey);
    setSelected(new Set());
  }
  // ReaderActions can stay mounted with another book's menu while files are removed.
  const activeDocument = useRef<string | null>(null);
  useLayoutEffect(() => {
    activeDocument.current = document;
    return () => { activeDocument.current = null; };
  }, [document]);
  useEffect(() => { downloads.requestPlan(document, title); }, [document, title]);
  const plan = downloads.planOf(document);
  const tasks = downloads.downloadTasks(document);
  const savedOnly = !speechProvider(settings, choice.provider) ||
    (choice.provider === 'openrouter' && !settings.enabledProviders.includes('openrouter'));
  const task = savedOnly ? undefined : tasks.find((t) => downloads.sameVoice(t.voice, choice));
  const chapters = useMemo(() => plan?.chapters ?? [], [plan]);
  const unit = chapters.length && isPdfPage(chapters[0].id) ? 'page' : 'chapter';
  useEffect(()=>{
    const selectedVoice={provider:choice.provider,voice:choice.voice,label:choice.label,model:choice.model};
    if(plan)downloads.requestProgress(document,selectedVoice);
    return ()=>downloads.releaseProgress(document,selectedVoice);
  },[document,choice.provider,choice.voice,choice.label,choice.model,plan]);
  const progress=downloads.chapterProgress(document,choice);
  // The check's one rule, which Contents shares (#134).
  const downloaded = useMemo(() => downloadedChapters(chapters, progress), [chapters, progress]);
  const progressReady=!!plan && progress.size===chapters.length;
  const markers = new Map<string, Marker | null>(chapters.map((c) => [c.id, marker(c, progress.get(c.id), task, manage)]));
  const eligible = savedOnly && !manage ? [] : chapters.filter((c) => speaks(c) && markers.get(c.id)?.kind === 'checkbox');
  const eligibleIds = new Set(eligible.map((c) => c.id));
  const chosen = [...selected].filter((id) => eligibleIds.has(id));
  const toggle = (ids: string[]) => setSelected((was) => {
    const next = new Set(was); const remove = ids.every((id) => next.has(id));
    ids.forEach((id) => { if (remove) next.delete(id); else next.add(id); }); return next;
  });
  const listed = manage ? listedInManage(chapters, markers) : null;
  const { byId, parents } = useMemo(() => ({
    byId: new Map(chapters.map((c) => [c.id, c])), parents: new Set(chapters.map((c) => c.parent)),
  }), [chapters]);
  const unfolded = (chapter: Chapter) => {
    for (let parent = chapter.parent; parent; parent = byId.get(parent)?.parent ?? null) if (collapsed.has(parent)) return false;
    return true;
  };
  // What Download lists; Manage lists fewer (#37).
  const rows = chapters.filter((c) => (speaks(c) || parents.has(c.id)) && unfolded(c));
  const visible = listed ? chapters.filter((c) => listed.has(c.id) && unfolded(c)) : rows;
  // Two fingers over the list select the rows under them (#57).
  const sweep = useSweep({ shown: visible, chapters, collapsed, choosable: eligibleIds, selected }, setSelected);
  // Found among Download's rows even in Manage, which marks it only if it
  // lists it: its nearest listed row would be another chapter.
  const [visiblePlace, setVisiblePlace] = useState<ReadingSpineItem | null>(null);
  useEffect(() => {
    if (place || visiblePlace || !samplePage) return;
    let active = true;
    samplePage(answer => { if (active && answer) setVisiblePlace(answer); });
    return () => { active = false; };
  }, [place, visiblePlace, samplePage]);
  const here = readingChapter(rows, place ?? visiblePlace);
  const hereIndex = here === null ? -1 : visible.findIndex((c) => c.id === here);

  // The header's Select all, whose press always reads the rows as they are now.
  const everything = useRef<() => void>(() => {});
  useEffect(() => { everything.current = () => toggle(eligible.map((c) => c.id)); });
  const pressAll = useCallback(() => everything.current(), []);
  const allLabel = eligible.length && chosen.length === eligible.length ? 'Deselect all' : 'Select all';
  const noneEligible = !eligible.length;
  useEffect(() => {
    if (savedOnly && !manage) onSelectAll(null);
    else onSelectAll({ label: allLabel, onPress: pressAll, disabled: noneEligible });
  }, [savedOnly, manage, allLabel, noneEligible, pressAll, onSelectAll]);
  useEffect(() => () => onSelectAll(null), [onSelectAll]);

  const completed = [...progress.values()].filter((p) => p.complete).length;
  const state = downloads.indexingState(document);
  // Only standalone Fish Audio is limited to the current Model (#329, #899).
  const switchable = voiceChoices(saved.filter((v) => inFishModel(v, settings.fish.model) && downloads.occupied(document, v) > 0), PROVIDER_LABELS);
  const switchTo = (key: string) => {
    const next = switchable.find((entry) => entry.value === key)?.voice;
    // The checked entry is the Voice already shown: choosing it again changes nothing.
    if (!next || key === shownKey) return;
    setSelected(new Set());
    if (manage) setManagedVoice(next);
    else onVoice?.({ provider: next.provider, voice: next.voice, label: next.label });
  };
  // Nothing saved for any voice and nothing under way: there is nothing to manage, so Manage is not offered (#37).
  const totalBytes = downloads.occupied(document);
  const manageable = totalBytes > 0 || tasks.some((t) => speechProvider(settings, t.voice.provider) && inFishModel(t.voice, settings.fish.model) && t.state !== 'done');
  // Counts and checks describe today's saved audio. A past completed pass
  // says nothing about coverage after a settings change or Recheck (#278).
  const status = task && task.chapters.length > 0 && !manage && !(task.state === 'done' && !task.failed.length) ? task : null;
  const submit = async () => {
    // While this action waits, the reader can start another selection or
    // change pages. Only restore a refused selection if nothing replaced it.
    const pending = new Set<string>();
    setSelected(pending);
    const restore = () => setSelected(current => current === pending ? selected : current);
    try {
      if (manage) await downloads.deleteDownloaded(document, choice, chosen);
      else if (!await downloads.startDownload(document, choice, chosen)) restore();
    } catch (e) {
      restore();
      Alert.alert(manage ? 'Could not delete audio' : 'Download could not start', String(e));
    }
  };
  const act = () => {
    if (manage) Alert.alert('Delete downloaded audio?', 'The document and reading position will be kept.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { void submit(); } },
    ]);
    else void submit();
  };
  /**
   * Everything saved for this Document, whatever voice or bracket setting it
   * was saved under (ADR 0028).
   *
   * The per-chapter delete above can only reach audio the current settings can
   * name. Change a bracket setting and the saved audio re-keys with it, so it
   * stops appearing in this list while `occupied()` — which sums the inventory
   * by voice and never looks at the text — keeps counting it. That leaves
   * megabytes saved against no chapters downloaded and no way to act on it,
   * which is what this is for.
   *
   * The plan is asked for again afterwards because `removeDownloads` drops it
   * along with the audio, and the effect that first requested it is keyed on the
   * document rather than on this.
   */
  const deleteEverything = () => Alert.alert('Delete all audio?',
    `All saved audio for this document, across all providers, models and voices, will be deleted, freeing ${downloads.formatBytes(downloads.occupied(document))}. The document and reading position will be kept.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        const reopen = () => {
          if (activeDocument.current !== document) return;
          setSelected(new Set()); onManage(false); downloads.requestPlan(document, title);
        };
        void downloads.removeDownloads(document).then(reopen, (e) => {
          // File cleanup can fail after SQLite already removed the plan (#486).
          if (!downloads.planOf(document)) reopen();
          Alert.alert('Could not delete audio', String(e));
        });
      } },
    ]);
  // Switch voice in Manage is local. The Player may still be using a Voice
  // about to be removed. The Document total includes hidden Fish Models.
  const keptBytes = downloads.occupied(document, choice);
  const otherBytes = totalBytes - keptBytes;
  const canDeleteOthers = otherBytes > 0 && (keptBytes > 0 || (task && task.state !== 'done')) &&
    downloads.downloadsReady() && downloads.inventoryReady(document);
  const deleteOtherVoices = () => {
    const kept = `${name} (${PROVIDER_LABELS[choice.provider]}${model ? ` · ${model}` : ''})`;
    const warning = playing && !downloads.sameVoice(choice, playerVoice)
      ? ' Playback will continue. New speech requests may use the network and incur charges.' : '';
    Alert.alert('Delete all other voices audio?',
      `Keep ${kept}. Delete all other saved audio for this document and stop all other downloads for it, freeing ${downloads.formatBytes(otherBytes)}.${warning}`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => {
          void downloads.removeOtherVoiceDownloads(document, choice).then(() => {
            // A large cleanup can finish after the next selection has begun.
            setSelected((current) => current === selected ? new Set() : current);
          }, (e) => Alert.alert('Could not delete audio', String(e)));
        } },
      ]);
  };

  const chapterRow = (item: Chapter) => {
    const children = chapters.some((c) => c.parent === item.id);
    const group = descendants(chapters, item.id);
    const ids = group.map((c) => c.id).filter((id) => eligibleIds.has(id));
    const done = downloaded.has(item.id);
    const picked = ids.length > 0 && ids.every((id) => selected.has(id));
    const count = progress.get(item.id)?.count ?? 0;
    const failed = !!task?.failed.includes(item.id);
    const mark = markers.get(item.id);
    // Marked as Contents marks the row being read (#88), on both pages.
    const current = item.id === here;
    // The accent a step further on the marked row, which is a step off the drawer (`accent.ts`).
    const ink = current ? accent.onMark : accent.reading;
    const name = item.title || 'Untitled chapter';
    const label = `${name}${current ? ', being read' : ''}`;
    const folded = collapsed.has(item.id);
    const total = chapterTextCount(item);
    const showCount = !done && (count > 0 || failed);
    const summary = showCount ? `${failed ? ', failed' : ''}, ${count} of ${total} saved` : '';
    const words = <>
      <DrawerRowText emphasized={current || children} style={current && { color: ink }}>{name}</DrawerRowText>
      {showCount ? <Text style={styles.count}>{failed ? 'Failed · ' : ''}{count} / {total}</Text> : null}
    </>;
    const ring = speaks(item) && mark?.kind === 'ring' && task
      ? <DownloadRing colour={ink} fraction={mark.fraction} spinning={mark.spinning} halted={mark.halted}
          onPress={sweep.guard(() => downloads.toggleChapter(task, item.id))} />
      : null;
    const box = done && !manage ? <Icon name="check" color={ink} size={22} />
      : ids.length || (!children && !savedOnly) ? <View style={[styles.circle, { borderColor: picked ? ink : borders.quiet }, picked && { backgroundColor: ink }]}>
        {picked ? <Icon name="check" color={INK.page} size={17} /> : null}
      </View> : <View style={styles.column} />;
    const selection = ring && !ids.length ? {} : {
      onPress: sweep.guard(() => toggle(ids)), disabled: !ids.length, accessibilityRole: 'checkbox' as const,
      accessibilityState: { checked: picked, disabled: !ids.length },
    };
    const row = <DrawerRow level={item.depth} marked={current} {...selection}
      accessibilityLabel={ring ? label : `${label}${done ? ', downloaded' : summary}`}
      accessory={<>
        {children && ring && ids.length > 0 ? box : null}
        {children && <View style={styles.arrow} />}
        {children && ring ? <View style={styles.column} /> : ring ?? box}
      </>}>
      {words}
    </DrawerRow>;
    if (!children) return row;
    // The volume's disclosure and its own ring are siblings of any group checkbox.
    return <View style={styles.volume}>
      {row}
      <View pointerEvents="box-none" style={[styles.volumeControls, !ring && styles.beforeMarker]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${folded ? 'Expand' : 'Collapse'} ${name}`}
          accessibilityState={{ expanded: !folded }} hitSlop={8} style={styles.arrow}
          onPress={sweep.guard(() => setCollapsed((was) => {
            const next = new Set(was);
            if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
            return next;
          }))}>
          <Icon name={folded ? 'next' : 'down'} color={INK.quiet} size={20} strokeWidth={2} />
        </Pressable>
        {ring}
      </View>
    </View>;
  };

  const { ref: sweepRef, ...sweepList } = sweep.list;
  // The native sheet can be much narrower than the landscape window. Its
  // measured width decides whether chapters and controls fit side by side.
  const compact = useContext(CompactSelection);
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const columns = !!plan && compact && width >= 2 * MIN_DOWNLOAD_COLUMN * Math.max(1, fontScale);
  const [room, setRoom] = useState(Infinity);
  const [detailsHeight, setDetailsHeight] = useState(0);
  const [bulkHeight, setBulkHeight] = useState(0);
  const details = <View style={styles.lines} onLayout={event => setDetailsHeight(event.nativeEvent.layout.height)}>
    {model ? <Text style={styles.voice}>Model · {PROVIDER_LABELS[choice.provider]} · {model}</Text> : null}
    <View style={styles.line}>
      <Text style={[styles.voice, styles.grow]}>Voice · {name || 'Choose a voice in the player'}</Text>
      {switchable.some((entry) => entry.value !== shownKey) ? <View style={styles.switchVoice}>
        <ChoiceMenu label="Switch voice" choices={switchable} chosen={shownKey} onChoose={switchTo}>
          <View style={styles.switchWords}><Text style={link}>Switch voice</Text></View>
        </ChoiceMenu>
      </View> : null}
    </View>
    {downloads.downloadError() ? <Text style={styles.error}>{downloads.downloadError()}</Text> : null}
    {plan && !progressReady ? <Text style={styles.secondary}>Checking saved downloads…</Text> : null}
    {plan ? <View style={styles.line}>
      <Text style={[styles.secondary, styles.grow]}>{manage ? `${downloads.formatBytes(keptBytes)} saved` : chapterCount(completed, 'downloaded', unit)}</Text>
      {!manage && manageable ? <Pressable accessibilityRole="button" onPress={() => onManage(true)} hitSlop={8} style={styles.manage}>
        <Text style={link}>Manage downloads</Text><Icon name="next" color={accent.reading} size={16} strokeWidth={2} />
      </Pressable> : null}
    </View> : null}
    {status ? <View style={styles.line}>
      <Text style={[styles.secondary, styles.grow]}>{stateLine(status, unit)}{status.error ? `\n${status.error}` : ''}</Text>
      {status.state === 'done' ? status.failed.length ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => downloads.toggleTask(status)}>
        <Text style={link}>Retry failed</Text>
      </Pressable> : null : <Pressable accessibilityRole="button" hitSlop={8} onPress={() => downloads.toggleTask(status)}>
        <Text style={link}>{downloads.goesOn(status) ? 'Pause all' : 'Resume all'}</Text>
      </Pressable>}
    </View> : null}
  </View>;
  const bulk = manage && totalBytes > 0 ? <View onLayout={event => setBulkHeight(event.nativeEvent.layout.height)}>
    <DrawerRow>
      <View style={styles.deletes}>
        <Pressable accessibilityRole="button" onPress={deleteEverything} hitSlop={DELETE_SLOP} style={({ pressed }) => pressed && styles.pressed}>
          <DrawerRowText style={styles.destructive}>Delete all audio</DrawerRowText>
        </Pressable>
        {canDeleteOthers ? <Pressable accessibilityRole="button" onPress={deleteOtherVoices} hitSlop={DELETE_SLOP} style={({ pressed }) => [styles.grow, pressed && styles.pressed]}>
          <DrawerRowText style={[styles.destructive, styles.trailing]}>Delete all other voices audio</DrawerRowText>
        </Pressable> : null}
      </View>
    </DrawerRow>
  </View> : null;
  // In one column keep details pinned only if a chapter still fits below.
  const pinned = !columns && room >= detailsHeight + (bulk ? bulkHeight : 0) + DRAWER_LIST.rowHeight;
  return <View style={[styles.page, columns && styles.columns]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={styles.page} onLayout={event => setRoom(event.nativeEvent.layout.height)}>
      {plan && pinned ? details : null}
      {!plan ? <ScrollView>
        {details}
        <View style={styles.preparing}>
          {state?.state !== 'failed' ? <ActivityIndicator /> : null}
          <Text style={styles.secondary}>{state?.error ?? 'Loading contents…'}</Text>
          {state?.state === 'failed' ? <Pressable onPress={() => downloads.requestPlan(document, title)}><Text style={link}>Try again</Text></Pressable> : null}
        </View>
        {bulk}
      </ScrollView> : <GestureDetector gesture={sweep.gesture}>
        {/* openAt is read on mount. Only the first page reply can reposition the list. */}
        <DrawerList key={visiblePlace ? 'measured' : 'initial'} testID="download-chapters" {...sweepList} listRef={sweepRef} data={visible} openAt={hereIndex > 0 ? hereIndex : null} style={styles.list}
          keyExtractor={(c) => c.id} renderItem={({ item }) => chapterRow(item)}
          ListHeaderComponent={!columns && !pinned ? <>{details}{bulk}</> : undefined}
          ListEmptyComponent={!manage ? <Text style={[styles.secondary, styles.empty]}>No readable text in this document.</Text> : undefined} />
      </GestureDetector>}
      {plan && pinned ? bulk : null}
    </View>
    <View style={columns ? styles.summaryColumn : undefined}>
      {columns ? <ScrollView style={styles.page}>{details}{bulk}</ScrollView> : null}
      {savedOnly && !manage ? <Text style={[styles.secondary, styles.empty]}>Only saved audio is available for this voice.</Text>
        : <SelectionButton action={manage ? 'Delete' : 'Download'} count={chosen.length} onPress={act}
            disabled={!progressReady || !downloads.downloadsReady() || !choice.voice || !!downloads.downloadError()} />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  // Leave the selection action at the bottom whatever the list holds.
  page: { flex: 1 },
  columns: { flexDirection: 'row' },
  summaryColumn: { width: '50%' },
  lines: { gap: 4, paddingBottom: 8, paddingLeft: DRAWER.row.textInset, paddingRight: DRAWER.row.inset },
  line: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 96 },
  voice: { ...TEXT.subhead, color: INK.text },
  secondary: { ...TEXT.footnote, color: INK.quiet },
  error: { ...TEXT.footnote, color: INK.text },
  link: { ...TEXT.subhead, flexShrink: 1 },
  manage: { alignItems: 'center', flexDirection: 'row', gap: 2, maxWidth: '100%' },
  // The menu's words, pressable a little either side as Manage downloads is (`hitSlop` 8), without moving the line.
  switchVoice: { margin: -8, maxWidth: '100%' },
  switchWords: { padding: 8 },
  preparing: { alignItems: 'center', gap: 14, padding: 20 },
  // Fills what the lines and the button leave it, so the button is at the drawer's bottom.
  list: { flexGrow: 1 },
  empty: { paddingLeft: DRAWER.row.textInset, paddingTop: 12 },
  count: { ...TEXT.footnote, color: INK.quiet },
  volume: { justifyContent: 'center' },
  volumeControls: { position: 'absolute', top: 0, bottom: 0, end: 0, paddingStart: 8, paddingEnd: DRAWER.row.inset,
    flexDirection: 'row', alignItems: 'center', gap: DRAWER.row.gap / 2 },
  beforeMarker: { end: MARKER_WIDTH + DRAWER.row.gap / 2 },
  arrow: { alignItems: 'center', height: 44, justifyContent: 'center', width: MARKER_WIDTH },
  circle: { alignItems: 'center', borderRadius: 12, borderWidth: 1.5, height: MARKER_WIDTH, justifyContent: 'center', width: MARKER_WIDTH },
  column: { width: MARKER_WIDTH },
  destructive: { color: INK.attention },
  // Delete all audio at the row's left, Delete all other voices audio at its right end (#586).
  deletes: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between' },
  trailing: { textAlign: 'right' },
  pressed: { opacity: 0.65 },
});
