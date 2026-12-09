// Language registry and bilingual content helpers for StreamFirst editions.
//
// An edition keeps its original English fields on each card (title, eyebrow,
// abstract, digest, body, notes). Additional localizations live under
// `translations` (or `locales`) keyed by a language id. The stream interleaves
// paragraph units from every available language while the reader always projects
// a single language back into the card's original paragraph order.

export const DEFAULT_LANGUAGE = 'en';

export const LANGUAGES = [
  { id: 'en', label: 'English', nativeLabel: 'English', htmlLang: 'en', direction: 'ltr' },
  { id: 'zh', label: '中文', nativeLabel: '简体中文', htmlLang: 'zh-Hans', direction: 'ltr' },
];

export const languageById = new Map(LANGUAGES.map(language => [language.id, language]));

export const LANGUAGE_IDS = LANGUAGES.map(language => language.id);

// Candidate profile ids that drive the interleaved bilingual dispatch. The
// canonical id is `bilingual`; the aliases keep direct API/UI callers working
// when they name the same delivery by another conventional term.
export const BILINGUAL_PROFILE = 'bilingual';
export const BILINGUAL_PROFILE_ALIASES = [
  'bilingual',
  'polyglot',
  'multilingual',
  'interleaved',
  'i18n',
  'dual-language',
];

export function isLanguageId(value) {
  return typeof value === 'string' && languageById.has(value);
}

// Accepts `en`, `en-US`, `zh`, `zh-CN`, `zh-Hans`, etc. Unknown values throw so
// the HTTP layer can answer 400/404 instead of silently mixing languages.
export function normalizeLanguage(value, available = LANGUAGE_IDS, fallback = DEFAULT_LANGUAGE) {
  if (value === undefined || value === null || value === '') {
    return available.includes(fallback) ? fallback : available[0] ?? DEFAULT_LANGUAGE;
  }
  if (typeof value !== 'string') {
    throw new RangeError('Invalid language');
  }
  const requested = value.trim().toLowerCase();
  const base = requested.split(/[-_]/)[0];
  const match = LANGUAGE_IDS.find(id => id === requested || id === base);
  if (!match || !available.includes(match)) {
    throw new RangeError('Unsupported language ' + value);
  }
  return match;
}

export function languageLabel(id) {
  return languageById.get(id)?.label ?? id;
}

export function languageHtmlLang(id) {
  return languageById.get(id)?.htmlLang ?? id;
}

// The canonical localized shape of a card: every reading surface (heading,
// abstract, digest, body paragraphs and notes) for one language.
export function localizedCard(card, lang = DEFAULT_LANGUAGE) {
  const language = normalizeLanguage(lang, card.languages ?? LANGUAGE_IDS);
  const localization = card.localizations?.[language] ?? null;
  const english = {
    title: card.title,
    eyebrow: card.eyebrow,
    abstract: card.abstract,
    digest: card.digest,
    body: [...(card.body ?? [])],
    notes: [...(card.notes ?? [])],
  };
  if (!localization) {
    return { lang: language, ...english };
  }
  return {
    lang: language,
    title: localization.title ?? english.title,
    eyebrow: localization.eyebrow ?? english.eyebrow,
    abstract: localization.abstract ?? english.abstract,
    digest: localization.digest ?? english.digest,
    body: Array.isArray(localization.body) ? [...localization.body] : english.body,
    notes: Array.isArray(localization.notes) ? [...localization.notes] : english.notes,
  };
}

// Full reading paragraphs follow the materialized reader order: abstract first,
// then the streamed body paragraphs.
export function fullParagraphs(localized) {
  return [localized.abstract, ...localized.body].filter(line => typeof line === 'string');
}

export function digestParagraphs(localized) {
  return [localized.digest];
}

// Interleave body paragraphs of the available languages by paragraph index:
// en[0], zh[0], en[1], zh[1], ... Missing trailing paragraphs are skipped.
// The returned units keep their source index so a reader can restore order.
export function interleavedBodyUnits(card, languages = card.languages ?? LANGUAGE_IDS) {
  const order = languages.filter(id => card.localizations?.[id] || id === DEFAULT_LANGUAGE);
  const bodies = new Map(order.map(id => [id, localizedCard(card, id).body]));
  const length = Math.max(0, ...[...bodies.values()].map(body => body.length));
  const units = [];
  for (let index = 0; index < length; index++) {
    for (const lang of order) {
      const text = bodies.get(lang)[index];
      if (text !== undefined) {
        units.push({ lang, index, text });
      }
    }
  }
  return units;
}

// Select a prefix of the interleaved units for a language-short dispatch: every
// paragraph of the complete languages plus the first `ratio` fraction of the
// target language's paragraphs (at least one when it has any). The surviving
// units stay in original interleaved order.
export function partialLanguageUnits(card, targetLang, ratio = 0.5, languages = card.languages) {
  const units = interleavedBodyUnits(card, languages);
  const targetCount = units.filter(unit => unit.lang === targetLang).length;
  const keepTarget = Math.max(0, Math.min(targetCount, Math.ceil(targetCount * ratio)));
  let seenTarget = 0;
  return units.filter(unit => {
    if (unit.lang !== targetLang) {
      return true;
    }
    seenTarget++;
    return seenTarget <= keepTarget;
  });
}

export function languageOptionsPayload(languages = LANGUAGE_IDS) {
  return languages.map(id => ({ id, label: languageLabel(id), htmlLang: languageHtmlLang(id) }));
}
