import {
  DEFAULT_LANGUAGE,
  languageOptionsPayload,
  localizedCard,
  normalizeLanguage,
} from './languages.js';

function readingSection(card, tier, lang) {
  const localization = localizedCard(card, lang);
  const heading = {
    id: card.id,
    title: localization.title,
    eyebrow: localization.eyebrow,
    lang: localization.lang,
  };
  if (tier === 'digest') {
    return {
      ...heading,
      paragraphs: [localization.digest],
      notes: [],
    };
  }
  return {
    ...heading,
    // The abstract leads the full reading, followed by the body in the
    // catalogue's original paragraph order for the chosen language only.
    paragraphs: [localization.abstract, ...localization.body],
    notes: [...localization.notes],
  };
}

export function materializeReading(catalog, request) {
  const edition = catalog.get(request.edition);
  const available = edition.languages?.length ? edition.languages : [DEFAULT_LANGUAGE];
  const lang = normalizeLanguage(request.lang, available);
  const base = {
    edition: edition.id,
    publication: edition.title,
    date: edition.date,
    tier: request.tier,
    lang,
    languages: available,
    languageOptions: languageOptionsPayload(available),
  };
  if (request.tier === 'volume') {
    const editionLocalization = edition.translations?.[lang] ?? null;
    const title = lang === DEFAULT_LANGUAGE
      ? edition.title + ' · Collected reading'
      : (editionLocalization?.title ?? edition.title) + ' · ' +
        (lang === 'zh' ? '合集阅读' : 'Collected reading');
    const sections = edition.cards
      .filter(card => card.required)
      .map(card => readingSection(card, 'full', lang));
    return {
      ...base,
      title,
      sections,
    };
  }
  if (!['full', 'digest'].includes(request.tier)) {
    throw new RangeError('Unknown reading tier');
  }
  const card = catalog.card(request.edition, request.column);
  return {
    ...base,
    title: localizedCard(card, lang).title,
    sections: [readingSection(card, request.tier, lang)],
  };
}
