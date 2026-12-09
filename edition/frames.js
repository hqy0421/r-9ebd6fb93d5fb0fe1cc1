import {
  DEFAULT_LANGUAGE,
  interleavedBodyUnits,
  languageHtmlLang,
} from './languages.js';

export const boundary = '<!--sf-frame-end-->\n';
const encoder = new TextEncoder();

export function escapeText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function element(tag, text) {
  return '<' + tag + '>' + escapeText(text) + '</' + tag + '>';
}

// A paragraph that carries its language and its index within that language's
// body sequence. The receiver and the reader use these attributes to project a
// single language while preserving the original paragraph order.
export function languageParagraph(lang, text, index = null) {
  const attributes = [
    ['lang', languageHtmlLang(lang)],
    ['data-lang', lang],
  ];
  if (index !== null && index !== undefined) {
    attributes.push(['data-index', String(index)]);
  }
  const opening = attributes.map(([name, value]) => name + '="' + escapeText(value) + '"').join(' ');
  return '<p ' + opening + '>' + escapeText(text) + '</p>';
}

function envelope(editionId, kind, attributes, children) {
  const entries = Object.entries({
    'data-edition': editionId,
    'data-kind': kind,
    ...attributes,
  });
  const opening = entries.map(([name, value]) => {
    return name + '="' + escapeText(value) + '"';
  });
  return '<article ' + opening.join(' ') + '>\n' +
    children.join('\n') + '\n</article>\n' + boundary;
}

export function coverFrame(edition) {
  const coverTitle = edition.translations?.[DEFAULT_LANGUAGE]?.title ?? edition.title;
  const children = [
    element('small', edition.series),
    element('h2', coverTitle),
    element('p', edition.description),
    element('time', edition.date),
  ];
  return envelope(edition.id, 'cover', {
    'data-languages': (edition.languages ?? [DEFAULT_LANGUAGE]).join(','),
  }, children);
}

function columnHeaderChildren(card, lang = DEFAULT_LANGUAGE) {
  const localization = card.localizations?.[lang] ?? card;
  return [
    element('small', localization.eyebrow ?? card.eyebrow),
    element('h3', localization.title ?? card.title),
    languageParagraph(lang, localization.abstract ?? card.abstract, null),
  ];
}

// The classic single-frame column: every paragraph of every language is
// embedded in one article, interleaved by paragraph index.
export function columnFrame(edition, card) {
  const languages = card.languages ?? [DEFAULT_LANGUAGE];
  const bilingual = languages.length > 1;
  const children = columnHeaderChildren(card, DEFAULT_LANGUAGE);
  if (bilingual) {
    for (const unit of interleavedBodyUnits(card, languages)) {
      children.push(languageParagraph(unit.lang, unit.text, unit.index));
    }
  } else {
    for (const line of card.body) {
      children.push(element('p', line));
    }
  }
  return envelope(edition.id, 'column', {
    'data-column': card.id,
    'data-languages': languages.join(','),
  }, children);
}

// The leading shell of a column in paragraph-stream mode. It carries the column
// heading; body paragraphs arrive as individual `paragraph` frames.
export function columnShellFrame(edition, card) {
  const languages = card.languages ?? [DEFAULT_LANGUAGE];
  return envelope(edition.id, 'column', {
    'data-column': card.id,
    'data-languages': languages.join(','),
    'data-stream': 'paragraphs',
  }, columnHeaderChildren(card, DEFAULT_LANGUAGE));
}

// One streaming paragraph unit. The wrapper article is the framed unit; the
// desk merges its <p> into the live column article.
export function paragraphFrame(edition, column, lang, index, text, total = null) {
  const attributes = {
    'data-column': column,
    'data-lang': lang,
    'data-index': String(index),
  };
  if (total !== null && total !== undefined) {
    attributes['data-total'] = String(total);
  }
  return envelope(edition.id, 'paragraph', attributes, [
    languageParagraph(lang, text, index),
  ]);
}

export function sealFrame(edition, count) {
  return envelope(edition.id, 'seal', { 'data-count': count }, [
    element('small', 'End of dispatch'),
    element('p', String(count) + ' columns transmitted.'),
  ]);
}

function piece(piece) {
  return {
    id: piece.id,
    kind: piece.kind,
    column: piece.column ?? null,
    lang: piece.lang ?? null,
    index: piece.index ?? null,
    html: piece.html,
    bytes: encoder.encode(piece.html),
  };
}

// mode 'column' keeps the baseline shape: cover, one article per card, seal.
// mode 'paragraphs' emits a column shell followed by interleaved paragraph
// frames for every card, then the seal.
export function encodeEdition(edition, cards, mode = 'column') {
  const pieces = [{
    kind: 'cover',
    id: 'cover',
    html: coverFrame(edition),
  }];
  if (mode === 'paragraphs') {
    for (const card of cards) {
      pieces.push({
        kind: 'column',
        id: 'column-' + card.id,
        column: card.id,
        html: columnShellFrame(edition, card),
      });
      const languages = card.languages ?? [DEFAULT_LANGUAGE];
      const totals = Object.fromEntries(languages.map(lang => [
        lang,
        (card.localizations?.[lang]?.body ?? card.body ?? []).length,
      ]));
      for (const unit of interleavedBodyUnits(card, languages)) {
        pieces.push({
          kind: 'paragraph',
          id: 'paragraph-' + card.id + '-' + unit.lang + '-' + unit.index,
          column: card.id,
          lang: unit.lang,
          index: unit.index,
          html: paragraphFrame(edition, card.id, unit.lang, unit.index, unit.text, totals[unit.lang]),
        });
      }
    }
  } else {
    for (const card of cards) {
      pieces.push({
        kind: 'column',
        id: card.id,
        column: card.id,
        html: columnFrame(edition, card),
      });
    }
  }
  pieces.push({
    kind: 'seal',
    id: 'seal',
    html: sealFrame(edition, cards.length),
  });
  return pieces.map(piece);
}
