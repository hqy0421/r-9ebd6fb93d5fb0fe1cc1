import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { openCatalog } from '../edition/catalog.js';
import { compileDelivery, listLanguageProfiles, resolveProfile } from '../edition/plan.js';
import { encodeEdition } from '../edition/frames.js';
import { materializeReading } from '../edition/reader.js';
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_IDS,
  normalizeLanguage,
  interleavedBodyUnits,
  partialLanguageUnits,
} from '../edition/languages.js';
import { HtmlFramer } from '../intake/framer.js';
import { DispatchProtocol } from '../intake/protocol.js';
import { DispatchBook } from '../reading/book.js';
import { columnAccess, readerLanguageAccess, accessCounts } from '../reading/access.js';
import { DeliveryTrace } from '../observe/trace.js';
import { deliverySummary, matchWrites } from '../observe/analysis.js';
import { auditIntervals, browserWaterfall } from '../observe/waterfall.js';
import { composeReceipt } from '../observe/receipt.js';
import { listenLocal } from '../transport/server.js';

const catalog = openCatalog();
const tidal = catalog.get('tidal');
const catalogue = catalog.describe('tidal');
const pier = tidal.cards.find(card => card.id === 'pier');

async function local(t) {
  const app = await listenLocal();
  t.after(() => {
    app.server.close();
    app.server.closeAllConnections();
  });
  return path => app.url + path;
}

function attr(html, name) {
  const match = new RegExp('\\s' + name + '="([^"]*)"').exec(html);
  return match ? match[1] : null;
}

// Minimal stand-in for the browser's DOMParser-backed parseArticle: the real
// parser is exercised end-to-end by tests/chromium-i18n.js.
function frameDescriptor(html, ordinal) {
  const numeric = name => {
    const raw = attr(html, name);
    return raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  };
  const kind = attr(html, 'data-kind');
  return {
    ordinal,
    start: 0,
    end: 0,
    edition: attr(html, 'data-edition'),
    kind,
    column: attr(html, 'data-column'),
    count: kind === 'seal' ? numeric('data-count') : null,
    lang: attr(html, 'data-lang'),
    index: numeric('data-index'),
    total: numeric('data-total'),
    stream: attr(html, 'data-stream') ?? (kind === 'paragraph' ? 'paragraphs' : 'column'),
    languages: attr(html, 'data-languages')?.split(',').filter(Boolean) ?? null,
  };
}

test('the catalogue is bilingual with per-language paragraph counts', () => {
  assert.deepEqual(catalog.list().map(edition => edition.id), ['tidal', 'ridge']);
  assert.deepEqual(tidal.languages, ['en', 'zh']);
  assert.deepEqual(pier.languages, ['en', 'zh']);
  const index = catalogue.cards.find(card => card.id === 'pier');
  assert.deepEqual(index.paragraphCounts, { en: 2, zh: 2 });
  assert.equal(index.digestByLanguage.zh, '从有遮蔽的一侧读取码头标尺。');
  assert.deepEqual(catalogue.languages, ['en', 'zh']);
  assert.match(tidal.translations.zh.title, /潮汐渡口/);
  // Original English content is preserved verbatim.
  assert.equal(pier.body[1], 'The inner corner gives a steadier reading as the evening breeze moves up the estuary.');
  assert.match(tidal.cards[0].digest, /today’s crossing/);
});

test('language normalization accepts regional tags and rejects unknown languages', () => {
  assert.equal(normalizeLanguage(undefined), 'en');
  assert.equal(normalizeLanguage(''), 'en');
  assert.equal(normalizeLanguage('en-US'), 'en');
  assert.equal(normalizeLanguage('zh-CN'), 'zh');
  assert.equal(normalizeLanguage('zh-Hans'), 'zh');
  assert.equal(normalizeLanguage('ZH'), 'zh');
  assert.throws(() => normalizeLanguage('fr'), /Unsupported language fr/);
  assert.throws(() => normalizeLanguage('zh', ['en']), /Unsupported language zh/);
  assert.equal(DEFAULT_LANGUAGE, 'en');
  assert.deepEqual(LANGUAGE_IDS, ['en', 'zh']);
});

test('interleaving keeps each language paragraphs in original index order', () => {
  const units = interleavedBodyUnits(pier);
  assert.deepEqual(units.map(unit => [unit.lang, unit.index]), [
    ['en', 0], ['zh', 0], ['en', 1], ['zh', 1],
  ]);
  assert.equal(units[1].text, '下部桩柱上的漆痕属于不同的勘测年份。圆形黄铜盘是共同基准。');
  // The 50% target thinning keeps one English prefix paragraph and every
  // Chinese paragraph, in the surviving interleaved order.
  const kept = partialLanguageUnits(pier, 'en', 0.5);
  assert.deepEqual(kept.map(unit => [unit.lang, unit.index]), [
    ['en', 0], ['zh', 0], ['zh', 1],
  ]);
  assert.ok(!kept.some(unit => unit.lang === 'en' && unit.index === 1));
});

test('reader materialization projects one language in paragraph order', () => {
  const en = materializeReading(catalog, { edition: 'tidal', column: 'pier', tier: 'full' });
  assert.equal(en.lang, 'en');
  assert.deepEqual(en.languages, ['en', 'zh']);
  assert.deepEqual(en.languageOptions.map(option => option.id), ['en', 'zh']);
  assert.deepEqual(en.sections[0].paragraphs, [pier.abstract, ...pier.body]);
  assert.ok(!/[一-鿿]/.test(en.sections[0].paragraphs.join('')));

  const zh = materializeReading(catalog, { edition: 'tidal', column: 'pier', tier: 'full', lang: 'zh' });
  assert.equal(zh.lang, 'zh');
  assert.equal(zh.title, '码头笔记');
  assert.deepEqual(zh.sections[0].paragraphs, [
    pier.localizations.zh.abstract,
    pier.localizations.zh.body[0],
    pier.localizations.zh.body[1],
  ]);
  // The projected Chinese full read contains no English body text.
  assert.ok(!zh.sections[0].paragraphs.join('').includes('brass disc'));

  const zhDigest = materializeReading(catalog, { edition: 'tidal', column: 'pier', tier: 'digest', lang: 'zh-CN' });
  assert.equal(zhDigest.lang, 'zh');
  assert.deepEqual(zhDigest.sections[0].paragraphs, [pier.localizations.zh.digest]);
  assert.equal(zhDigest.sections[0].notes.length, 0);

  const volumeZh = materializeReading(catalog, { edition: 'tidal', tier: 'volume', lang: 'zh' });
  assert.deepEqual(volumeZh.sections.map(section => section.id), ['crossing', 'meadow', 'pier']);
  assert.equal(volumeZh.sections[2].title, '码头笔记');
  assert.ok(volumeZh.title.includes('合集阅读'));

  assert.throws(
    () => materializeReading(catalog, { edition: 'tidal', column: 'pier', tier: 'full', lang: 'fr' }),
    /Unsupported language/,
  );
});

test('paragraph-mode encoding emits shells plus ordered tagged paragraph frames', () => {
  const pieces = encodeEdition(tidal, tidal.cards, 'paragraphs');
  assert.equal(pieces[0].kind, 'cover');
  assert.equal(pieces.at(-1).kind, 'seal');
  const pierPieces = pieces.filter(piece => piece.column === 'pier');
  assert.equal(pierPieces[0].kind, 'column');
  assert.equal(pierPieces[0].html.includes('data-stream="paragraphs"'), true);
  assert.deepEqual(
    pierPieces.slice(1).map(piece => [piece.kind, piece.lang, piece.index, Number(attr(piece.html, 'data-total'))]),
    [
      ['paragraph', 'en', 0, 2],
      ['paragraph', 'zh', 0, 2],
      ['paragraph', 'en', 1, 2],
      ['paragraph', 'zh', 1, 2],
    ],
  );
  const enFrame = pierPieces[1].html;
  assert.match(enFrame, /<p lang="en" data-lang="en" data-index="0">/);
  assert.ok(enFrame.includes(pier.body[0]));
  const zhFrame = pierPieces[2].html;
  assert.match(zhFrame, /<p lang="zh-Hans" data-lang="zh" data-index="0">/);
  assert.ok(zhFrame.includes(pier.localizations.zh.body[0]));

  // The classic atomic encoding keeps the baseline six-frame invariant and
  // embeds the interleaved units inside one column article.
  const classic = encodeEdition(tidal, tidal.cards, 'column');
  assert.equal(classic.length, 6);
  const pierColumn = classic.find(piece => piece.id === 'pier');
  assert.equal(pierColumn.kind, 'column');
  assert.ok(pierColumn.html.includes('data-languages="en,zh"'));
  const tagged = [...pierColumn.html.matchAll(/<p[^>]*data-lang="([a-z]+)"[^>]*data-index="(\d+)"/g)];
  assert.deepEqual(tagged.map(match => [match[1], Number(match[2])]), [
    ['en', 0], ['zh', 0], ['en', 1], ['zh', 1],
  ]);
});

test('the bilingual plan thins the target language and keeps byte accounting contiguous', () => {
  assert.deepEqual(listLanguageProfiles().map(profile => profile.id), [
    'bilingual', 'polyglot', 'multilingual', 'interleaved', 'i18n', 'dual-language',
  ]);
  assert.equal(resolveProfile('bilingual').kind, 'language');
  assert.equal(resolveProfile('field').kind, 'classic');
  assert.throws(() => resolveProfile('nope'), RangeError);

  const plan = compileDelivery(tidal, 'bilingual');
  assert.equal(plan.sealed, true);
  assert.equal(plan.profile, 'bilingual');
  assert.equal(plan.languageMode, 'paragraphs');
  assert.equal(plan.partialLanguage.column, 'pier');
  assert.equal(plan.partialLanguage.lang, 'en');
  assert.equal(plan.partialLanguage.expected, 2);
  assert.ok(plan.duration > 0);

  for (const [index, step] of plan.steps.entries()) {
    assert.equal(step.start, index === 0 ? 0 : plan.steps[index - 1].end);
    assert.equal(step.end - step.start, step.bytes.byteLength);
  }
  assert.equal(plan.steps.at(-1).end, plan.bytes);
  const bytes = Buffer.concat(plan.steps.map(step => step.bytes));
  assert.equal(bytes.length, plan.bytes);

  // Reassemble the framed stream exactly as the browser framer does.
  const framer = new HtmlFramer();
  const frameRecords = plan.steps.flatMap(step => [...framer.push(step.bytes)]);
  const articles = frameRecords.map(record => record.html);
  const tail = framer.close();
  assert.equal(tail.trailingBytes, 0);
  assert.equal(articles.length, 19); // cover + 4 shells + 13 surviving paragraphs + seal

  const descriptors = articles.map((html, index) => frameDescriptor(html, index));
  const pierParagraphs = descriptors
    .filter(frame => frame.kind === 'paragraph' && frame.column === 'pier')
    .map(frame => [frame.lang, frame.index]);
  assert.deepEqual(pierParagraphs, [['en', 0], ['zh', 0], ['zh', 1]]);

  const pierHtml = articles.filter(html => attr(html, 'data-column') === 'pier');
  const joinedPier = pierHtml.join('\n');
  assert.ok(joinedPier.includes(pier.body[0]));
  assert.ok(!joinedPier.includes(pier.body[1])); // the missing English half
  assert.ok(joinedPier.includes(pier.localizations.zh.body[0]));
  assert.ok(joinedPier.includes(pier.localizations.zh.body[1]));
  const seal = descriptors.at(-1);
  assert.equal(seal.kind, 'seal');
  assert.equal(seal.count, 4);

  // Alias profile ids compile to the same language delivery and preserve the
  // requested id in the plan metadata (used by receipts/evidence).
  const alias = compileDelivery(tidal, 'polyglot');
  assert.equal(alias.profile, 'polyglot');
  assert.equal(alias.bytes, plan.bytes);
});

test('protocol and book enforce per-language arrival and the seal count', () => {
  const plan = compileDelivery(tidal, 'bilingual');
  const framer = new HtmlFramer();
  const frameRecords = plan.steps.flatMap(step => [...framer.push(step.bytes)]);
  const frames = frameRecords.map((record, index) => frameDescriptor(record.html, index));

  const protocol = new DispatchProtocol(catalogue);
  const book = new DispatchBook({ id: 'i18n-book' }, catalogue);
  book.start();
  for (const frame of frames) {
    protocol.admit(frame);
    book.arrive(frame, 0);
  }
  const outcome = protocol.outcome({ trailingBytes: 0 });
  assert.equal(outcome.state, 'sealed');

  const enPier = book.languageState(book.column('pier'), 'en').state;
  assert.deepEqual([enPier.expected, enPier.received, enPier.indexes, enPier.complete], [2, 1, [0], false]);
  const zhPier = book.languageState(book.column('pier'), 'zh').state;
  assert.deepEqual([zhPier.expected, zhPier.received, zhPier.indexes, zhPier.complete], [2, 2, [0, 1], true]);
  assert.equal(book.languageReady(book.column('pier'), 'zh'), true);
  assert.equal(book.languageReady(book.column('pier'), 'en'), false);

  // Before the seal a visible mixed column can never grant the missing
  // language's full entry; the complete Chinese side remains readable.
  book.expose('pier', true, 10);
  const pendingEn = columnAccess(book, 'pier', 'en');
  assert.equal(pendingEn.tier, null);
  assert.equal(pendingEn.enabled, false);
  assert.equal(pendingEn.languagePending, true);
  assert.match(pendingEn.reason, /1\/2/);
  const readyZh = columnAccess(book, 'pier', 'zh');
  assert.equal(readyZh.tier, 'full');

  // The in-reader switch decision is independent of the exposure gate.
  assert.equal(readerLanguageAccess(book, 'pier', 'zh').tier, 'full');
  assert.equal(readerLanguageAccess(book, 'crossing', 'en').tier, 'full');
  const activeEnSwitch = readerLanguageAccess(book, 'pier', 'en');
  assert.equal(activeEnSwitch.tier, null);
  assert.equal(activeEnSwitch.enabled, false);

  // At the final seal the incomplete selected language opens ITS digest,
  // never the other language's full text.
  book.finish(outcome);
  const sealedEn = columnAccess(book, 'pier', 'en');
  assert.equal(sealedEn.tier, 'digest');
  assert.equal(sealedEn.lang, 'en');
  assert.equal(sealedEn.enabled, true);
  assert.match(sealedEn.label, /English digest/);
  assert.equal(readerLanguageAccess(book, 'pier', 'en').tier, 'digest');
  assert.equal(readerLanguageAccess(book, 'pier', 'zh').tier, 'full');

  const counts = accessCounts(book, 'en');
  assert.equal(counts.total, 4);
  assert.ok(counts.digest >= 1);
});

test('the protocol rejects unknown languages and bad seals', () => {
  const protocol = new DispatchProtocol(catalogue);
  protocol.admit({ edition: 'tidal', kind: 'cover' });
  protocol.admit({ edition: 'tidal', kind: 'column', column: 'pier', stream: 'paragraphs' });
  assert.throws(
    () => protocol.admit({ edition: 'tidal', kind: 'paragraph', column: 'pier', lang: 'fr', index: 0 }),
    /undeclared language/,
  );
  assert.throws(
    () => protocol.admit({ edition: 'tidal', kind: 'paragraph', column: 'nope', lang: 'en', index: 0 }),
    /undeclared column/,
  );
  assert.throws(
    () => protocol.admit({ edition: 'tidal', kind: 'column', column: 'pier' }),
    /Column already delivered/,
  );
  assert.throws(
    () => protocol.admit({ edition: 'tidal', kind: 'seal', count: 9 }),
    /Invalid dispatch seal/,
  );
});

test('the HTTP API exposes languages, language profiles and localized reading', async t => {
  const url = await local(t);
  const catalogPayload = await (await fetch(url('/api/catalog'))).json();
  assert.equal(catalogPayload.profiles.length, 5);
  assert.deepEqual(catalogPayload.languages.map(language => language.id), ['en', 'zh']);
  assert.ok(catalogPayload.languageProfiles.some(profile => profile.id === 'bilingual'));

  const zhFull = await (await fetch(url('/api/read?edition=tidal&column=pier&tier=full&lang=zh'))).json();
  assert.equal(zhFull.lang, 'zh');
  assert.deepEqual(zhFull.sections[0].paragraphs, [
    pier.localizations.zh.abstract,
    pier.localizations.zh.body[0],
    pier.localizations.zh.body[1],
  ]);

  const zhRegional = await (await fetch(url('/api/read?edition=tidal&column=pier&tier=digest&lang=zh-CN'))).json();
  assert.equal(zhRegional.lang, 'zh');
  assert.equal(zhRegional.sections[0].paragraphs[0], pier.localizations.zh.digest);

  const defaultEn = await (await fetch(url('/api/read?edition=tidal&column=pier&tier=full'))).json();
  assert.equal(defaultEn.lang, 'en');
  assert.deepEqual(defaultEn.sections[0].paragraphs, [pier.abstract, ...pier.body]);

  const bad = await fetch(url('/api/read?edition=tidal&column=pier&tier=full&lang=fr'));
  assert.equal(bad.status, 404);

  const languageAsset = await fetch(url('/edition/languages.js'));
  assert.equal(languageAsset.status, 200);
  assert.match(languageAsset.headers.get('content-type'), /javascript/);
  assert.match(await languageAsset.text(), /export const DEFAULT_LANGUAGE = 'en'/);
});

test('the bilingual run streams the thinned interleaved dispatch over HTTP', async t => {
  const url = await local(t);
  const reserved = await fetch(url('/api/runs?edition=tidal&profile=bilingual'), { method: 'POST' });
  assert.equal(reserved.status, 201);
  const { run, edition } = await reserved.json();
  assert.equal(run.profile, 'bilingual');
  assert.deepEqual(edition.languages, ['en', 'zh']);

  const response = await fetch(url(run.stream));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-kind="seal"[^>]*data-count="4"/);
  assert.ok(html.includes(pier.body[0]));
  assert.ok(!html.includes(pier.body[1]));
  assert.ok(html.includes(pier.localizations.zh.body[1]));
  assert.ok(html.includes('data-lang="zh"'));
  assert.ok(html.includes('lang="zh-Hans"'));

  for (let attempt = 0; attempt < 50; attempt++) {
    const journal = await (await fetch(url(run.journal))).json();
    if (journal.state === 'finished') {
      assert.equal(journal.writtenBytes, Buffer.byteLength(html));
      assert.equal(journal.actualWrites, journal.plannedWrites);
      return;
    }
    await delay(20);
  }
  assert.fail('bilingual run did not finish its journal');
});

test('trace, waterfall and receipt accounting tolerate many paragraph frames per column', () => {
  const plan = compileDelivery(tidal, 'bilingual');
  const trace = new DeliveryTrace({ id: 'i18n-receipt', edition: 'tidal', profile: 'bilingual' });
  trace.headers(200);
  const framer = new HtmlFramer();
  for (const step of plan.steps) {
    const read = trace.read(step.bytes.byteLength);
    for (const record of framer.push(step.bytes)) {
      const descriptor = frameDescriptor(record.html, record.ordinal);
      trace.frame({ ...descriptor, ordinal: record.ordinal, start: record.start, end: record.end }, read.index);
    }
  }
  const tail = framer.close();
  assert.equal(tail.trailingBytes, 0);
  trace.finish({ state: 'sealed', reason: 'ok' });
  const journal = {
    id: 'i18n-receipt',
    state: 'finished',
    expectedBytes: plan.bytes,
    writtenBytes: plan.bytes,
    writes: plan.steps.map((step, index) => ({
      index, part: step.part, kind: step.kind, start: step.start, end: step.end,
      scheduled: step.scheduled, at: index, final: step.final, backedUp: false,
    })),
  };
  trace.closeMeasurements(
    { status: 'fulfilled', value: { protocol: 'http/1.1', responseStart: 0, responseEnd: 1200, decoded: plan.bytes } },
    { status: 'fulfilled', value: journal },
  );
  const snapshot = trace.snapshot();
  assert.equal(deliverySummary(snapshot).pendingBytes, 0);
  const matches = matchWrites(snapshot);
  const audit = auditIntervals(snapshot, matches);
  assert.deepEqual(audit.issues, []);
  assert.equal(audit.matched, plan.bytes);
  const receipt = composeReceipt(snapshot, catalogue);
  assert.deepEqual(receipt.accounting.issues, []);
  assert.equal(receipt.accounting.matched, plan.bytes);
  const waterfall = browserWaterfall(snapshot, catalogue);
  const pierRow = waterfall.rows.find(row => row.id === 'pier');
  // shell + three surviving pier paragraph frames each contribute events.
  assert.ok(pierRow.events.length >= 4);
  const milestone = receipt.browser.milestones.find(item => item.id === 'pier');
  assert.ok(milestone);
  assert.equal(milestone.required, true);
});
