import { columnAccess, volumeAccess, accessCounts } from '../reading/access.js';
import { chooseReading } from '../reading/navigation.js';
import { languageLabel } from '../edition/languages.js';
import { byId, el, button, setButton } from './elements.js';

function stateLabel(column, access) {
  if (access.languagePending) {
    return languageLabel(access.lang) + ' arriving';
  }
  if (column.visible) {
    return 'In window';
  }
  if (column.firstVisible !== null) {
    return 'Previously seen';
  }
  if (column.receipt) {
    return 'Received';
  }
  if (access.tier === 'digest') {
    return 'Digest only';
  }
  return 'Awaiting bytes';
}

export class ColumnIndex {
  constructor({ read, reveal }) {
    this.read = read;
    this.reveal = reveal;
    this.language = 'en';
    this.index = byId('index');
    this.rows = new Map();
    this.next = byId('next');
    this.volume = byId('volume');
    this.reason = byId('volume-note');
    this.status = byId('status');
    this.next.addEventListener('click', () => read({ kind: 'continue', lang: this.language }));
    this.volume.addEventListener('click', () => read({ kind: 'volume', lang: this.language }));
  }

  setLanguage(lang) {
    this.language = lang;
  }

  build(book) {
    this.rows.clear();
    this.index.replaceChildren();
    for (const column of book.columns.values()) {
      const row = el('div', null, 'index-row');
      row.dataset.column = column.id;
      const label = el('div', null, 'index-label');
      const state = el('span');
      label.append(el('b', column.title), state);
      const open = button('Read column', () => {
        const language = this.language;
        const access = columnAccess(book, column.id, language);
        if (access.tier) {
          this.read({ kind: 'column', column: column.id, lang: access.lang });
        } else if (access.reveal || column.receipt) {
          this.reveal(column.id);
        }
      });
      open.dataset.action = 'open';
      const pocket = button('Pocket digest', () => {
        this.read({ kind: 'pocket', column: column.id, lang: this.language });
      });
      pocket.dataset.action = 'pocket';
      row.append(label, open, pocket);
      this.index.append(row);
      this.rows.set(column.id, { row, state, open });
    }
  }

  render(book, history) {
    const counts = accessCounts(book, this.language);
    this.status.textContent = [
      book.phase,
      counts.arrived + '/' + counts.total + ' received',
      counts.full + ' ready',
      counts.digest + ' digest only',
      counts.arriving ? counts.arriving + ' language arriving' : null,
    ].filter(Boolean).join(' · ');
    for (const column of book.columns.values()) {
      const row = this.rows.get(column.id);
      const access = columnAccess(book, column.id, this.language);
      row.row.dataset.tier = access.tier ?? 'waiting';
      row.row.dataset.lang = access.lang ?? this.language;
      row.row.dataset.languagePending = access.languagePending ? 'true' : 'false';
      row.state.textContent = stateLabel(column, access);
      row.open.textContent = access.label;
      setButton(row.open, Boolean(access.tier) || access.reveal === true, access.reason);
    }
    const next = chooseReading(book, history, { kind: 'continue', lang: this.language });
    setButton(this.next, Boolean(next.route), next.reason);
    const volume = volumeAccess(book);
    setButton(this.volume, volume.ready, volume.reason);
    this.reason.textContent = volume.reason;
  }
}

export class ReadingWindow {
  constructor() {
    this.root = byId('window');
    this.publication = byId('publication');
    this.articles = new Map();
  }

  reset(edition) {
    this.publication.textContent = edition.title;
    this.articles.clear();
    this.root.replaceChildren();
    this.root.scrollTop = 0;
    this.root.dataset.edition = edition.id;
  }

  append(frame) {
    if (frame.kind === 'paragraph') {
      return this.appendParagraph(frame);
    }
    const node = frame.article;
    if (frame.kind === 'column') {
      this.articles.set(frame.column, node);
    }
    this.root.append(node);
    return node;
  }

  // Paragraph frames arrive as one-<p> articles. Merge the paragraph node into
  // the column's live article so exposure observation and scrolling keep
  // working at column granularity.
  appendParagraph(frame) {
    let container = this.articles.get(frame.column);
    if (!container || !container.isConnected) {
      container = el('article');
      container.dataset.kind = 'column';
      container.dataset.column = frame.column;
      this.articles.set(frame.column, container);
      this.root.append(container);
    }
    const paragraph = frame.article.querySelector('p');
    if (paragraph) {
      container.append(paragraph);
    } else {
      container.append(frame.article);
    }
    return container;
  }

  reveal(id) {
    const node = this.articles.get(id);
    if (node) {
      const offset = node.getBoundingClientRect().top - this.root.getBoundingClientRect().top;
      this.root.scrollTo({ top: this.root.scrollTop + offset - this.root.clientTop });
    }
  }
}
