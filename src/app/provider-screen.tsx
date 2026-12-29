/**
 * Enablement locks credentials. Fish Audio and OpenRouter Models and Voice sources stay adjustable.
 *
 * Laid out as design 0041 lays out every setting that freezes others: the switch
 * first, its label fixed at `Enabled` with what is happening now on the line
 * under it, `Test connection` beside it in the same card, and the outcome of
 * either under that card. Enabling and testing end in the same result, so the
 * result sits directly beneath both. The fields follow as rows of their own card,
 * then Fish Audio's voice sources, and Downloads (#64) last on every page, which
 * the switch does not freeze.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import type { ProviderId } from '../core/providers/types';
import { useFishModels } from './use-fish-models';
import { useOpenRouterModels } from './use-openrouter-models';
import { useHeldReading } from './reading-host';
import { ActionRow, DetailRow, FieldRow, Footnote, HeaderButton, SettingsGroup, SettingsPage, SwitchRow, TextRow, ValueRow, type Choice } from './controls';
import type { ScreenProps } from './routes';
import { useShell } from './routes';
import { hasProviderAddress, headersAreOffered, isOpenRouterFishModel, keyIsOffered, openRouterSources,
  PROVIDER_LABELS, SENTENCES_AT_ONCE, type AppSettings } from './settings';
import { useProviderKey, useGatewayHeaders, type ProviderSecret } from './use-provider-secrets';
import { useSecretInput } from './use-secret-input';
import { latestProviderEdit } from './provider-edits';
import { useProviderConnection } from './use-provider-connection';

/** The Sentences at once menu (#64): the bare number, as the pause menus show theirs. */
const AT_ONCE_CHOICES: readonly Choice<number>[] = SENTENCES_AT_ONCE.map((value) => ({ value, label: String(value) }));

/**
 * A credential as a field row, masked until its eye is tapped — the API key
 * and the Extra headers alike, since headers carry a gateway's credential and
 * are as hard to check by eye once typed. Its error, if saving or reading it failed, is
 * handed up rather than drawn here: it is said under the fields' card, named
 * after the field it is about (design 0041).
 */
function SecretField({ id, label, secret, locked, placeholder, onEdit, onError }: {
  id: ProviderId; label: string; secret: ProviderSecret; locked: boolean; placeholder: string;
  onEdit(): void;
  onError(label: string, error: string | null): void;
}) {
  const input = useSecretInput(id, label, secret, locked);
  const [revealed, setRevealed] = useState(false);
  useFocusEffect(useCallback(() => () => setRevealed(false), []));
  useEffect(() => { onError(label, input.error); }, [label, input.error, onError]);
  return <FieldRow label={label} value={input.value} onChangeText={(next) => {
    if (input.editable) { onEdit(); input.change(next); }
  }} secure={!revealed} editable={input.editable}
    placeholder={placeholder}
    accessory={<HeaderButton label={`${revealed ? 'Hide' : 'Show'} ${label}`}
      icon={revealed ? 'eyeOff' : 'eye'} onPress={() => setRevealed((previous) => !previous)} />} />;
}

/** Settings only changes what the next listing includes, even for the Voice in use. */
function VoiceSources({ id, disabled, enabled }: { id: 'fish' | 'openrouter'; disabled: boolean; enabled: boolean }) {
  const { settings, setSettings } = useShell();
  const model = settings.openrouter.model;
  const sources = id === 'fish' ? settings.fish : openRouterSources(settings.openrouter);
  const change = (update: Partial<Omit<AppSettings['fish'], 'model'>>) => {
    if (disabled) return;
    setSettings((previous) => {
      if (previous.enabledProviders.includes(id) !== enabled) return previous;
      if (id === 'fish') return { ...previous, fish: { ...previous.fish, ...update } };
      const router = previous.openrouter;
      if (router.model !== model) return previous;
      return { ...previous, openrouter: { ...router, sources: {
        ...router.sources, [model]: { ...openRouterSources(router), ...update },
      } } };
    });
  };
  return <SettingsGroup title="Voice sources">
    <SwitchRow label="Official voices" value={sources.includeOfficial} disabled={disabled}
      onChange={(includeOfficial) => change({ includeOfficial })} />
    {id === 'fish' ? <SwitchRow label="Your voices" value={settings.fish.includeOwn} disabled={disabled}
      onChange={(includeOwn) => change({ includeOwn })} /> : null}
    <SwitchRow label="Manual voices" value={sources.includeManual} disabled={disabled}
      onChange={(includeManual) => change({ includeManual })} />
    {sources.includeManual ? <TextRow label="Voices" value={sources.voices} editable={!disabled}
      placeholder="IDs or links, separated by spaces or commas"
      onChangeText={(voices) => change({ voices })} /> : null}
  </SettingsGroup>;
}

export function ProviderScreen({ route, navigation }: ScreenProps<'Provider'>) {
  const { id } = route.params;
  const { settings, setSettings, retrySettingsRead } = useShell();
  useEffect(() => { retrySettingsRead?.(); }, [retrySettingsRead]);
  const connection = useProviderConnection(id);
  useFocusEffect(useCallback(() => connection.clearNote, [connection.clearNote]));
  const key = useProviderKey(id), headers = useGatewayHeaders(id);
  // A transferred key can only be used at the Address it came from.
  const checkedEdit = latestProviderEdit(id);
  const protectedAddress = id === 'compatible' && settings.compatible.migratedOpenAI
    && key.presence.state !== 'absent';
  const checkingUnavailable = connection.busy || !!retrySettingsRead;
  const locked = connection.enabled || checkingUnavailable;
  // The first edit can recover settings that were unreadable at startup (#558).
  const editConfiguration = (edit: (previous: AppSettings) => AppSettings) =>
    setSettings((previous) => previous.enabledProviders.includes(id) ? previous : edit(previous));
  const reading = useHeldReading();
  const models = useFishModels(id === 'fish', settings.fish.model);
  const router = useOpenRouterModels(id === 'openrouter', settings.openrouter.model);
  const [requestedModel, setRequestedModel] = useState<string | null>(null);
  const pendingModel = reading.current?.pendingModel;
  const modelError = requestedModel && requestedModel !== settings.fish.model ? reading.current?.voiceError : null;
  const chooseModel = (model: string) => {
    if (checkingUnavailable) return;
    connection.clearNote();
    setRequestedModel(model);
    if (connection.enabled && settings.provider === 'fish' && reading.current?.opened) {
      reading.chooseVoice('fish', settings.voice, model);
      return;
    }
    setSettings((previous) => previous.enabledProviders.includes('fish') !== connection.enabled ? previous
      : { ...previous, fish: { ...previous.fish, model } });
  };
  const [secretErrors, setSecretErrors] = useState<Readonly<Record<string, string | null>>>({});
  const reportSecretError = useCallback((label: string, error: string | null) => {
    setSecretErrors((was) => (was[label] ?? null) === error ? was : { ...was, [label]: error });
  }, []);
  useLayoutEffect(() => {
    navigation.setOptions({ title: PROVIDER_LABELS[id], headerBackTitle: 'Providers', headerRight: undefined });
  }, [id, navigation]);
  const failures = Object.entries(secretErrors).flatMap(([label, error]) => error ? [`${label}: ${error}`] : []);
  return <SettingsPage>
    <SettingsGroup footer={connection.note
      ? <Footnote attention={connection.note !== 'Connection successful'}>{connection.note}</Footnote> : undefined}>
      <SwitchRow label="Enabled" accessibilityLabel={`Enable ${PROVIDER_LABELS[id]}`} value={connection.enabled}
        disabled={checkingUnavailable} onChange={connection.toggle}
        note={connection.busy ? 'Testing…' : connection.enabled
          ? id === 'fish' || id === 'openrouter' ? 'Turn off to edit the API key.' : 'Turn off to edit.'
          : undefined} />
      <ActionRow label="Test connection" disabled={checkingUnavailable} onPress={() => void connection.test()} />
    </SettingsGroup>
    <SettingsGroup footer={<>
      {protectedAddress && !locked ? <Footnote>Clear the OpenAI API key before changing the Address.</Footnote> : null}
      {failures.map((line) => <Footnote key={line} attention>{line}</Footnote>)}
      {router.loading ? <Footnote>Loading Models…</Footnote> : null}
      {router.note ? <Footnote attention>{router.note}</Footnote> : null}
      {id === 'fish' ? <>
        <Footnote>Fish Audio determines the free Model’s availability and terms. It retains your text and has no speed guarantee. Paid Models use your Fish Audio credit.</Footnote>
        {models.failed ? <Footnote attention>Additional Models could not be loaded. Reopen this page to try again.</Footnote> : null}
        {modelError ? <Footnote attention>{modelError}</Footnote> : null}
      </> : null}
    </>}>
      {hasProviderAddress(id) ? <FieldRow label="Address" value={settings[id].baseURL}
        onChangeText={(baseURL) => {
          if (protectedAddress || locked) return;
          // An input event can still hold the pre-save answer (#843).
          if (id === 'compatible' && settings.compatible.migratedOpenAI && latestProviderEdit(id) !== checkedEdit) return;
          editConfiguration((previous) => {
            if (id === 'local') return { ...previous, local: { ...previous.local, baseURL } };
            // providerSettings trims this field. Keep the recording catalogue for an unchanged Address (#964).
            if (previous.compatible.migratedOpenAI && baseURL.trim() === previous.compatible.baseURL) return previous;
            return { ...previous, savedCompatible: undefined, compatible: { baseURL, model: previous.compatible.model },
              ...(previous.compatible.migratedOpenAI && previous.provider === 'compatible' && !previous.savedCompatible
                ? { provider: 'openai-official' as const } : {}) };
          });
        }}
        editable={!locked && !protectedAddress} keyboard="url" placeholder="https://" /> : null}
      {id === 'cloudflare' ? <FieldRow label="Account ID" value={settings.cloudflare.accountId} editable={!locked}
        onChangeText={(accountId) => editConfiguration((previous) => ({ ...previous, cloudflare: { accountId } }))} /> : null}
      {keyIsOffered(id) ? <SecretField key={`${id}:key`} id={id} label={id === 'cloudflare' ? 'API Token' : 'API key'} secret={key} locked={locked}
        placeholder="Not set" onEdit={connection.clearNote} onError={reportSecretError} /> : null}
      {id === 'fish' ? <ValueRow label="Model" choices={models.choices} chosen={pendingModel ?? settings.fish.model}
        disabled={checkingUnavailable} onChoose={chooseModel} /> : null}
      {id === 'openrouter' && (router.choices.length
        ? <ValueRow label="Model" choices={router.choices} chosen={settings.openrouter.model} disabled={!!retrySettingsRead}
            onChoose={(model) => setSettings((previous) => ({ ...previous, openrouter: { ...previous.openrouter, model } }))} />
        : <DetailRow label="Model" value={settings.openrouter.model} />)}
      {router.note ? <ActionRow label="Retry" onPress={router.retry} /> : null}
      {id === 'azure' ? <FieldRow label="Region" value={settings.azure.region} editable={!locked} placeholder="eastasia"
        onChangeText={(region) => editConfiguration((previous) => ({ ...previous, azure: { region } }))} /> : null}
      {id === 'compatible' ? <FieldRow label="Model" value={settings.compatible.model} editable={!locked}
        placeholder="tts-1"
        onChangeText={(model) => editConfiguration((previous) => ({ ...previous, compatible: { ...previous.compatible, model } }))} /> : null}
      {headersAreOffered(id) ? <SecretField key={`${id}:headers`} id={id} label="Extra headers" secret={headers} locked={locked}
        placeholder="Name: value; Name: value" onEdit={connection.clearNote} onError={reportSecretError} /> : null}
    </SettingsGroup>
    {id === 'fish' || (id === 'openrouter' && isOpenRouterFishModel(settings.openrouter.model))
      ? <VoiceSources key={id === 'fish' ? id : settings.openrouter.model} id={id}
          disabled={id === 'fish' ? checkingUnavailable : !!retrySettingsRead} enabled={connection.enabled} /> : null}
    {/* Last on every page, Fish Audio's included: it is how the provider is
        used rather than how it is reached. Never frozen: it changes how fast a
        download goes and nothing about the connection the switch checked. */}
    <SettingsGroup title="Downloads">
      <ValueRow label="Sentences at once" choices={AT_ONCE_CHOICES} chosen={settings.sentencesAtOnce[id]}
        onChoose={(count) => setSettings((previous) => ({ ...previous, sentencesAtOnce: { ...previous.sentencesAtOnce, [id]: count } }))} />
    </SettingsGroup>
  </SettingsPage>;
}
