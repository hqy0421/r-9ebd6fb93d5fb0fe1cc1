import { readFileSync } from 'node:fs';
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_IDS,
  isLanguageId,
  languageHtmlLang,
  normalizeLanguage,
} from './languages.js';

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError('Missing text for ' + field);
  }
  return value.trim();
}

function identifier(value, field) {
  const text = requiredText(value, field);
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(text)) {
    throw new RangeError('Invalid identifier for ' + field);
  }
  return text;
}

function sequence(value, field) {
  if (!Array.isArray(value) || !value.length) {
    throw new TypeError('Expected a nonempty list for ' + field);
  }
  return value;
}

function paragraphs(value, field) {
  return sequence(value, field).map((line, index) => {
    return requiredText(line, field + '[' + index + ']');
  });
}

function uniqueById(records, field) {
  const index = new Map();
  for (const record of records) {
    if (index.has(record.id)) {
      throw new Error('Duplicate ' + field + ' ' + record.id);
    }
    index.set(record.id, record);
  }
  return index;
}

// Normalize one localized card surface. Missing optional pieces fall back to
// the English card during materialization, so a translation only needs the
// fields the task supplies.
function normalizeLocalization(source, field) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Expected a localization object for ' + field);
  }
  const localization = {};
  for (const key of ['title', 'eyebrow', 'abstract', 'digest']) {
    if (source[key] !== undefined) {
      localization[key] = requiredText(source[key], field + '.' + key);
    }
  }
  if (source.body !== undefined) {
    localization.body = paragraphs(source.body, field + '.body');
  }
  if (source.notes !== undefined) {
    localization.notes = paragraphs(source.notes, field + '.notes');
  }
  if (source.series !== undefined) {
    localization.series = requiredText(source.series, field + '.series');
  }
  if (source.description !== undefined) {
    localization.description = requiredText(source.description, field + '.description');
  }
  if (!Object.keys(localization).length) {
    throw new TypeError('Localization for ' + field + ' is empty');
  }
  return localization;
}

function translationMap(record, field) {
  const source = record.translations ?? record.locales ?? record.localizations;
  if (source === undefined || source === null) {
    return new Map();
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Expected a language map for ' + field);
  }
  const map = new Map();
  for (const [key, value] of Object.entries(source)) {
    let lang;
    try {
      lang = normalizeLanguage(key, LANGUAGE_IDS);
    } catch {
      // Unknown language keys are ignored so forward-compatible fixtures do
      // not break the catalogue; the supported registry drives the UI.
      continue;
    }
    if (map.has(lang)) {
      throw new Error('Duplicate language ' + lang + ' for ' + field);
    }
    map.set(lang, normalizeLocalization(value, field + '.' + key));
  }
  return map;
}

function normalizeCard(card) {
  if (typeof card.required !== 'boolean') {
    throw new TypeError('Card must specify whether it is required');
  }
  const id = identifier(card.id, 'column');
  const body = paragraphs(card.body, id + '.body');
  const notes = paragraphs(card.notes, id + '.notes');
  const translations = translationMap(card, id);
  const localizations = {
    [DEFAULT_LANGUAGE]: {
      title: requiredText(card.title, 'title'),
      eyebrow: requiredText(card.eyebrow, 'eyebrow'),
      abstract: requiredText(card.abstract, 'abstract'),
      digest: requiredText(card.digest, 'digest'),
      body,
      notes,
    },
  };
  for (const [lang, localization] of translations) {
    localizations[lang] = { ...localizations[DEFAULT_LANGUAGE], ...localization };
  }
  const languages = LANGUAGE_IDS.filter(lang => localizations[lang]);
  return {
    id,
    title: localizations[DEFAULT_LANGUAGE].title,
    eyebrow: localizations[DEFAULT_LANGUAGE].eyebrow,
    abstract: localizations[DEFAULT_LANGUAGE].abstract,
    digest: localizations[DEFAULT_LANGUAGE].digest,
    required: card.required,
    body,
    notes,
    languages,
    localizations,
  };
}

function normalizeEdition(record) {
  const cards = sequence(record.cards, 'cards').map(normalizeCard);
  uniqueById(cards, 'card');
  if (!cards.some(card => card.required)) {
    throw new Error('An edition needs at least one required column');
  }
  const id = identifier(record.id, 'edition');
  const title = requiredText(record.title, 'edition.title');
  const series = requiredText(record.series, 'edition.series');
  const description = requiredText(record.description, 'edition.description');
  const date = requiredText(record.date, 'edition.date');
  const editionTranslations = translationMap(record, id);
  const translations = {};
  for (const [lang, localization] of editionTranslations) {
    translations[lang] = localization;
  }
  const languages = LANGUAGE_IDS.filter(lang =>
    lang === DEFAULT_LANGUAGE || translations[lang] || cards.some(card => card.languages.includes(lang)),
  );
  return {
    id,
    title,
    series,
    description,
    date,
    languages,
    translations,
    cards,
  };
}

export function cardIndex(card) {
  return {
    id: card.id,
    title: card.title,
    eyebrow: card.eyebrow,
    digest: card.digest,
    required: card.required,
    languages: card.languages,
    languageHtml: Object.fromEntries(card.languages.map(lang => [lang, languageHtmlLang(lang)])),
    paragraphCounts: Object.fromEntries(
      card.languages.map(lang => [lang, card.localizations[lang].body.length]),
    ),
    digestByLanguage: Object.fromEntries(
      card.languages.map(lang => [lang, card.localizations[lang].digest]),
    ),
  };
}

export class EditionCatalog {
  constructor(records) {
    const editions = sequence(records, 'editions').map(normalizeEdition);
    this.editions = uniqueById(editions, 'edition');
  }

  list() {
    return Array.from(this.editions.values(), edition => ({
      id: edition.id,
      title: edition.title,
      series: edition.series,
      date: edition.date,
      description: edition.description,
      languages: edition.languages,
      columns: edition.cards.length,
    }));
  }

  get(id) {
    const edition = this.editions.get(id);
    if (!edition) {
      throw new RangeError('Unknown edition ' + id);
    }
    return edition;
  }

  describe(id) {
    const edition = this.get(id);
    return {
      id: edition.id,
      title: edition.title,
      series: edition.series,
      description: edition.description,
      date: edition.date,
      languages: edition.languages,
      translations: edition.translations,
      cards: edition.cards.map(cardIndex),
    };
  }

  card(editionId, id) {
    const edition = this.get(editionId);
    const card = edition.cards.find(item => item.id === id);
    if (!card) {
      throw new RangeError('Unknown column ' + id);
    }
    return card;
  }
}

export function openCatalog() {
  const path = new URL('../samples/editions.json', import.meta.url);
  return new EditionCatalog(JSON.parse(readFileSync(path, 'utf8')));
}
