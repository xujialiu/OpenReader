/** Local persistence only; this is not the shared sync format. Secrets never enter it. */
import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { readHighlightColours } from '../renderer/highlight-colours';
import { FONT_SIZES, readLineSpacing, READING_FONTS, TEXT_ALIGNMENTS, type FontSize, type ReadingFont, type TextAlignment } from '../renderer/highlighter';
import { readMarginSetting } from '../renderer/margins';
import { parseLookupSettings } from '../translation/settings';
import { CONSENT_KEY } from './consent';
import { readLocalRecord } from './local-record';
import { type AppSettings, DEFAULT_SETTINGS, DRAWER_HEIGHTS, isOpenRouterFishModel, isProviderId, LINE_POSITIONS, PARAGRAPH_PAUSES_MS, SCROLLINGS, type Scrolling, SENTENCE_PAUSES_MS, SENTENCES_AT_ONCE } from './settings';
import { OPENAI_ADDRESS } from '../core/providers/recording';

const SETTINGS_FILE = 'settings.json';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const object = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
const string = (value: unknown, fallback: string) => typeof value === 'string' ? value : fallback;

/**
 * The two ids ADR 0029 retired, and what they become.
 *
 * `Serif` was `Georgia, "Times New Roman", serif` and `Sans-serif` was
 * `Helvetica, Arial, sans-serif`, so each migrates to the face its own stack
 * already named first and an owner's book keeps rendering exactly as it did.
 */
const RETIRED_FONTS: Readonly<Record<string, ReadingFont>> = { serif: 'georgia', sans: 'helvetica' };

function readFont(value: unknown): AppSettings['appearance']['font'] {
  if (typeof value !== 'string') return DEFAULT_SETTINGS.appearance.font;
  if (READING_FONTS.some((font) => font.id === value)) return value as ReadingFont;
  return RETIRED_FONTS[value] ?? DEFAULT_SETTINGS.appearance.font;
}

/**
 * A size on the ladder, or the default. Nothing is converted: a percentage saved
 * by the build before ADR 0030 is simply not a size, and the app has not been
 * released, so the setting falls back to the current default.
 */
function readSize(value: unknown): FontSize {
  return FONT_SIZES.find((size) => size === value) ?? DEFAULT_SETTINGS.appearance.size;
}

/** One of the two, or Justify: a file written before ADR 0034 has none, and reads as a new install does. */
function readTextAlignment(value: unknown): TextAlignment {
  return TEXT_ALIGNMENTS.find((alignment) => alignment === value) ?? DEFAULT_SETTINGS.appearance.textAlignment;
}

/** A pause General offers, or the default: nothing else is a value the menu could show as chosen. */
function readPause(value: unknown, offered: readonly number[], fallback: number): number {
  return offered.find((ms) => ms === value) ?? fallback;
}

/** A Line Position General offers, or the middle, for the same reason (#71). Nothing is converted: the app is unreleased. */
function readLinePosition(value: unknown): number {
  return LINE_POSITIONS.find((percent) => percent === value) ?? DEFAULT_SETTINGS.following.linePosition;
}

/** A Drawer Height General offers, or half the screen, for the same reason (#117). Nothing is converted: the app is unreleased. */
function readDrawerHeight(value: unknown): number {
  return DRAWER_HEIGHTS.find((percent) => percent === value) ?? DEFAULT_SETTINGS.drawerHeight;
}

/** A way of scrolling General offers, or By line, the default, for the same reason (#71). */
function readScrolling(value: unknown): Scrolling {
  return SCROLLINGS.find((scrolling) => scrolling === value) ?? DEFAULT_SETTINGS.following.scrolling;
}

/** Each Provider's number of sentences at once if the menu offers it, else that Provider's default (#64). */
function readSentencesAtOnce(value: unknown): AppSettings['sentencesAtOnce'] {
  const saved = object(value);
  return Object.fromEntries(Object.entries(DEFAULT_SETTINGS.sentencesAtOnce).map(([id, fallback]) =>
    [id, SENTENCES_AT_ONCE.find((n) => n === saved[id]) ?? fallback])) as AppSettings['sentencesAtOnce'];
}

function readOpenRouter(value: unknown): AppSettings['openrouter'] {
  const saved = object(value);
  const sources: AppSettings['openrouter']['sources'] = {};
  for (const [model, entry] of Object.entries(object(saved.sources))) {
    if (!isOpenRouterFishModel(model) || !isRecord(entry)) continue;
    sources[model] = {
      includeOfficial: entry.includeOfficial !== false,
      includeManual: entry.includeManual === true,
      voices: string(entry.voices, ''),
    };
  }
  return { model: string(saved.model, '').trim(), activeModel: string(saved.activeModel, '').trim(), sources };
}

/** Explicit projection also prevents legacy credential fields from being persisted. */
export function parseSettings(value: unknown): AppSettings {
  const root = object(value);
  const data = object(root.settings ?? value);
  const compatible = object(data.compatible), local = object(data.local), azure = object(data.azure);
  const fish = object(data.fish), appearance = object(data.appearance), sync = object(data.sync), pauses = object(data.pauses);
  const following = object(data.following);
  return {
    lookup: parseLookupSettings(data.lookup),
    // A saved Voice still plays through Download → Switch voice, even without an active Provider.
    provider: data.provider === 'openai-official' && string(data.voice, '').trim() ? data.provider
      : typeof data.provider === 'string' && isProviderId(data.provider) ? data.provider : DEFAULT_SETTINGS.provider,
    voice: string(data.voice, ''),
    ...(data.savedCompatible === true && data.provider === 'compatible' && compatible.migratedOpenAI === true &&
      compatible.baseURL === OPENAI_ADDRESS ? { savedCompatible: true } : {}),
    // Only this version knows explicit enablement. Older configurations migrate disabled.
    enabledProviders: root.version === 1 && Array.isArray(data.enabledProviders)
      ? [...new Set(data.enabledProviders.filter((id): id is AppSettings['provider'] => typeof id === 'string' && isProviderId(id)))] : [],
    compatible: { baseURL: string(compatible.baseURL, ''), model: string(compatible.model, ''),
      ...(compatible.migratedOpenAI === true && compatible.baseURL === OPENAI_ADDRESS ? { migratedOpenAI: true } : {}) },
    azure: { region: string(azure.region, '') },
    cloudflare: { accountId: string(object(data.cloudflare).accountId, '') },
    openrouter: readOpenRouter(data.openrouter),
    local: { engine: string(local.engine, DEFAULT_SETTINGS.local.engine), baseURL: string(local.baseURL, DEFAULT_SETTINGS.local.baseURL) },
    fish: { model: string(fish.model, '').trim() || DEFAULT_SETTINGS.fish.model,
      includeOfficial: typeof fish.includeOfficial === 'boolean' ? fish.includeOfficial : true,
      includeOwn: fish.includeOwn === true, includeManual: fish.includeManual === true, voices: string(fish.voices, '') },
    rate: typeof data.rate === 'number' && Number.isFinite(data.rate) && data.rate >= 0.5 && data.rate <= 4 ? data.rate : DEFAULT_SETTINGS.rate,
    theme: data.theme === 'dark' || data.theme === 'light' ? data.theme : 'system',
    shareHighlights: data.shareHighlights !== false,
    doubleTapToChooseSentence: data.doubleTapToChooseSentence === true,
    savePositionWhilePaused: typeof data.savePositionWhilePaused === 'boolean' ? data.savePositionWhilePaused : DEFAULT_SETTINGS.savePositionWhilePaused,
    stripBrackets: data.stripBrackets !== false,
    // Kept exactly as it was typed, including a list that does not validate: the
    // owner edits this with the setting off, and a half-finished edit that the
    // app silently replaced on the way to disk would be an edit they never made.
    // Nothing guesses from it either — `prepareSpeechText` strips nothing at all
    // when the list is invalid.
    bracketPairs: string(data.bracketPairs, DEFAULT_SETTINGS.bracketPairs),
    pauses: {
      sentenceMs: readPause(pauses.sentenceMs, SENTENCE_PAUSES_MS, DEFAULT_SETTINGS.pauses.sentenceMs),
      paragraphMs: readPause(pauses.paragraphMs, PARAGRAPH_PAUSES_MS, DEFAULT_SETTINGS.pauses.paragraphMs),
    },
    following: { scrolling: readScrolling(following.scrolling), linePosition: readLinePosition(following.linePosition) },
    drawerHeight: readDrawerHeight(data.drawerHeight),
    sentencesAtOnce: readSentencesAtOnce(data.sentencesAtOnce),
    appearance: {
      font: readFont(appearance.font),
      size: readSize(appearance.size),
      lineSpacing: readLineSpacing(appearance.lineSpacing),
      removeBookIndents: typeof appearance.removeBookIndents === 'boolean'
        ? appearance.removeBookIndents : DEFAULT_SETTINGS.appearance.removeBookIndents,
      ...readMarginSetting(appearance.margins, appearance.marginsUnit),
      textAlignment: readTextAlignment(appearance.textAlignment),
      // Blue for a file written before #118, and each level's colour and
      // opacity read on their own, so a half-written one keeps what it has.
      highlight: readHighlightColours(appearance.highlight),
    },
    // The switch is read as written: it was turned on after a check passed,
    // and the next launch syncs without checking again (issue #20).
    sync: { url: string(sync.url, ''), username: string(sync.username, ''), enabled: sync.enabled === true },
    // The recipients the owner allowed (#109): kept as written, once each. A file
    // written before them has none, and every service is asked about afresh.
    consent: Array.isArray(data.consent)
      ? [...new Set(data.consent.filter((key): key is string => typeof key === 'string' && key !== 'provider:openai-official' && CONSENT_KEY.test(key)))] : [],
  };
}

type UpgradeStage = 'copy' | 'clear' | 'cleanup';
export class OpenAIUpgradeRequired extends Error {}

export function readSettingsRecord() {
  const text = readLocalRecord(new File(Paths.document, SETTINGS_FILE));
  if (text === null) return null;
  // Reject unsupported files before inspecting upgrade fields. A migration
  // can change credentials before the first settings edit (#619).
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || (raw.version !== undefined && raw.version !== 1)) {
    throw new Error('Unsupported settings file');
  }
  const data = raw.version === undefined && !('settings' in raw) ? raw : raw.settings;
  if (!isRecord(data)) throw new Error('Invalid settings record');
  const stage = raw.openaiUpgrade;
  if (stage !== undefined && stage !== 'copy' && stage !== 'clear' && stage !== 'cleanup') throw new Error('Unknown settings upgrade');
  const legacy = 'openai' in data || (Array.isArray(data.enabledProviders) && data.enabledProviders.includes('openai-official'));
  return { raw, data, stage: stage as UpgradeStage | undefined, legacy };
}

export function readSettings(): AppSettings {
  const record = readSettingsRecord();
  if (record?.stage || record?.legacy) throw new OpenAIUpgradeRequired();
  return record ? parseSettings(record.raw) : DEFAULT_SETTINGS;
}
export function writeSettings(settings: AppSettings, openaiUpgrade?: UpgradeStage): void {
  const clean = parseSettings({ version: 1, settings: { ...settings,
    appearance: { ...settings.appearance, marginsUnit: settings.appearance.marginsUnit ?? 'percent' },
  } });
  // File.write truncates before a failed write; moveSync(overwrite) deletes the
  // destination first. Neither preserves the last saved settings on failure (#186).
  if (!offlineNative) throw new Error('Atomic settings storage is unavailable.');
  offlineNative.writeJson(new File(Paths.document, SETTINGS_FILE).uri, JSON.stringify({ version: 1, settings: clean, openaiUpgrade }));
}
