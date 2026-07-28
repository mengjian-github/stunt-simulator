const { chromium } = require('playwright');

const baseUrl = process.env.SITE_BASE_URL || 'http://127.0.0.1:4173';
const gameRoutes = [
  ['/', '/'],
  ['/stunt-simulator-2-unblocked', '/stunt-simulator-2-unblocked.html'],
  ['/stunt-simulator-2-play-google', '/stunt-simulator-2-play-google.html'],
  ['/games/crazy-drift', '/games/crazy-drift.html'],
  ['/games/demolition-derby-3', '/games/demolition-derby-3.html'],
  ['/games/gt-cars-mega-ramps', '/games/gt-cars-mega-ramps.html'],
  ['/games/hyper-cars-ramp-crash', '/games/hyper-cars-ramp-crash.html'],
  ['/games/madalin-stunt-cars-2', '/games/madalin-stunt-cars-2.html'],
  ['/games/moto-x3m-spooky-land', '/games/moto-x3m-spooky-land.html'],
  ['/games/moto-x3m', '/games/moto-x3m.html'],
  ['/games/mr-racer-stunt-mania', '/games/mr-racer-stunt-mania.html'],
  ['/games/night-city-racing', '/games/night-city-racing.html'],
  ['/games/rally-racer-dirt', '/games/rally-racer-dirt.html'],
  ['/games/stunt-paradise', '/games/stunt-paradise.html'],
  ['/games/stunt-simulator', '/games/stunt-simulator.html'],
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    window.__smokeEvents = [];
    const plausible = (name, options) => window.__smokeEvents.push({ name, options });
    plausible.init = () => {};
    window.plausible = plausible;
  });

  const page = await context.newPage();
  let gameSourceRequests = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/games/') && (url.includes('games.crazygames.com') || url.includes('unblocked-games.s3.amazonaws.com'))) {
      gameSourceRequests.push(url);
    }
  });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) await route.continue();
    else await route.abort();
  });

  for (const [canonicalRoute, localRoute] of gameRoutes) {
    gameSourceRequests = [];
    const response = await page.goto(baseUrl + localRoute, { waitUntil: 'domcontentloaded' });
    assert(response && response.ok(), `${canonicalRoute}: expected HTTP 2xx`);

    const state = await page.evaluate(() => ({
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content,
      canonical: document.querySelector('link[rel="canonical"]')?.href,
      h1Count: document.querySelectorAll('h1').length,
      iframeSrc: document.querySelector('.game-iframe')?.getAttribute('src'),
      deferredSrc: document.querySelector('.game-iframe')?.dataset.gameSrc,
      startButton: document.querySelector('#startGameBtn')?.textContent.trim(),
      readyPanel: document.querySelector('#gameStatus')?.textContent.trim(),
      logoIcon: document.querySelector('.logo-icon')?.textContent.trim(),
      decorativeIconLeaks: [...document.querySelectorAll('h2, h3, h4, .btn')]
        .filter((node) => /^\s*(?:🎮|🗖|🔄|🏷️?|🏠|🎯)/u.test(node.textContent))
        .map((node) => node.textContent.trim()),
      playStarts: window.__smokeEvents.filter((event) => event.name === 'play_start').length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      overflowElements: [...document.querySelectorAll('body *')]
        .filter((node) => node.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .slice(0, 5)
        .map((node) => `${node.tagName.toLowerCase()}.${node.className || ''}:${Math.round(node.getBoundingClientRect().right)}px`),
      jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].map((node) => JSON.parse(node.textContent)),
    }));

    assert(state.title, `${canonicalRoute}: missing title`);
    assert(state.description, `${canonicalRoute}: missing description`);
    assert(state.canonical === `https://stunt-simulator.com${canonicalRoute === '/' ? '/' : canonicalRoute}`, `${canonicalRoute}: wrong canonical ${state.canonical}`);
    assert(state.h1Count === 1, `${canonicalRoute}: expected one H1, got ${state.h1Count}`);
    assert(state.iframeSrc === 'about:blank', `${canonicalRoute}: iframe autoloaded before consent`);
    assert(state.deferredSrc?.startsWith('https://'), `${canonicalRoute}: missing deferred game source`);
    assert(!gameSourceRequests.includes(state.deferredSrc), `${canonicalRoute}: requested game source before click`);
    assert(state.startButton?.startsWith('▶ Start'), `${canonicalRoute}: missing start CTA`);
    assert(state.readyPanel?.includes('Ready to play'), `${canonicalRoute}: missing ready state`);
    assert(state.logoIcon === 'SS', `${canonicalRoute}: logo fallback missing`);
    assert(state.decorativeIconLeaks.length === 0, `${canonicalRoute}: unsupported decorative icon remains (${state.decorativeIconLeaks.join(', ')})`);
    assert(state.playStarts === 0, `${canonicalRoute}: play_start fired before click`);
    assert(state.overflow <= 0, `${canonicalRoute}: mobile horizontal overflow ${state.overflow}px (${state.overflowElements.join(', ')})`);
    assert(state.jsonLd.length > 0, `${canonicalRoute}: missing JSON-LD`);

    const sourceRequestPromise = page.waitForRequest(
      (request) => request.url() === state.deferredSrc,
      { timeout: 3000 },
    ).catch(() => null);
    await page.locator('#startGameBtn').click();
    const sourceRequest = await sourceRequestPromise;
    await page.waitForFunction(() => window.__smokeEvents.some((event) => event.name === 'play_start'));
    const activated = await page.evaluate(() => ({
      iframeSrc: document.querySelector('.game-iframe')?.getAttribute('src'),
      events: window.__smokeEvents.filter((event) => ['play_start', 'tool_start'].includes(event.name)),
      status: document.querySelector('#gameStatus')?.className,
    }));
    assert(activated.iframeSrc && activated.iframeSrc !== 'about:blank', `${canonicalRoute}: iframe did not activate`);
    assert(sourceRequest, `${canonicalRoute}: game request did not start after click`);
    assert(activated.events.filter((event) => event.name === 'play_start').length === 1, `${canonicalRoute}: play_start must fire exactly once`);
    assert(activated.events.some((event) => event.name === 'tool_start'), `${canonicalRoute}: tool_start missing`);
    assert(/is-loading|is-loaded/.test(activated.status), `${canonicalRoute}: loading/loaded state missing`);
  }

  await browser.close();
  console.log(`OK: ${gameRoutes.length}/${gameRoutes.length} game routes have click-to-play, one play_start, tool_start, JSON-LD, canonical, and 390px no-overflow`);
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
