import { DEFAULT_LANGUAGE, languageLabel, normalizeLanguage } from '../edition/languages.js';

function progressText(column, language) {
  const state = column.languages?.[language];
  if (!column.paragraphStream || !state || state.expected === null) {
    return '';
  }
  return ' (' + state.received + '/' + state.expected + ' paragraphs)';
}

// Eligibility for the single column entry in the desk index. The chosen
// language drives the decision: a visible mixed article can never grant a full
// entry for a language whose own paragraphs have not arrived.
export function columnAccess(book, id, lang = DEFAULT_LANGUAGE) {
  const column = book.column(id);
  const { language } = book.languageState(column, lang);
  const ready = book.languageReady(column, language);
  const name = languageLabel(language);

  // At the final seal a language that is still incomplete opens that same
  // language's short digest. This is the real destination, not a fallback to
  // whichever language happened to be visible.
  if (book.isTerminal() && !ready) {
    return {
      tier: 'digest',
      lang: language,
      enabled: true,
      reveal: false,
      label: 'Read ' + name + ' digest',
      reason: name + ' paragraphs did not arrive before the seal; opening the ' +
        name + ' short digest' + progressText(column, language),
      languagePending: false,
    };
  }

  if (column.firstVisible !== null && ready) {
    return {
      tier: 'full',
      lang: language,
      enabled: true,
      reveal: false,
      label: 'Read column',
      reason: 'The delivered ' + name + ' column entered the reading window',
      languagePending: false,
    };
  }

  if (column.receipt) {
    if (!ready) {
      return {
        tier: null,
        lang: language,
        enabled: false,
        reveal: false,
        label: name + ' arriving',
        reason: 'Waiting for the complete ' + name + ' paragraphs' + progressText(column, language),
        languagePending: true,
      };
    }
    return {
      tier: null,
      lang: language,
      enabled: true,
      reveal: true,
      label: 'Reveal column',
      reason: 'Scroll the delivered ' + name + ' column into the reading window',
      languagePending: false,
    };
  }

  if (book.isTerminal()) {
    return {
      tier: 'digest',
      lang: language,
      enabled: true,
      reveal: false,
      label: 'Read digest',
      reason: 'Dispatch closed before this column arrived',
      languagePending: false,
    };
  }

  return {
    tier: null,
    lang: language,
    enabled: false,
    reveal: false,
    label: 'In transit',
    reason: 'Waiting for a complete column',
    languagePending: false,
  };
}

// Alias for callers that name the language-scoped index decision explicitly.
export function columnLanguageAccess(book, id, lang) {
  return columnAccess(book, id, lang);
}

// Decision used by the language switcher inside an already-open reader. The
// exposure gate belongs to the desk index; once the reader is open for a
// column, switching to a language that has fully arrived continues with its
// full text. An incomplete language at the seal resolves to its digest.
export function readerLanguageAccess(book, id, lang = DEFAULT_LANGUAGE) {
  const column = book.column(id);
  const { language } = book.languageState(column, lang);
  const ready = book.languageReady(column, language);
  const name = languageLabel(language);
  if (ready) {
    return {
      tier: 'full',
      lang: language,
      enabled: true,
      reason: 'Complete ' + name + ' column reading',
    };
  }
  if (book.isTerminal()) {
    return {
      tier: 'digest',
      lang: language,
      enabled: true,
      reason: name + ' body is incomplete at the seal; showing the ' + name + ' short digest',
    };
  }
  return {
    tier: null,
    lang: language,
    enabled: false,
    reason: 'The ' + name + ' paragraphs are still arriving',
  };
}

export function volumeAccess(book) {
  const missing = [];
  const unseen = [];
  for (const column of book.columns.values()) {
    if (!column.required) {
      continue;
    }
    if (!column.receipt) {
      missing.push(column.id);
    } else if (column.firstVisible === null) {
      unseen.push(column.id);
    }
  }
  const ready = book.phase === 'sealed' && !missing.length && !unseen.length;
  let reason;
  if (book.phase === 'reading' || book.phase === 'opening') {
    reason = 'Waiting for the dispatch seal';
  } else if (book.phase !== 'sealed') {
    reason = 'An unfinished dispatch cannot be collected';
  } else if (missing.length) {
    reason = 'Missing required columns: ' + missing.join(', ');
  } else if (unseen.length) {
    reason = 'Reveal required columns: ' + unseen.join(', ');
  } else {
    reason = 'All required columns have reached the reader';
  }
  return { ready, missing, unseen, reason };
}

export function accessCounts(book, lang = DEFAULT_LANGUAGE) {
  const counts = {
    full: 0,
    digest: 0,
    waiting: 0,
    arriving: 0,
    arrived: 0,
    onscreen: 0,
    total: book.columns.size,
  };
  for (const column of book.columns.values()) {
    const access = columnAccess(book, column.id, lang);
    counts[access.tier ?? (access.languagePending ? 'arriving' : 'waiting')]++;
    counts.arrived += Number(Boolean(column.receipt));
    counts.onscreen += Number(column.visible);
  }
  return counts;
}

export function selectedLanguage(book, lang) {
  return normalizeLanguage(lang, book.edition.languages ?? [DEFAULT_LANGUAGE]);
}
