import { byId, el, options, table } from './elements.js';
import { languageLabel } from '../edition/languages.js';

const tierNames = {
  digest: 'Pocket digest',
  full: 'Column reading',
  volume: 'Collected edition',
};

function renderSection(section, heading) {
  const lang = section.lang ?? 'en';
  const article = el('article');
  article.dataset.column = section.id;
  article.dataset.lang = lang;
  article.lang = lang === 'zh' ? 'zh-Hans' : 'en';
  article.append(el('small', section.eyebrow));
  if (heading) {
    article.append(el('h3', section.title));
  }
  for (const paragraph of section.paragraphs) {
    const node = el('p', paragraph);
    node.lang = lang === 'zh' ? 'zh-Hans' : 'en';
    node.dataset.lang = lang;
    article.append(node);
  }
  if (section.notes.length) {
    const notes = el('ul');
    for (const note of section.notes) {
      notes.append(el('li', note));
    }
    article.append(notes);
  }
  return article;
}

export class ReaderDialog {
  constructor({ onClose, onLanguage } = {}) {
    this.dialog = byId('reader');
    this.body = byId('reader-body');
    this.title = byId('reader-title');
    this.tier = byId('reader-tier');
    this.languageSelect = byId('reader-language');
    this.onLanguage = onLanguage ?? null;
    this.context = null;
    this.content = null;
    byId('return').addEventListener('click', () => this.close());
    this.languageSelect.addEventListener('change', () => {
      const lang = this.languageSelect.value;
      if (this.content && lang === this.content.lang) {
        return;
      }
      this.onLanguage?.(lang);
    });
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) {
        onClose?.();
      }
    });
  }

  get open() {
    return this.dialog.open;
  }

  show(content) {
    this.content = content;
    this.title.textContent = content.title;
    this.dialog.dataset.tier = content.tier;
    this.dialog.dataset.lang = content.lang ?? 'en';
    const langLabel = languageLabel(content.lang ?? 'en');
    this.tier.textContent = tierNames[content.tier] + ' · ' + langLabel + ' · ' + content.date;
    const languageOptions = content.languageOptions?.length
      ? content.languageOptions
      : [{ id: content.lang ?? 'en', label: langLabel }];
    options(this.languageSelect, languageOptions.map(language => [language.id, language.label]), content.lang);
    const sections = content.sections.map(section => {
      return renderSection(section, content.tier === 'volume');
    });
    this.body.replaceChildren(...sections);
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.dialog.scrollTop = 0;
  }

  close() {
    if (this.dialog.open) {
      this.dialog.close();
    }
  }
}

export class HistoryPanel {
  constructor(history, forget) {
    this.history = history;
    this.list = byId('history');
    this.forget = byId('forget');
    this.forget.addEventListener('click', forget);
    this.clock = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  show(book) {
    const visits = this.history.forEdition(book.edition.id);
    this.forget.disabled = visits.length === 0;
    if (!visits.length) {
      this.list.replaceChildren(el('p', 'No reading visits for this edition.'));
      return;
    }
    const rows = [...visits].reverse().map(visit => {
      const column = book.columns.get(visit.column);
      return [
        this.clock.format(visit.at),
        column?.title ?? book.edition.title,
        tierNames[visit.tier] + (visit.lang && visit.lang !== 'en' ? ' · ' + languageLabel(visit.lang) : ''),
        visit.run.slice(0, 8),
      ];
    });
    const view = table(['Visited', 'Reading', 'Edition form', 'Dispatch'], rows);
    this.list.replaceChildren(view);
    if (!this.history.persistent) {
      this.list.append(el('p', 'Visits are available for this page session.'));
    }
  }
}
