import { encodeEdition } from './frames.js';
import {
  BILINGUAL_PROFILE,
  BILINGUAL_PROFILE_ALIASES,
  partialLanguageUnits,
  normalizeLanguage,
} from './languages.js';

const profiles = new Map([
  ['field', {
    label: 'Field delivery',
    note: 'Cover, then individual columns with a short interval.',
    gap: 160, slice: 256, pause: 8,
  }],
  ['narrow', {
    label: 'Narrow crossing',
    note: 'Small writes spread each column over multiple reads.',
    gap: 95, slice: 47, pause: 17,
  }],
  ['bundle', {
    label: 'Grouped mail',
    note: 'The cover travels first, all remaining cards travel together.',
    gap: 250, slice: Infinity, pause: 0,
  }],
  ['extract', {
    label: 'Short dispatch',
    note: 'The final required column is available as a digest only.',
    gap: 95, slice: 211, pause: 7,
  }],
  ['broken', {
    label: 'Interrupted crossing',
    note: 'The body closes in the middle of the second column.',
    gap: 120, slice: 111, pause: 7,
  }],
]);

// Alternate encodings kept out of the original five-profile contract but
// available to callers and to the desk profile picker as language deliveries.
const languageProfiles = new Map([
  [BILINGUAL_PROFILE, {
    id: BILINGUAL_PROFILE,
    label: 'Bilingual interleaving',
    note: 'English and Chinese paragraphs arrive interleaved; the selected English of the final required column stops halfway before the seal.',
    gap: 42,
    slice: 96,
    pause: 6,
    mode: 'paragraphs',
    partial: { column: 'last-required', lang: 'en', ratio: 0.5 },
  }],
]);

for (const alias of BILINGUAL_PROFILE_ALIASES) {
  if (alias !== BILINGUAL_PROFILE) {
    languageProfiles.set(alias, { ...languageProfiles.get(BILINGUAL_PROFILE), id: alias });
  }
}

export function listProfiles() {
  return Array.from(profiles, ([id, profile]) => ({
    id,
    label: profile.label,
    note: profile.note,
  }));
}

export function listLanguageProfiles() {
  return Array.from(languageProfiles.values(), profile => ({
    id: profile.id,
    label: profile.label + (profile.id === BILINGUAL_PROFILE ? '' : ' (' + profile.id + ')'),
    note: profile.note,
    languageMode: profile.mode,
  }));
}

export function resolveProfile(profileId) {
  if (profiles.has(profileId)) {
    return { id: profileId, profile: profiles.get(profileId), kind: 'classic' };
  }
  if (languageProfiles.has(profileId)) {
    const profile = languageProfiles.get(profileId);
    return { id: BILINGUAL_PROFILE, profile, kind: 'language' };
  }
  throw new RangeError('Unknown delivery profile ' + profileId);
}

function selectColumns(edition, profile) {
  if (profile !== 'extract') {
    return edition.cards;
  }
  const omitted = edition.cards.filter(card => card.required).at(-1);
  return edition.cards.filter(card => card !== omitted);
}

function splitWrites(frame, profile, interrupted) {
  const writes = [];
  const limit = interrupted
    ? Math.max(1, Math.floor(frame.bytes.length / 2))
    : frame.bytes.length;
  for (let start = 0; start < limit; start += profile.slice) {
    const end = Math.min(start + profile.slice, limit);
    writes.push({
      part: frame.id,
      kind: frame.kind,
      delay: start === 0 ? profile.gap : profile.pause,
      bytes: frame.bytes.subarray(start, end),
      final: end === frame.bytes.length,
    });
  }
  return writes;
}

function groupBody(writes) {
  const body = writes.slice(1);
  const bytes = Buffer.concat(body.map(write => write.bytes));
  return [
    writes[0],
    {
      part: 'body',
      kind: 'bundle',
      delay: body[0].delay,
      bytes,
      final: true,
    },
  ];
}

function finalizeSteps(delivery, profileId) {
  delivery[0].delay = 0;
  let offset = 0;
  let elapsed = 0;
  const steps = delivery.map((write, index) => {
    const start = offset;
    elapsed += write.delay;
    offset += write.bytes.byteLength;
    return {
      ...write,
      index,
      start,
      end: offset,
      scheduled: elapsed,
    };
  });
  return {
    profile: profileId,
    bytes: offset,
    steps,
    sealed: true,
    duration: elapsed,
  };
}

// Build the interleaved paragraph delivery. The target column's selected
// language is thinned to a prefix of its paragraphs while every other language
// stays complete; the seal still accounts for every column shell.
function compileLanguageDelivery(edition, requestedId, profile) {
  const cards = edition.cards;
  const pieces = encodeEdition(edition, cards, profile.mode);
  const target = profile.partial;
  const targetCard = target.column === 'last-required'
    ? cards.filter(card => card.required).at(-1)
    : cards.find(card => card.id === target.column);
  if (!targetCard) {
    throw new RangeError('Partial-language column is outside this edition');
  }
  const targetLang = normalizeLanguage(target.lang, targetCard.languages);
  const keptUnits = partialLanguageUnits(targetCard, targetLang, target.ratio, targetCard.languages);
  const kept = new Set(keptUnits.map(unit => unit.lang + ':' + unit.index));
  const deliveredTarget = keptUnits.filter(unit => unit.lang === targetLang).length;
  const selectedPieces = pieces.filter(piece => {
    if (piece.kind !== 'paragraph' || piece.column !== targetCard.id) {
      return true;
    }
    return kept.has(piece.lang + ':' + piece.index);
  });
  const writes = [];
  for (const frame of selectedPieces) {
    writes.push(...splitWrites(frame, profile, false));
  }
  return {
    edition: edition.id,
    ...finalizeSteps(writes, requestedId),
    languageMode: profile.mode,
    partialLanguage: {
      column: targetCard.id,
      lang: targetLang,
      expected: targetCard.localizations[targetLang].body.length,
      delivered: deliveredTarget,
      keptUnits: kept.size,
    },
  };
}

export function compileDelivery(edition, profileId) {
  const resolved = resolveProfile(profileId);
  if (resolved.kind === 'language') {
    return compileLanguageDelivery(edition, profileId, resolved.profile);
  }
  const profile = resolved.profile;
  const cards = selectColumns(edition, profileId);
  const frames = encodeEdition(edition, cards);
  const writes = [];
  for (const [index, frame] of frames.entries()) {
    const cut = profileId === 'broken' && index === Math.min(2, cards.length);
    writes.push(...splitWrites(frame, profile, cut));
    if (cut) {
      break;
    }
  }
  const delivery = profileId === 'bundle' ? groupBody(writes) : writes;
  return {
    edition: edition.id,
    ...finalizeSteps(delivery, profileId),
    sealed: profileId !== 'broken',
  };
}
