/**
 * **Voice**: the Voices the owner can actually use, and nothing else (ADR 0020).
 *
 * A service that has not been given its key or its address cannot say what Voices
 * it has, so it is not listed at all — and if none has been set up, the list is
 * empty apart from a line pointing at Settings.
 *
 * **The alternative was to list everything and grey out what is not ready**, so
 * that someone could see other services exist. It was turned down: this app is for
 * one owner, who knows what they have signed up for, and a list mostly full of
 * things that cannot be picked is a worse list than a short one that works. The
 * cost is that nothing here advertises a service that has not been configured —
 * discovering what is supported happens in Settings. That is the owner's decision
 * and the design file carries the argument; it is not to be re-litigated by adding
 * the greyed-out rows back.
 *
 * ## Fish Audio and OpenRouter add a Model menu immediately after Provider
 *
 * Provider, optional Model, Language and Voice each open the system's menu
 * (#232). OpenAI Compatible reports `mul` for every Voice. Language has **one entry
 * reading "Multilingual"** rather than being skipped, so that choosing a Voice
 * is the same act whoever is speaking (`voices.ts` is the grouping, the names
 * and the order, and the argument for each).
 *
 * Every Enabled Provider is asked for its Voices when the app starts (#24, ADR
 * 0033), not when it is tapped here. A Voice list is a request against the
 * owner's own account (philosophy rule 4), and it is held for as long as the app
 * is open because Speechify paginates and Fish merges up to three sources.
 *
 * **What is chosen here is the Voice** (ADR 0089): the one every Document is
 * read in, this one and every other, from the moment it is chosen.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import type { ProviderId } from '../core/providers/types';

import { Drawer, DrawerFooter, DrawerMenuRow, DrawerRow, DrawerRowText, DrawerScroll } from './drawer';
import { isOpenRouterFishModel, PROVIDER_LABELS, type AppSettings } from './settings';
import { useFishModels } from './use-fish-models';
import { useOpenRouterModels } from './use-openrouter-models';
import type { VoiceLists } from './use-voices';
import { voiceSourceNote } from './voice-lists';
import { levelOfVoice, voiceLevels } from './voices';

export interface VoiceSheetProps {
  visible: boolean;
  onClose(): void;
  settings: AppSettings;
  lists: VoiceLists;
  pending?: { provider: ProviderId; voice: string; fishModel?: string } | null;
  error?: string | null;
  /** Read with this Provider and this Voice. Both at once: a Voice belongs to exactly one Provider (CONTEXT.md). */
  onChoose(provider: ProviderId, voice: string, fishModel?: string): void;
}

/**
 * On the phone's own sheet since #117 (ADR 0066). The picker inside it is
 * **mounted when it opens** (the sheet mounts its content on presenting it),
 * which is how it starts on the Provider in use without an effect that resets
 * two states as the sheet appears. A picker that kept its state between opens
 * would show whatever was last looked at rather than what is reading.
 */
export function VoiceSheet({ visible, onClose, ...props }: VoiceSheetProps) {
  return (
    <Drawer visible={visible} title="Voice" onClose={onClose}>
      <DrawerScroll><VoicePicker {...props} /></DrawerScroll>
    </Drawer>
  );
}

/**
 * Each row opens the system's menu (ADR
 * 0035); what is said about them is the footer under them (#117). Provider and
 * Language replaced a row of Providers that wrapped and a row of locales that
 * scrolled sideways (#117); Voice replaced a plain list of the Language's Voices
 * under the two, so the one choice is made one way at every level (#232).
 */
function VoicePicker({ settings, lists, onChoose, pending, error }: Omit<VoiceSheetProps, 'visible' | 'onClose'>) {
  /** Which Provider's Voices are being looked at. The one in use, until another is chosen. */
  const [looking, setLooking] = useState<ProviderId>(lists.enabled?.includes(settings.provider) ? settings.provider : lists.enabled?.[0] ?? settings.provider);
  /** Which locale is open. Null means none has been chosen yet, and the Voice in use decides. */
  const [locale, setLocale] = useState<string | null>(null);

  // OpenRouter Models are always drafts here. Standalone Fish has a draft
  // only when browsing from another Provider (ADR 0105).
  const [draft, setDraft] = useState<string | null>(null);
  const enabled = lists.enabled;
  if (enabled.length && !enabled.includes(looking)) {
    setLooking(enabled[0]);
    setDraft(null);
    setLocale(null);
  }
  const fish = looking === 'fish' && enabled.includes('fish');
  const models = useFishModels(fish, settings.fish.model);
  const pendingModel = pending?.provider === 'fish' ? pending.fishModel : undefined;
  const fishModel = pendingModel ?? draft ?? settings.fish.model;
  const changingModelOnly = !!pendingModel && settings.provider === 'fish' && pending?.voice === settings.voice;
  const router = looking === 'openrouter' && enabled.includes(looking);
  const routerModel = router ? draft ?? settings.openrouter.model : undefined;
  const catalogue = useOpenRouterModels(router, routerModel ?? '');
  const source = fish ? settings.fish : routerModel ? settings.openrouter.sources[routerModel] : undefined;
  const noSource = voiceSourceNote(settings, looking, routerModel);
  const canList = enabled.includes(looking) && (!router || catalogue.available) && !noSource;
  const voices = canList ? lists.voicesOf(looking, routerModel) : null;
  const levels = useMemo(() => voiceLevels(voices ?? []), [voices]);
  const inUse = !settings.savedCompatible && looking === settings.provider ? levelOfVoice(levels, settings.voice) : null;
  /**
   * The level shown: the one chosen, or else the one the Voice in use is in.
   * The level in use can be the fortieth of them — Fish Audio publishes voices
   * in forty-odd locales — so the Language row opens on it rather than on
   * "Multilingual". Same reason the contents list opens at the chapter being
   * read: a picker that opens somewhere else does not show you what you have
   * chosen.
   */
  const open = locale && levels.some((level) => level.locale === locale) ? locale : inUse ?? levels[0]?.locale ?? null;
  const shown = useMemo(() => levels.find((level) => level.locale === open)?.voices ?? [], [levels, open]);
  /** A Voice of this Provider and Language is being got ready (`pending`), so the row shows it with the spinner. */
  const waiting = !!pending && pending.provider === looking && shown.some((voice) => voice.id === pending.voice);
  const voiceChoices = useMemo(() => shown.map((voice) => ({ value: voice.id, label: voice.label })), [shown]);

  /**
   * Opening the sheet asks the Provider in use for its Voices if no choices
   * are held. A silent startup answer with no Voices needs a retry too (#554).
   *
   * Usually it is: every enabled Provider is asked when the app starts (#24),
   * because waiting on the first tap of every fresh start was the price of the
   * old rule, that nothing was fetched before the owner opened this list. What
   * is left here is the Provider whose start-up listing failed, or is still out
   * — `ask` joins that request rather than sending another — and a Provider
   * enabled since the start.
   */
  const askRef = useRef(lists);
  useEffect(() => {
    askRef.current = lists;
  }, [lists]);
  useEffect(() => {
    // OpenRouter's refreshed Model catalogue already contains its speakers.
    // Only Fish Audio needs a separate request to list them (#954).
    const published = routerModel && !isOpenRouterFishModel(routerModel);
    if (canList && (published || !askRef.current.voicesOf(looking, routerModel)?.length)) {
      askRef.current.ask(looking, routerModel);
    }
    // On opening and when the Provider, Model or Voice sources change. Through a
    // ref because `lists` is a fresh object every render and depending on it
    // would ask again on every one of them.
  }, [looking, routerModel, canList, source]);

  /** What went wrong with the listing of the Provider looked at, and only that one (#205). */
  const note = canList ? lists.noteOf(looking, routerModel) : null;
  const retry = catalogue.note ? catalogue.retry : router && note ? () => lists.ask(looking, routerModel) : null;

  return (
    <>
      {enabled.length > 0 ? (
        <>
          <DrawerMenuRow
            label="Provider"
            choices={enabled.map((provider) => ({ value: provider, label: PROVIDER_LABELS[provider] }))}
            chosen={looking}
            onChoose={(provider) => {
              if (provider !== looking) setDraft(null);
              setLooking(provider);
              setLocale(null);
              // Only reselecting the same Provider skips the effect above.
              if (provider === looking && canList && !voices?.length) lists.ask(provider, routerModel);
            }}
          />
          {fish ? (
            <DrawerMenuRow label="Model" choices={models.choices} chosen={fishModel} busy={changingModelOnly}
              onChoose={(next) => {
                // A Voice already requested is the target even while the old one reads on.
                if (pending?.provider === 'fish') onChoose('fish', pending.voice, next);
                else if (settings.provider === 'fish') onChoose('fish', settings.voice, next);
                else setDraft(next);
              }} />
          ) : null}
          {router && catalogue.choices.length > 0 ? (
            <DrawerMenuRow label="Model" choices={catalogue.choices} chosen={routerModel ?? ''}
              onChoose={(next) => { setDraft(next); setLocale(null); }} />
          ) : null}
          {catalogue.loading ? <DrawerFooter>Loading Models…</DrawerFooter> : null}
          {catalogue.note ? <DrawerFooter attention>{catalogue.note}</DrawerFooter> : null}
          {router && catalogue.choices.length > 0 && !routerModel ? <DrawerFooter>Choose a Model to see its Voices.</DrawerFooter> : null}
          {noSource && (fish || catalogue.available) ? <DrawerFooter>{noSource}</DrawerFooter> : null}
          {levels.length > 0 && open !== null ? (
            <DrawerMenuRow
              label="Language"
              choices={levels.map((level) => ({ value: level.locale, label: level.label }))}
              chosen={open}
              onChoose={(next) => setLocale(next)}
            />
          ) : null}
          {shown.length > 0 ? (
            /*
             * The Voice in use, checked, when it is in this Language; the Voice
             * being got ready, with the spinner, while it is. On another
             * Provider or Language the row names nothing and nothing changes
             * until a Voice is chosen: picking one for the owner would change
             * the Voice by looking (#232).
             */
            <DrawerMenuRow
              label="Voice"
              choices={voiceChoices}
              chosen={waiting && pending ? pending.voice : !settings.savedCompatible && looking === settings.provider ? settings.voice : ''}
              busy={waiting && !changingModelOnly}
              onChoose={(voice) => {
                if (fish && fishModel !== settings.fish.model) onChoose('fish', voice, fishModel);
                else onChoose(looking, voice);
                if (!router) setDraft(null);
              }}
            />
          ) : null}
          {canList && lists.asking(looking, routerModel) ? <DrawerFooter>Asking {PROVIDER_LABELS[looking]} for its Voices…</DrawerFooter> : null}
        </>
      ) : (
        <DrawerFooter attention>Enable a provider in Settings to choose a voice.</DrawerFooter>
      )}

      {models.failed ? <DrawerFooter attention>Additional Models could not be loaded. Reopen Voice to try again.</DrawerFooter> : null}
      {note ? <DrawerFooter attention>{note}</DrawerFooter> : null}
      {retry ? <DrawerRow onPress={retry}><DrawerRowText>Retry</DrawerRowText></DrawerRow> : null}
      {error ? <DrawerFooter attention>{error}</DrawerFooter> : null}
    </>
  );
}
