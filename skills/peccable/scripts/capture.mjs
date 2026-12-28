import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { startPreviewProxy } from './preview-proxy.mjs';
import { validateMeasurement } from './compare.mjs';

const MESSAGES = {
  dependency: 'A trusted installed Playwright module and measurement script are required.',
  'browser-launch': 'Could not start or manage a local sandboxed Chromium browser.',
  interrupted: 'Browser evidence collection was interrupted.',
  timeout: 'The case exceeded its deadline.',
  'http-status': 'The main document did not return a successful HTTP status.',
  'unexpected-navigation': 'The page left the expected route or opened another page.',
  navigation: 'The preview could not be loaded.',
  action: 'An action could not run on a unique visible target.',
  readiness: 'The ready selector did not identify one visible element.',
  environment: 'The observed display settings did not match the case.',
  measurement: 'The page measurement was unavailable.',
  screenshot: 'The viewport screenshot was unavailable.',
  'unstable-evidence': 'The measured page, targets or display settings changed across the screenshot.',
  'image-invalid': 'The viewport image did not match the requested format or dimensions.',
  'image-budget': 'The viewport image exceeded the artifact budget.',
  'image-write': 'The viewport image could not be saved.',
  context: 'The isolated browser context was unavailable.',
};

function failure(code) {
  return Object.assign(new Error(MESSAGES[code]), { code });
}

function executable(path) {
  if (!isAbsolute(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function* onPath(names) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    for (const name of names) {
      const path = join(directory, name);
      if (executable(path)) yield path;
    }
  }
}

function installedEntry() {
  for (const from of [import.meta.url, join(process.cwd(), 'package.json')]) {
    try {
      return createRequire(from).resolve('playwright');
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }

  // A global CLI may own a private copy. Never execute the CLI or search
  // caches; anchor normal dependency resolution at its verified package bin.
  for (const path of onPath(['playwright-cli'])) {
    const bin = realpathSync(path);
    if (basename(bin) !== 'playwright-cli.js') continue;
    const require = createRequire(bin);
    const pkg = require('./package.json');
    const entry = pkg.bin?.['playwright-cli'];
    if (pkg.name === '@playwright/cli' && typeof entry === 'string' &&
        resolve(dirname(bin), entry) === bin && typeof pkg.dependencies?.playwright === 'string') {
      return require.resolve('playwright');
    }
  }
  throw failure('dependency');
}

async function loadRuntime(playwrightPath) {
  const entry = playwrightPath ?? installedEntry();
  if (!isAbsolute(entry) || !statSync(entry).isFile()) throw failure('dependency');
  const real = realpathSync(entry);
  const pkg = createRequire(real)('./package.json');
  const root = pkg.exports?.['.'];
  const entries = [pkg.main, root?.import, root?.require, root?.default];
  if (!['playwright', 'playwright-core'].includes(pkg.name) ||
      !entries.some(file => typeof file === 'string' && resolve(dirname(real), file) === real) ||
      typeof pkg.version !== 'string' || !/^\d[\w.+-]{0,79}$/.test(pkg.version)) throw failure('dependency');
  const module = await import(pathToFileURL(real).href);
  const chromium = module.chromium ?? module.default?.chromium;
  if (typeof chromium?.launch !== 'function') throw failure('dependency');
  const probe = readFileSync(new URL('./measure.js', import.meta.url), 'utf8');
  return { chromium, playwrightVersion: pkg.version, probe };
}

function proxySettings(proxy) {
  return { server: proxy.server, bypass: '<-loopback>' };
}

async function launch(chromium, proxy, browserPath, signal) {
  const options = {
    headless: true,
    chromiumSandbox: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    timeout: 10_000,
    proxy: proxySettings(proxy),
    args: [
      '--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  };
  if (browserPath !== undefined) {
    if (!executable(browserPath)) throw failure('browser-launch');
    return chromium.launch({ ...options, executablePath: browserPath });
  }
  // Prefer system installs: host sandbox policy may allow the packaged browser
  // but not an otherwise executable Chromium in a user-writable cache.
  const names = process.platform === 'win32' ? ['chrome.exe', 'chromium.exe'] :
    ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const executablePath = onPath(names).next().value;
  if (executablePath) return chromium.launch({ ...options, executablePath });
  try {
    return await chromium.launch({ ...options, channel: 'chrome' });
  } catch (error) {
    // Only an absent channel permits fallback, not a failed sandbox or launch.
    if (signal?.aborted || !/Chromium distribution 'chrome' is not (found|supported)/.test(error.message)) throw error;
  }
  const cached = chromium.executablePath();
  // Playwright's default headless launch also covers shell-only installations.
  return chromium.launch(executable(cached) ? { ...options, executablePath: cached } : options);
}

function trackNavigation(context, page, start, expected, stop) {
  let committed;
  let pending = false;
  let httpStatus;
  let observing = false;
  const unexpected = () => stop('unexpected-navigation');
  // Playwright may report a navigation request before it knows its frame.
  // Never let an event handler exception escape the per-case error boundary.
  function mainDocument(request) {
    if (!request.isNavigationRequest()) return false;
    try {
      return request.frame() === page.mainFrame();
    } catch {
      unexpected();
      return false;
    }
  }
  context.on('page', unexpected);
  page.on('download', unexpected);
  page.on('request', (request) => {
    if (!mainDocument(request)) return;
    if (observing || committed === expected) unexpected();
    pending = true;
  });
  page.on('response', (response) => {
    if (!mainDocument(response.request())) return;
    httpStatus = response.status();
    if (!response.ok() && ![301, 302, 303, 307, 308].includes(httpStatus)) stop('http-status');
  });
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const url = frame.url();
    if (!pending && url === committed) return; // Same-URL history.replaceState.
    // Allow the declared entry and at most one transition to the final URL,
    // including pushState or a fragment change. Redirect hops do not commit.
    if (observing || committed === expected || (url !== expected && (committed || url !== start))) unexpected();
    committed = url;
    pending = false;
  });
  return () => {
    if (pending || committed !== expected || page.url() !== expected) throw failure('unexpected-navigation');
    if (!(httpStatus >= 200 && httpStatus < 300)) throw failure('http-status');
    observing = true;
    return httpStatus;
  };
}

async function measure(page, probe, item) {
  // The only expression loaded from disk is the installed, unchanged v1
  // function. Selector arguments are JSON data, not a plan-supplied script.
  const result = await page.evaluate(`(() => {
    const read = ${probe};
    const selectors = ${JSON.stringify(item.observe)};
    return {
      environment: {
        dpr: devicePixelRatio,
        media: matchMedia('print').matches ? 'print' : 'screen',
        colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
        forcedColors: matchMedia('(forced-colors: active)').matches ? 'active' : 'none',
      },
      measurement: read(),
      targets: selectors.map(selector => ({ selector, observation: read(selector).target })),
    };
  })()`);
  const { environment, measurement, targets } = result;
  validateMeasurement(measurement, targets, item.observe);
  return { environment, measurement, targets };
}

async function observe(context, plan, item, probe, screenshots, state) {
  const page = await context.newPage();
  const start = plan.origin + item.path;
  const expected = plan.origin + item.expectPath;
  const assertFinal = trackNavigation(context, page, start, expected, state.stop);
  state.stage = 'environment';
  await page.emulateMedia({
    media: item.media, colorScheme: item.colorScheme,
    reducedMotion: item.reducedMotion, forcedColors: item.forcedColors,
  });
  state.stage = 'navigation';
  const response = await page.goto(start, { waitUntil: 'load' });
  if (!response?.ok()) throw failure('http-status');
  state.stage = 'action';
  for (const { selector, type } of item.actions) {
    const target = page.locator(selector);
    await target.waitFor({ state: 'visible' });
    await target[type]();
    if (type === 'focus' && !await target.and(page.locator(':focus')).isVisible()) throw failure('action');
  }
  state.stage = 'unexpected-navigation';
  if (page.url() !== expected) await page.waitForURL(url => url.href === expected, { waitUntil: 'load' });
  assertFinal();
  state.stage = 'measurement';
  await page.evaluate(top => window.scrollTo({ left: 0, top, behavior: 'instant' }), item.scrollY);
  const ready = item.ready && page.locator(item.ready);
  if (ready) {
    state.stage = 'readiness';
    await ready.waitFor({ state: 'visible' });
  }
  state.stage = 'measurement';
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  if (ready && !await ready.isVisible()) throw failure('readiness');
  const evidence = await measure(page, probe, item);
  const { environment } = evidence;
  if (environment.dpr !== 1 || environment.media !== item.media ||
      environment.colorScheme !== item.colorScheme || environment.reducedMotion !== item.reducedMotion ||
      environment.forcedColors !== item.forcedColors) throw failure('environment');

  let png = null;
  if (screenshots) {
    state.stage = 'screenshot';
    png = await page.screenshot({ type: 'png', scale: 'css', fullPage: false });
    // Bracketing samples can detect drift, not prove the intervening frame
    // was identical. Leave animations and application state untouched.
    state.stage = 'measurement';
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    const after = await measure(page, probe, item);
    if (!isDeepStrictEqual(evidence, after)) throw failure('unstable-evidence');
  }
  if (ready && !await ready.isVisible()) throw failure('readiness');
  return { httpStatus: assertFinal(), ...evidence, png };
}

async function closeContext(creating) {
  if (!creating) return;
  // Include late creation in the grace period. A rejected creation already
  // failed the case; a stuck creation or close must end the entire browser run.
  const closing = creating.then(context => context.close(), () => undefined);
  let timer;
  try {
    await Promise.race([closing, new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure('browser-launch')), 2_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function runCase(browser, plan, item, probe, { signal, screenshots, onImage }) {
  const controller = new AbortController();
  const stop = code => controller.abort(failure(code));
  const state = { stage: 'context', stop };
  const interrupt = () => stop('interrupted');
  const timer = setTimeout(() => {
    const waitingFor = ['readiness', 'unexpected-navigation'].includes(state.stage);
    stop(waitingFor ? state.stage : 'timeout');
  }, plan.timeoutMs);
  const deadline = controller.signal;
  signal?.addEventListener('abort', interrupt, { once: true });
  let proxy;
  let creating;
  let observation;
  let code;
  try {
    proxy = await startPreviewProxy(plan.origin, { signal: deadline, timeoutMs: plan.timeoutMs });
    deadline.throwIfAborted();
    const cancelled = new Promise((_, reject) => {
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true });
    });
    creating = browser.newContext({
      proxy: proxySettings(proxy),
      viewport: item.viewport, deviceScaleFactor: 1,
      serviceWorkers: 'block', acceptDownloads: false,
    });
    const context = await Promise.race([creating, cancelled]);
    deadline.throwIfAborted();
    context.setDefaultTimeout(plan.timeoutMs);
    observation = await Promise.race([
      observe(context, plan, item, probe, screenshots, state), cancelled,
    ]);
  } catch (error) {
    code = deadline.reason?.code ?? (error.name === 'TimeoutError' ? 'timeout' : state.stage);
    if (!deadline.aborted && Object.hasOwn(MESSAGES, error.code)) code = error.code;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', interrupt);
    // Closing the isolated context also cancels pending evaluations (including
    // pages whose fonts or animation frames never resolve). Never race a write.
    const closingProxy = proxy?.close();
    try {
      await closeContext(creating);
    } finally {
      await closingProxy;
    }
  }
  if (signal?.aborted) throw failure('interrupted');
  code ??= deadline.reason?.code;
  const common = { id: item.id, blockedRequests: proxy?.blockedRequests ?? 0 };
  if (!code) {
    const { png, ...evidence } = observation;
    try {
      const image = screenshots ? await onImage(item.id, png) : null;
      return { ...common, status: 'observed', ...evidence, image };
    } catch (error) {
      code = ['image-invalid', 'image-budget'].includes(error.code) ? error.code : 'image-write';
    }
  }
  return { ...common, status: 'unavailable', error: { code, message: MESSAGES[code] } };
}

export async function captureCases(plan, options) {
  const { playwrightPath, browserPath, signal } = options;
  let stage = 'dependency';
  try {
    signal?.throwIfAborted();
    // A remote Selenium endpoint or Playwright debugger would defeat local,
    // noninteractive collection. Do not switch profiles or sessions implicitly.
    if (process.env.SELENIUM_REMOTE_URL || process.env.PW_TEST_CONNECT_WS_ENDPOINT ||
        (process.env.PWDEBUG && process.env.PWDEBUG !== '0') || /(?:pw:|\*)/.test(process.env.DEBUG ?? '')) {
      throw failure('dependency');
    }
    const { chromium, playwrightVersion, probe } = await loadRuntime(playwrightPath);
    signal?.throwIfAborted();
    stage = 'browser-launch';
    const guard = await startPreviewProxy(null, { signal });
    let browser;
    const cases = [];
    let runtime;
    try {
      signal?.throwIfAborted();
      browser = await launch(chromium, guard, browserPath, signal);
      runtime = { browserVersion: browser.version(), playwrightVersion, platform: process.platform, arch: process.arch };
      for (const item of plan.cases) {
        signal?.throwIfAborted();
        cases.push(await runCase(browser, plan, item, probe, options));
      }
    } finally {
      const closingGuard = guard.close();
      try {
        await browser?.close();
      } finally {
        await closingGuard;
      }
    }
    signal?.throwIfAborted();
    return { runtime, cases };
  } catch {
    throw failure(signal?.aborted ? 'interrupted' : stage);
  }
}
