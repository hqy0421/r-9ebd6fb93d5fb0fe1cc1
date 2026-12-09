# StreamFirst

StreamFirst runs a loopback dispatch desk for two sample field editions. A local HTTP server sends HTML over several writes. The browser reads the real response stream, inserts complete articles as they form and enables reading when the article enters the viewport. The desk records receive ranges, article arrival, viewport intersection, Resource Timing and actual reading requests.

## Windows setup

Use Node.js 22.13 or later. The browser probe uses a local Chromium installation and defaults to Google Chrome or Microsoft Edge at their usual Program Files locations.

```powershell
npm ci
npm start
```

Open http://127.0.0.1:4077 in Chrome or Edge. Choose **Tidal crossing** and **Narrow crossing**, then select **Receive edition**. Open the first visible column as later bytes arrive. Use **Reveal column** for an article below the reading window. When all required columns have entered the window and the dispatch is sealed, **Read collected edition** opens the materialized volume. **Short dispatch** leaves a required column available as a digest. **Interrupted crossing** closes the response partway through a card and shows the remaining columns as digests.

Expand **Delivery measurements** to see milestones, the browser timeline and sender byte accounting. **Save delivery receipt** downloads JSON for the run. To compare, receive the same edition in two profiles, then choose **Compare two deliveries**. Use **Reading history** to review or clear visits for the selected edition.

```powershell
npm test
npm run build
npm run test:browser
npm run test:browser:i18n
```

The unit and HTTP tests use Node's test runner (`tests/*.test.js`, including `tests/i18n.test.js` for the language model, interleaved encoding, partial-language gating and the `lang` API). The Chromium tests run the delivered desk against an ephemeral loopback server, click the reading controls and capture the app's saved receipts. `tests/chromium.js` covers the original five profiles; `tests/chromium-i18n.js` covers the bilingual flow. Set `STREAMFIRST_CHROMIUM` to the path to another local Chromium binary if needed. Set `STREAMFIRST_EVIDENCE` / `STREAMFIRST_I18N_EVIDENCE` to file paths to save evidence elsewhere. The defaults are `.browser-run/evidence.json` and `.browser-run/i18n-evidence.json`. Build output runs with `node .build/transport/main.js`, serves its own assets and includes a deterministic manifest of runtime files and sample plans.

## Multilingual reading

Both sample editions carry English fields plus a complete `translations.zh` localization (titles, eyebrows, abstracts, digests, ordered body paragraphs and notes). The desk's **Reading language** picker (`#language`, persisted in `sessionStorage`) drives every column's single **详读** entry; the reader dialog has its own **Language** switch (`#reader-language`), so opening and reopening a column always renders the chosen language.

- `GET /api/read` accepts `lang=en|zh` (regional tags such as `zh-CN`/`zh-Hans` normalize to `zh`; omitted or empty defaults to `en`). The response includes `lang`, `languages` and `languageOptions`; a full read projects only the selected language's abstract plus body in the catalogue's original paragraph order.
- Classic profiles keep the atomic one-frame-per-column encoding, with all languages' paragraphs interleaved inside the column article and tagged `lang`/`data-lang`/`data-index`.
- The `bilingual` delivery profile (aliases `polyglot`, `multilingual`, `interleaved`, `i18n`, `dual-language`, listed by `/api/catalog` as `languageProfiles`) switches to a column shell plus one `paragraph` frame per interleaved unit (`data-column`, `data-lang`, `data-index`, `data-total`). The final required column (`pier` on `tidal`) is thinned so its selected English stops after one of two paragraphs before the seal while every Chinese paragraph arrives complete.
- Access is language-scoped: a visible mixed article never unlocks a full entry for a language whose own paragraphs are incomplete. At the final seal an incomplete selected language opens **that language's short digest** (`columnAccess` terminal precedence); switching the open reader to a complete language resolves through `readerLanguageAccess` and continues into that language's full text without a new exposure scroll.

## Entrypoints

- `transport/main.js` listens on `127.0.0.1`. Set `PORT` to change the default.
- `POST /api/runs?edition=tidal&profile=narrow` reserves a single-use dispatch and returns the catalogue, stream URL and write journal URL.
- `GET /api/stream/<id>` sends framed HTML. `GET /api/journal/<id>` returns the local sender's offsets and outcome.
- `GET /api/catalog` returns editions, the five classic `profiles`, `languageProfiles` (including `bilingual`) and the supported `languages`.
- `GET /api/read?edition=tidal&tier=digest&column=pier&lang=en` returns the materialized reading for one language. The desk chooses the route from the current dispatch, the selected language, exposure and visit history.
- `desk/app.js` starts the browser application. `desk/session.js` owns each delivery, `intake/receiver.js` reads it, and `reading/navigation.js` selects the next reading route.

A resource entry measures the network request and IntersectionObserver measures geometry in the page. The sender and browser use separate clocks. Match their byte ranges to reconcile writes with reads. Chromium controls how writes combine into reads, so live timings and per-read byte counts may vary between runs.
