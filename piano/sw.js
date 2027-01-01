// The page without a connection: this worker keeps every file of the page on the device and answers from there.
//
// FILES names them, each with the hash of what it holds. tests/offline-files.mjs writes the list, and a test fails where it is
// not what lies in the folder: a file changed without it would never reach anybody who has the page already.
//
// - When it is installed, it fetches every file that is not kept yet and checks it by its hash. So nothing is fetched twice, what
//   was broken off goes on where it stopped, and files of two releases never come together: while a new one is only half on the
//   server, a hash is wrong, the worker before this one stays in charge, and the browser tries again on the next visit.
// - What is on the list comes from the device, with a connection or without. Everything else is left to the browser.
// - A new release is fetched beside the page that is open. It takes over when the page is loaded the next time, or when the page
//   asks for it (offline.js), never under somebody's hands.

const CACHE = 'piano-follow:files';

const FILES = new Map(Object.entries({
  // the files
  'app.js': 'sha256-O54pxsUYIZzJ9N+wVUuEJOlQ3ZqSDBHZCmTv51DbW70=',
  'capture-worklet.js': 'sha256-QvGMJ0lhTuU5HuFsczr2mLL+ZvOEo0VyPx5GnOqGOB0=',
  'chart.js': 'sha256-wcFIOyaaFQA61GnR2fwUq7auXHhKB648SKuKPGYhtxk=',
  'engine-worker.js': 'sha256-SEe5p9MfSyU7Z03dsQZC0kdshB6XU/Tw5IY5TkN/q0E=',
  'engine.js': 'sha256-KttnC/zwDXxc/iQChQ6gG8eEAKrCr4arX6PZzmeTE5g=',
  'engraving.js': 'sha256-tOMeZZZ6pMs9/AW2KfZFbJZAGpkcHNtn5rlpFMqjVyo=',
  'host.js': 'sha256-i2zQXKDcwwxWZmoAFpB5YKVyedmkavPrk3oPVzULbuY=',
  'icon-192.png': 'sha256-ecDiucScVx8q59D77i1LBsK3cUbLqrmr20kGfk3XI9s=',
  'icon-512.png': 'sha256-QuDsjmsSuFLqb0wLvceHFs1wu+Ic2j4WRz4NB6G0fUI=',
  'icon-apple-180.png': 'sha256-jz4kSw3LJ3o+EtsPonRg4HHtolWLrbj8HLiuaMUHS9k=',
  'icon-cut-512.png': 'sha256-geJNwsGAFfaACKBgGtK++LKDTRrlx7qjguDpfbiJ14E=',
  'index.html': 'sha256-3GBOZf8f4xTeev1Q+APXOiot5nI8pNAd4X6oNNnqFfY=',
  'levels.js': 'sha256-14RsB8S8zUa/B5HoZb7azqlN7y3iMcJuNR7YZSoGq+k=',
  'library.js': 'sha256-LhdiZe3o26IxF4AG13gy2uUqXeXmn3LIOFnLTrkXMrg=',
  'loudness.js': 'sha256-Gi9TeyB7oOEKXgYmhbySvwEW8EvmDcHbiR0q0/o2e80=',
  'lyric-rows.js': 'sha256-D9vKN044D3KmvaJv+VVhvhD58gVb6Fw28ARphtRueJw=',
  'lyrics.js': 'sha256-vNL+rkL62pTK9c8uir46iDJZM8Hhy7IsxN0RVZAU+fU=',
  'main.js': 'sha256-2HEC/F7VTjxGT9sh3pJgaWPDj7n0dzcUEME8E/UoPZQ=',
  'manifest.webmanifest': 'sha256-9OXvtjfIFipC7Sa6kMAvvdXnAleix6GREkjtEKBB+RQ=',
  'matcher.js': 'sha256-gNWQrQ/ppQFowe2G396k1Ng9IMhKLEuKDCiw2sdGhd0=',
  'mic.js': 'sha256-7ZQdio3TuIO3jONuiUa1IeXJWCuaFEJB5Sd1NpCQ6c8=',
  'midi-in.js': 'sha256-Qckzbrcz/sGMleyw7z3DpTACm5FiXEl9qX1+jbVqKIw=',
  'midifile.js': 'sha256-XiZlX3yI9uwSTJ9h57RMM1FkXs8/n8oCkv+Nt4+BXls=',
  'model.js': 'sha256-1qwIZgbZMNCPIXzlOpkFzgwK/qNZYr89xVVUeNxtmW0=',
  'music-glyphs.js': 'sha256-uMyEHk68BYf2FVyY/aleYG9+MYYB98fWJ5hxGyRfo8k=',
  'notation.js': 'sha256-93k/biEA1TFx4CFQ2zeQ7X+uyMj1tBadeF1jgV5++Fw=',
  'offline.js': 'sha256-QQyitOYcZUrF3/ZS/iUVW4kNlccQF3NMetippCTJG8U=',
  'playback.js': 'sha256-FArwNHvMRsohhI2gUZjPm88F2WDfFQyT1U5K4N2ZpC0=',
  'score-layout.js': 'sha256-y9b+V9AtmZJodp5nr5IkJyKDV2bhlJDUhsLSVjEtlvo=',
  'score-load.js': 'sha256-6mpB0/ZURmumzJWcqDEwTdOGVaMK8G0loKktsaxX9E0=',
  'session.js': 'sha256-EfpaEJnC3TIBo3ozk4FUXid5dNU1j2Dj9EXObSsBcik=',
  'song.js': 'sha256-MshvslShQBxHt9kGRbNvd3Sxo/4/bsMpbO97Ah45a8U=',
  'soundcheck.js': 'sha256-RlfebaYMPpo+XHTGqjArVepGigirBe1RaNgVaw505pA=',
  'sources.js': 'sha256-qbfrRYsWWmmMSEbP32GSyxCV2zyTlnPDTfckroH7+KE=',
  'store.js': 'sha256-oTH+f2VIbo7b56BowNHSfYib3dJYAYzimwomvdw8EV8=',
  'strikes.js': 'sha256-PdoGiro+DAZpoUQHHRtARUHtLaQOBDJSX/Qa6Bowts8=',
  'style.css': 'sha256-oHM6Kq9qjGJh+waiBOm1Ch62Rjx+3aWvKMUXJBezvjU=',
  'synth.js': 'sha256-PVnuOX8BpIF4pEAdaoAixtPkz8MZuzXWz8BHxII7d+A=',
  'theory.js': 'sha256-NB5ztV895EOmC8VdtpzzQX1+oOTaothdYe+SwxvHSIE=',
  'transport.js': 'sha256-CX6bPD4yMzbPEjiyv2Zy6TXcUVsXBc9VyTxx86SxpYM=',
  'view-board.js': 'sha256-acvH0CdRfrwoZ1MKSgiVmG+auCFYBfwii9YoYOuARYM=',
  'view-data.js': 'sha256-GDeOipTpMnBqkJ07suqY4Czv38NSzfz7K0rgmM2qigw=',
  'view-glyphs.js': 'sha256-fDWp4njpiNj+hymzNxTxjDqbsRrQ9NQL3V6CHIEpK8M=',
  'view-keys.css': 'sha256-2Ge8d+4n9p0vS64LpSLhY2tWp4sLobQ5jdwQ5r2r5Tk=',
  'view-keys.js': 'sha256-/3WsAmaQwUDJSGyNWaB42zlx4ZHpxf8+CpTRTkDcYQM=',
  'view-layout.js': 'sha256-ryNO39pK711eeQ+seBN1p1ngBs8QkQ6seWP3slshQR4=',
  'view-lyrics.css': 'sha256-MylimzcKMy1z3ODSAFoMZ4r3evMO8XWGCdcYeItk0dc=',
  'view-lyrics.js': 'sha256-2q+YiXf6NvVMmWjrZ0uIPZ+HRjHCFkDRW2LTyn/RPEs=',
  'view-menu.js': 'sha256-PTHaQOC7+0h9yshTyF44ItUI9gq9nNUNIIciirbEbf0=',
  'view-opening.js': 'sha256-JbqsfZvj9VXGXsVAw0k0yHp8pPY+rQMUnpIxO7PjrrM=',
  'view-pages.css': 'sha256-K4Qk8PhNnuNP78TbE+uOjgYAKNR3d4r09+TjOsD7Y1U=',
  'view-pages.js': 'sha256-1zGGaS9EvQaOIxT6NqZBHF33i1zb+SsXUYYfg3hW3yU=',
  'view-score.css': 'sha256-lGA/av1T1SgPR60tS+GLcCddAA4Q84jRK4+FZ1+FZyM=',
  'view-score.js': 'sha256-qEEOg7qaCpbPRn6oL7dGamwIxw7nQIFJpQMRFGRDfTs=',
  'view-sign.css': 'sha256-yJKT67S1VeGwu5r/XIsBqYQrX0i49xQRiIwZsbLecQU=',
  'view-sign.js': 'sha256-awtAZjfLTKdS/cWgfZunwByMCttboMgMPc2/2Oe26T4=',
  'view-songs.css': 'sha256-9ZbevAsRn6kJorNEuwYCAC79+N4ceuq4JlOGhbBXIy4=',
  'view-songs.js': 'sha256-7VVMEH3yGjjljYlWJJzJVb2wVyp8pGSnuca9znIoZlE=',
  'view-strip.css': 'sha256-Z++sOEWp5kpEt2m+RygMBEzcnz1n/LvkM2PSaFB/WTI=',
  'view-strip.js': 'sha256-NeHznMgDIUMXa5tytAn2kTGQxiQ511vu0Au2Yx3Nwo8=',
  'view-text.js': 'sha256-j+wHjThMFoIZObanuFKydn6gHL7K4vnFik908ZovA3E=',
  'view.js': 'sha256-HdtR2PGzrRS2yenegL0fC7onCN6TB5qKytrdD2NoI7Q=',
  'words.js': 'sha256-wC2MEvxKPAy3gBeGphQz6UpKrre6uJbYUQRrO4siZbQ=',
  // the end of the files
}));

const FOLDER = new URL('./', self.location.href).href;

// What a file is kept under: its address and its hash, so that those of two releases lie side by side.
function entry(name) {
  const address = new URL(name, FOLDER);
  address.search = FILES.get(name);
  return address.href;
}

// The page itself is asked for by its folder, as people do: some servers pass on whoever names index.html, and an answer that has
// been passed on is none a browser takes for a page.
const addressOf = (name) => (name === 'index.html' ? FOLDER : FOLDER + name);

async function keepAll() {
  const cache = await caches.open(CACHE);
  const outcomes = await Promise.allSettled([...FILES].map(async ([name, integrity]) => {
    if (await cache.match(entry(name))) return;
    await cache.put(entry(name), await fetch(new Request(addressOf(name), { cache: 'no-cache', integrity })));
  }));
  const failed = outcomes.find(({ status }) => status === 'rejected');
  if (failed) throw failed.reason;
}

async function takeOver() {
  const cache = await caches.open(CACHE);
  const own = new Set([...FILES.keys()].map(entry));
  const others = (await cache.keys()).filter(({ url }) => !own.has(url));
  await Promise.all(others.map((request) => cache.delete(request)));
  await self.clients.claim(); // the page of the first visit, too, may lose the connection before it has fetched everything
}

/** The file a request is for, as the list names it; '' for what is none of this worker's business. */
function nameOf({ method, mode, url }) {
  const { origin, pathname, search } = new URL(url);
  const address = origin + pathname;
  if (method !== 'GET' || !address.startsWith(FOLDER)) return '';
  const name = address.slice(FOLDER.length);
  if (mode === 'navigate') return ['', 'index.html'].includes(name) ? 'index.html' : ''; // whatever was hung on to the address
  return !search && FILES.has(name) ? name : '';
}

async function fromDevice(name, request) {
  const kept = await caches.match(entry(name), { cacheName: CACHE }).catch(() => null);
  return kept || fetch(request);
}

// What is shown for the moment in which a new release takes over. Its worker is told to, and as soon as it has, the page is
// loaded again, and comes from that one.
const TURN = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Piano</title>
<meta name="color-scheme" content="light dark">
<script>
const again = () => location.reload();
navigator.serviceWorker.addEventListener('controllerchange', again);
navigator.serviceWorker.getRegistration().then((registration) => { if (!registration.waiting) again(); });
setTimeout(again, 2000);
</script>`;
let turns = 0; // should it not take over after all, the page comes as it was

async function page(request) {
  const { waiting } = self.registration;
  if (!waiting || turns > 1) return fromDevice('index.html', request);
  turns += 1;
  waiting.postMessage('take over');
  return new Response(TURN, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

// Twice: the release before this one may take over while this one is still fetching, and throws away what is not its own then.
self.addEventListener('install', (event) => event.waitUntil(keepAll().then(keepAll)));
self.addEventListener('activate', (event) => event.waitUntil(takeOver()));
self.addEventListener('message', ({ data }) => {
  if (data === 'take over') self.skipWaiting();
});
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const name = nameOf(request);
  if (name) event.respondWith(request.mode === 'navigate' ? page(request) : fromDevice(name, request));
});
