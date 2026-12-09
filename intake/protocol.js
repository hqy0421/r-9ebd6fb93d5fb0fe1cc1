export function parseArticle(frame, document) {
  const holder = document.createElement('template');
  holder.innerHTML = frame.html;
  const article = holder.content.firstElementChild;
  if (holder.content.childElementCount !== 1 || article.tagName !== 'ARTICLE') {
    throw new Error('Expected a single dispatch article');
  }
  const { kind, edition, column, count, lang, index, total, stream, languages } = article.dataset;
  const sealCount = kind === 'seal' && /^\d+$/.test(count)
    ? Number(count)
    : null;
  const numericIndex = index !== undefined && /^\d+$/.test(index) ? Number(index) : null;
  const numericTotal = total !== undefined && /^\d+$/.test(total) ? Number(total) : null;
  return {
    ordinal: frame.ordinal,
    start: frame.start,
    end: frame.end,
    edition,
    kind,
    column: column ?? null,
    count: sealCount,
    lang: lang ?? null,
    index: numericIndex,
    total: numericTotal,
    stream: stream ?? (kind === 'paragraph' ? 'paragraphs' : 'column'),
    languages: languages ? languages.split(',').filter(Boolean) : null,
    article,
  };
}

export class DispatchProtocol {
  constructor(edition) {
    this.edition = edition.id;
    this.columns = new Set(edition.cards.map(card => card.id));
    this.languages = new Set(edition.languages ?? ['en']);
    this.received = new Set();
    this.paragraphs = 0;
    this.cover = false;
    this.seal = false;
  }

  admit(frame) {
    if (frame.edition !== this.edition) {
      throw new Error('Article belongs to another dispatch');
    }
    if (this.seal) {
      throw new Error('Unexpected article after dispatch seal');
    }
    if (!this.cover) {
      if (frame.kind !== 'cover') {
        throw new Error('Dispatch did not begin with a cover');
      }
      this.cover = true;
      return;
    }
    if (frame.kind === 'column') {
      if (!this.columns.has(frame.column)) {
        throw new Error('Undeclared dispatch column');
      }
      if (this.received.has(frame.column)) {
        throw new Error('Column already delivered');
      }
      this.received.add(frame.column);
      return;
    }
    if (frame.kind === 'paragraph') {
      if (!this.columns.has(frame.column)) {
        throw new Error('Paragraph belongs to an undeclared column');
      }
      if (frame.lang && !this.languages.has(frame.lang)) {
        throw new Error('Paragraph uses an undeclared language');
      }
      this.paragraphs += 1;
      return;
    }
    if (frame.kind !== 'seal' || frame.count !== this.received.size) {
      throw new Error('Invalid dispatch seal');
    }
    this.seal = true;
  }

  outcome(tail) {
    if (tail.trailingBytes) {
      return {
        state: 'partial',
        reason: 'Stream ended with ' + tail.trailingBytes + ' unfinished bytes',
      };
    }
    if (!this.seal) {
      return {
        state: 'partial',
        reason: 'Stream ended before the seal',
      };
    }
    return {
      state: 'sealed',
      reason: 'All transmitted columns accounted for',
    };
  }
}
