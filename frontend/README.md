# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

## Sending text offline

Open a conversation while signed in before going offline. In a production build on HTTPS or localhost, Chime's service worker caches the app shell, so the last open conversation can reopen offline after the worker has installed. The shell cache contains static frontend assets. Chime does not cache API responses or full message history there.

Text and text replies go into an IndexedDB queue scoped to the signed-in account. The queue survives reloads. An open Chime tab sends it in order once the browser has a connection and Chime has verified the session. Retries use the original `clientMessageId` and the existing server-side duplicate protection. Temporary failures retry with increasing delays. Other errors show Retry and Dismiss.

Attachments still require a connection. Signing out clears the account's queue from the browser. The first load of the app needs a connection.

## Large conversation histories

The main chat and search/reply context use the MIT `react-virtuoso` package for variable-height rows. Pagination loads older or newer messages through exclusive server cursors. Each in-memory conversation window keeps at most 500 messages. Evicted edges remain reloadable. Realtime messages do not append across a missing history segment, and replacement sync snapshots invalidate outdated windows.

The list follows incoming messages while at the bottom, retains the reading anchor on prepend, and provides a Latest messages button when browsing history. Image previews reserve a responsive 4:3 frame before the image response arrives. Read receipts still depend on actual viewport visibility and foreground focus.

The browser suite builds a separate production fixture outside `dist`, exercises the actual components/store and benchmarks full rendering against virtualization with identical message rows. It does not use the real backend, S3 or customer data. Backend pagination and access regressions are covered separately in `backend/test/history.test.ts`.

```powershell
# From frontend. Install the test browser once.
npm exec -- playwright install chromium
npm run test:timeline

# Optional on a Windows machine with Google Chrome already installed
$env:CHIME_TEST_BROWSER = "chrome"
npm run test:timeline

# Run only the reproducible benchmark
npm run benchmark:timeline
```

The report `test-results/**/timeline-metrics.json` contains raw samples and medians for three trials per case, viewport, browser and machine details. Metrics include initial fixture render time, JavaScript heap after GC, DOM nodes and rAF frame intervals during a three-second programmatic scroll. rAF cadence is a proxy rather than compositor FPS. Heap is not total browser memory, and initial render excludes dataset generation and network latency. CI uploads the results as an artifact. Local `test-results/` is ignored by Git.
