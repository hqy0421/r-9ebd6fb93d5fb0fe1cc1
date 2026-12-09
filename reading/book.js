import { normalizeLanguage } from '../edition/languages.js';

const terminal = new Set(['sealed', 'partial', 'failed', 'cancelled']);

function newColumn(card, position) {
  const languageIds = card.languages?.length ? card.languages : ['en'];
  const languages = {};
  for (const lang of languageIds) {
    languages[lang] = {
      expected: card.paragraphCounts?.[lang] ?? null,
      received: 0,
      indexes: [],
      complete: false,
    };
  }
  return {
    ...card,
    position,
    receipt: null,
    visible: false,
    firstVisible: null,
    lastTransition: null,
    // Atomic column frames carry every language in one article; paragraph
    // streams deliver language-tagged paragraph frames that must reach the
    // expected count before that language is readable in full.
    paragraphStream: false,
    languages,
  };
}

export class DispatchBook {
  constructor(run, edition) {
    this.run = { ...run };
    this.edition = edition;
    this.columns = new Map(edition.cards.map((card, index) => [
      card.id,
      newColumn(card, index),
    ]));
    this.phase = 'opening';
    this.cover = false;
    this.seal = false;
    this.reason = 'Opening the dispatch';
    this.change = 0;
  }

  start() {
    if (this.phase !== 'opening') {
      throw new Error('Dispatch headers already received');
    }
    this.phase = 'reading';
    this.reason = 'Receiving progressive HTML';
    this.change++;
  }

  column(id) {
    const column = this.columns.get(id);
    if (!column) {
      throw new RangeError('Column is outside this edition');
    }
    return column;
  }

  languageIds(column) {
    return Object.keys(column.languages);
  }

  languageState(column, lang) {
    const language = normalizeLanguage(lang, this.languageIds(column));
    return { language, state: column.languages[language] };
  }

  // Whether a language's full column body has actually arrived. Visibility of
  // a mixed article never counts for a language whose paragraphs are missing.
  languageReady(column, lang) {
    const { language, state } = this.languageState(column, lang);
    if (!column.paragraphStream) {
      return column.receipt !== null;
    }
    return Boolean(state?.complete);
  }

  arrive(frame, at) {
    if (this.phase !== 'reading') {
      throw new Error('Article outside receiving phase');
    }
    if (frame.kind === 'cover') {
      this.cover = true;
    } else if (frame.kind === 'seal') {
      this.seal = true;
    } else if (frame.kind === 'paragraph') {
      const column = this.column(frame.column);
      column.paragraphStream = true;
      const language = normalizeLanguage(frame.lang, this.languageIds(column));
      const state = column.languages[language] ?? {
        expected: Number.isFinite(frame.total) ? frame.total : null,
        received: 0,
        indexes: [],
        complete: false,
      };
      if (Number.isFinite(frame.index)) {
        if (!state.indexes.includes(frame.index)) {
          state.indexes.push(frame.index);
          state.received += 1;
        }
      } else {
        state.received += 1;
      }
      if (state.expected === null && Number.isFinite(frame.total)) {
        state.expected = frame.total;
      }
      state.complete = state.expected !== null
        ? state.received >= state.expected
        : state.received > 0;
      column.languages[language] = state;
      if (!column.receipt) {
        column.receipt = {
          ordinal: frame.ordinal,
          start: frame.start,
          end: frame.end,
          at,
          partial: true,
        };
      }
    } else {
      const column = this.column(frame.column);
      if (frame.stream === 'paragraphs') {
        column.paragraphStream = true;
      }
      column.receipt = {
        ordinal: frame.ordinal,
        start: frame.start,
        end: frame.end,
        at,
      };
    }
    this.change++;
  }

  expose(id, visible, at) {
    const column = this.column(id);
    if (!column.receipt || column.visible === visible) {
      return false;
    }
    column.visible = visible;
    column.lastTransition = at;
    if (visible && column.firstVisible === null) {
      column.firstVisible = at;
    }
    this.change++;
    return true;
  }

  finish(outcome) {
    if (!terminal.has(outcome.state) || terminal.has(this.phase)) {
      throw new Error('Invalid dispatch completion');
    }
    this.phase = outcome.state;
    this.reason = outcome.reason;
    this.change++;
  }

  isTerminal() {
    return terminal.has(this.phase);
  }

  snapshot() {
    return {
      edition: this.edition.id,
      run: this.run.id,
      phase: this.phase,
      cover: this.cover,
      seal: this.seal,
      reason: this.reason,
      columns: [...this.columns.values()].map(column => ({
        ...column,
        receipt: column.receipt && { ...column.receipt },
        languages: Object.fromEntries(
          Object.entries(column.languages).map(([lang, state]) => [
            lang,
            { ...state, indexes: [...state.indexes] },
          ]),
        ),
      })),
    };
  }
}
