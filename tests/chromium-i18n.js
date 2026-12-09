// End-to-end browser verification for the bilingual StreamFirst dispatch:
//  1. bilingual profile streams interleaved en/zh paragraph frames and the
//     selected English of the final required column (pier) stops halfway;
//  2. with English selected, the pier index entry opens the ENGLISH DIGEST
//     at the seal (the visible Chinese cannot grant the English full entry);
//  3. switching the in-reader language to Chinese continues into pier's
//     complete Chinese full text, projected in original paragraph order and
//     containing no English paragraphs;
//  4. switching back to the incomplete English resolves to its digest again;
//  5. a complete column (crossing) opens English full text ordered, then the
//     Chinese switch shows the ordered Chinese projection;
//  6. no uncaught page exceptions and the /api/read requests carry lang.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { listenLocal } from '../transport/server.js';

const executable = [
  process.env.STREAMFIRST_CHROMIUM,
  '/usr/local/bin/solocoder-chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(path => path && existsSync(path));
assert.ok(executable, 'Set STREAMFIRST_CHROMIUM to a local Chromium binary');

async function until(read, description, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) {
        return value;
      }
    } catch (error) {
      last = error;
    }
    await delay(25);
  }
  throw new Error('Timed out waiting for ' + description + (last ? ': ' + last.message : ''));
}

class Debugger {
  constructor(socket) {
    this.socket = socket;
    this.next = 0;
    this.pending = new Map();
    this.requests = [];
    this.exceptions = [];
    this.consoleErrors = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const reply = this.pending.get(message.id);
      if (reply) {
        this.pending.delete(message.id);
        clearTimeout(reply.timeout);
        if (message.error) {
          reply.reject(new Error(message.error.message));
        } else {
          reply.resolve(message.result);
        }
      } else if (message.method === 'Network.requestWillBeSent') {
        this.requests.push(message.params.request.url);
      } else if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails.exception?.description
          || message.params.exceptionDetails.text);
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? arg.type).join(' '));
      }
    });
    socket.addEventListener('close', () => {
      for (const reply of this.pending.values()) {
        clearTimeout(reply.timeout);
        reply.reject(new Error('Chromium closed the debugger'));
      }
      this.pending.clear();
    });
  }

  command(method, params = {}) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Chromium did not answer ' + method));
      }, 9000);
      this.pending.set(id, { resolve, reject, timeout });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async show(expression) {
    const { result, exceptionDetails } = await this.command('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    }
    return result.value;
  }
}

async function openDebugger(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return new Debugger(socket);
}

const selector = (column, action) => '#index [data-column=' + column + '] [data-action=' + action + ']';

async function waitInPage(debug, condition, description) {
  return until(() => debug.show(condition), description);
}

async function clickEnabled(debug, css, description) {
  const query = JSON.stringify(css);
  await waitInPage(debug, `(() => { const el = document.querySelector(${query}); return el && !el.disabled; })()`,
    description + ' enabled');
  await debug.show(`document.querySelector(${query}).click()`);
}

async function setReaderLanguage(debug, lang) {
  await debug.show(`(() => {
    const select = document.querySelector('#reader-language');
    select.value = ${JSON.stringify(lang)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function waitReader(debug, tier, lang, column) {
  await waitInPage(debug,
    `document.querySelector('#reader').open
      && document.querySelector('#reader').dataset.tier === ${JSON.stringify(tier)}
      && document.querySelector('#reader').dataset.lang === ${JSON.stringify(lang)}
      && document.querySelector('#reader-language').value === ${JSON.stringify(lang)}
      ${column ? `&& document.querySelector('#reader-body article').dataset.column === ${JSON.stringify(column)}` : ''}`,
    `${tier}/${lang} reader${column ? ' for ' + column : ''}`);
}

// The index entry either opens the reader directly (language already exposed
// and complete) or performs the exposure scroll first; handle both.
async function openIndexColumn(debug, column) {
  await clickEnabled(debug, selector(column, 'open'), column + ' index entry');
  await until(async () => {
    if (await debug.show("document.querySelector('#reader').open")) {
      return true;
    }
    const rowTier = await debug.show(
      `document.querySelector(${JSON.stringify('#index [data-column=' + column + ']')}).dataset.tier`,
    );
    return rowTier === 'full';
  }, column + ' index resolution');
  if (!(await debug.show("document.querySelector('#reader').open"))) {
    await clickEnabled(debug, selector(column, 'open'), column + ' full entry after reveal');
  }
  const lang = await debug.show("document.querySelector('#reader').dataset.lang");
  await waitReader(debug, 'full', lang, column);
}

const scratchBase = resolve('.browser-run');
await mkdir(scratchBase, { recursive: true });
const scratch = await mkdtemp(join(scratchBase, 'i18n-profile-'));
const app = await listenLocal();
const browser = spawn(executable, [
  '--headless=new',
  '--disable-background-networking',
  '--disable-component-update',
  '--no-first-run',
  '--no-default-browser-check',
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  '--user-data-dir=' + scratch,
  'about:blank',
], { stdio: 'ignore', windowsHide: true });

let debug;
const snapshot = {};
try {
  const portFile = await until(async () => {
    try {
      return await readFile(join(scratch, 'DevToolsActivePort'), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return null;
    }
  }, 'Chromium debugging port');
  const port = portFile.split('\n')[0].trim();
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  debug = await openDebugger(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  const version = await debug.command('Browser.getVersion');
  await debug.command('Network.enable');
  await debug.command('Runtime.enable');
  await debug.command('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await debug.command('Page.navigate', { url: app.url });
  await waitInPage(debug, "document.querySelector('#start') && !document.querySelector('#start').disabled",
    'desk controls ready');

  // The desk language picker and profile picker are populated from the API.
  snapshot.pickerOptions = await debug.show(`({
    languages: [...document.querySelector('#language').options].map(o => [o.value, o.textContent]),
    profiles: [...document.querySelector('#profile').options].map(o => o.value),
    readerLanguages: [...document.querySelector('#reader-language').options].map(o => o.value),
  })`);
  assert.deepEqual(snapshot.pickerOptions.languages, [['en', 'English'], ['zh', '中文']]);
  for (const profile of ['field', 'narrow', 'bundle', 'extract', 'broken', 'bilingual', 'polyglot']) {
    assert.ok(snapshot.pickerOptions.profiles.includes(profile), 'profile option ' + profile);
  }

  // Start the interleaved bilingual dispatch with English as the desk language.
  await debug.show(`(() => {
    document.querySelector('#profile').value = 'bilingual';
    document.querySelector('#profile').dispatchEvent(new Event('change'));
    document.querySelector('#language').value = 'en';
    document.querySelector('#language').dispatchEvent(new Event('change'));
    document.querySelector('#controls').requestSubmit();
  })()`);
  await waitInPage(debug,
    "document.querySelector('#status').textContent.startsWith('sealed ·')",
    'bilingual dispatch sealed');

  // The final required column (pier) has half its English paragraphs. With
  // English selected its single index entry is the English digest at seal.
  await waitInPage(debug,
    `document.querySelector('#index [data-column=pier]').dataset.tier === 'digest'`,
    'pier row resolves to the English digest');
  snapshot.pierRowEn = await debug.show(`(() => {
    const row = document.querySelector('#index [data-column=pier]');
    const open = row.querySelector('[data-action=open]');
    return {
      tier: row.dataset.tier, lang: row.dataset.lang, pending: row.dataset.languagePending,
      label: open.textContent, disabled: open.disabled,
      status: document.querySelector('#status').textContent,
    };
  })()`);
  assert.deepEqual(snapshot.pierRowEn, {
    tier: 'digest',
    lang: 'en',
    pending: 'false',
    label: 'Read English digest',
    disabled: false,
    status: snapshot.pierRowEn.status, // free-form status line; structure checked below
  });
  assert.match(snapshot.pierRowEn.status, /sealed ·/);
  assert.match(snapshot.pierRowEn.status, /1 digest only/);

  await clickEnabled(debug, selector('pier', 'open'), 'pier digest entry');
  await waitReader(debug, 'digest', 'en', 'pier');
  snapshot.pierDigestEn = await debug.show(`(() => {
    const article = document.querySelector('#reader-body article');
    return {
      tierLine: document.querySelector('#reader-tier').textContent,
      selectValue: document.querySelector('#reader-language').value,
      readerOptions: [...document.querySelector('#reader-language').options].map(o => [o.value, o.textContent]),
      article: { column: article.dataset.column, lang: article.dataset.lang },
      paragraphs: [...article.querySelectorAll('p')].map(p => ({ text: p.textContent, lang: p.lang, dataLang: p.dataset.lang })),
      bodyText: document.querySelector('#reader-body').textContent,
    };
  })()`);
  assert.match(snapshot.pierDigestEn.tierLine, /Pocket digest/);
  assert.match(snapshot.pierDigestEn.tierLine, /English/);
  assert.deepEqual(snapshot.pierDigestEn.readerOptions, [['en', 'English'], ['zh', '中文']]);
  assert.equal(snapshot.pierDigestEn.selectValue, 'en');
  assert.deepEqual(snapshot.pierDigestEn.article, { column: 'pier', lang: 'en' });
  assert.equal(snapshot.pierDigestEn.paragraphs.length, 1);
  assert.deepEqual(snapshot.pierDigestEn.paragraphs[0], {
    text: 'Read the pier scale from the sheltered side.',
    lang: 'en',
    dataLang: 'en',
  });
  assert.ok(!snapshot.pierDigestEn.bodyText.includes('Paint marks'));
  assert.ok(!/[一-鿿]/.test(snapshot.pierDigestEn.bodyText));

  // Switch inside the open reader to the complete Chinese language: full text
  // in original Chinese paragraph order, Chinese only.
  await setReaderLanguage(debug, 'zh');
  await waitReader(debug, 'full', 'zh', 'pier');
  snapshot.pierFullZh = await debug.show(`(() => {
    const article = document.querySelector('#reader-body article');
    return {
      tierLine: document.querySelector('#reader-tier').textContent,
      deskLanguage: document.querySelector('#language').value,
      paragraphs: [...article.querySelectorAll('p')].map(p => ({ text: p.textContent, lang: p.lang, dataLang: p.dataset.lang })),
      bodyText: document.querySelector('#reader-body').textContent,
    };
  })()`);
  assert.match(snapshot.pierFullZh.tierLine, /Column reading/);
  assert.match(snapshot.pierFullZh.tierLine, /中文/);
  assert.equal(snapshot.pierFullZh.deskLanguage, 'zh');
  assert.deepEqual(snapshot.pierFullZh.paragraphs.map(p => p.text), [
    '两组测深记录夹着渡轮码头。',
    '下部桩柱上的漆痕属于不同的勘测年份。圆形黄铜盘是共同基准。',
    '傍晚微风沿河口向上移动时，内角能给出更稳定的读数。',
  ]);
  for (const paragraph of snapshot.pierFullZh.paragraphs) {
    assert.equal(paragraph.lang, 'zh-Hans');
    assert.equal(paragraph.dataLang, 'zh');
  }
  assert.ok(!snapshot.pierFullZh.bodyText.includes('brass disc'));
  assert.ok(!snapshot.pierFullZh.bodyText.includes('Paint marks'));

  // Switching back to the language that is still incomplete at the seal must
  // land on that same language's digest, even from inside the reader.
  await setReaderLanguage(debug, 'en');
  await waitReader(debug, 'digest', 'en', 'pier');
  assert.equal(
    await debug.show(`document.querySelector('#reader-body article p').textContent`),
    'Read the pier scale from the sheltered side.',
  );

  // Close and open a fully arrived column (crossing) through the desk index
  // with English selected: ordered English full text, no Chinese projection.
  await clickEnabled(debug, '#return', 'Return to desk');
  await waitInPage(debug, '!document.querySelector("#reader").open', 'reader closed');
  assert.equal(await debug.show("document.querySelector('#language').value"), 'en');
  await openIndexColumn(debug, 'crossing');
  snapshot.crossingFullEn = await debug.show(`(() => {
    const article = document.querySelector('#reader-body article');
    return {
      tier: document.querySelector('#reader').dataset.tier,
      lang: document.querySelector('#reader').dataset.lang,
      paragraphs: [...article.querySelectorAll('p')].map(p => p.textContent),
      bodyText: document.querySelector('#reader-body').textContent,
    };
  })()`);
  assert.equal(snapshot.crossingFullEn.tier, 'full');
  assert.equal(snapshot.crossingFullEn.lang, 'en');
  assert.deepEqual(snapshot.crossingFullEn.paragraphs, [
    'The west footbridge opens after the first inspection.',
    'At low water the pale marker is visible from both banks. Look along the outer rail for a second sightline to the inlet.',
    'A small timber scale beside the landing shows how far the tide has climbed since the morning round.',
  ]);
  assert.ok(!/[一-鿿]/.test(snapshot.crossingFullEn.bodyText));

  // The same column switches to its complete Chinese projection in order.
  await setReaderLanguage(debug, 'zh');
  await waitReader(debug, 'full', 'zh', 'crossing');
  snapshot.crossingFullZh = await debug.show(`[...document.querySelectorAll('#reader-body article p')].map(p => p.textContent)`);
  assert.deepEqual(snapshot.crossingFullZh, [
    '西侧步行桥在第一次巡检之后开放。',
    '低潮时，两岸都能看见那块浅色标志。沿着外侧栏杆望去，可找到通往入海口的第二条视线。',
    '登陆点旁有一把小型木质标尺，显示自今早一轮巡查以来潮水上涨的高度。',
  ]);

  await clickEnabled(debug, '#return', 'Return to desk after crossing');
  await waitInPage(debug, '!document.querySelector("#reader").open', 'second reader closed');

  // Network contract: every reader fetch carries the resolved language and the
  // exact tier/column sequence exercised above.
  snapshot.requestedReadings = debug.requests
    .filter(url => new URL(url).pathname === '/api/read')
    .map(url => {
      const query = new URL(url).searchParams;
      return { edition: query.get('edition'), column: query.get('column'), tier: query.get('tier'), lang: query.get('lang') };
    });
  assert.deepEqual(snapshot.requestedReadings.map(read => [read.column, read.tier, read.lang]), [
    ['pier', 'digest', 'en'],
    ['pier', 'full', 'zh'],
    ['pier', 'digest', 'en'],
    ['crossing', 'full', 'en'],
    ['crossing', 'full', 'zh'],
  ]);

  assert.deepEqual(debug.exceptions, []);
  const evidence = {
    chromium: version.product,
    userAgent: version.userAgent,
    origin: app.url,
    measuredAt: new Date().toISOString(),
    exceptions: debug.exceptions,
    consoleErrors: debug.consoleErrors,
    ...snapshot,
  };
  const evidencePath = process.env.STREAMFIRST_I18N_EVIDENCE || join(scratchBase, 'i18n-evidence.json');
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
  console.log(`${version.product}: bilingual i18n scenario passed. Evidence written to ${evidencePath}.`);
} catch (error) {
  console.error('Bilingual i18n browser scenario FAILED:', error);
  if (debug) {
    try {
      const state = await debug.show(`({
        readerOpen: document.querySelector('#reader')?.open,
        readerTier: document.querySelector('#reader')?.dataset.tier,
        readerLang: document.querySelector('#reader')?.dataset.lang,
        readerSelect: document.querySelector('#reader-language')?.value,
        status: document.querySelector('#status')?.textContent,
        pierRow: document.querySelector('#index [data-column=pier]')?.dataset,
        exceptions: window.__none,
      })`);
      console.error('Page state at failure:', JSON.stringify(state, null, 2));
      console.error('Captured exceptions:', JSON.stringify(debug.exceptions, null, 2));
      console.error('Console errors:', JSON.stringify(debug.consoleErrors, null, 2));
    } catch (probeError) {
      console.error('Could not probe page state:', probeError.message);
    }
  }
  process.exitCode = 1;
} finally {
  debug?.socket.close();
  app.server.close();
  app.server.closeAllConnections();
  if (browser.exitCode === null) {
    browser.kill();
  }
  try {
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch (error) {
    console.warn('Browser profile cleanup: ' + error.message);
  }
}
