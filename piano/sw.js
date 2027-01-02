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
  'app.js': 'sha256-lYMjo8eJVNeOUwcHkJIboVrTkvbft3QzT4Hm325LrbQ=',
  'box.js': 'sha256-p8tXSKts+7Y1cUymZsp4WIJPKgtI9M8uww89PiH/jGQ=',
  'capture-worklet.js': 'sha256-QvGMJ0lhTuU5HuFsczr2mLL+ZvOEo0VyPx5GnOqGOB0=',
  'chart.js': 'sha256-RdWDmZPAvScdwKaOQvAO2EYtsIoI2rsy259tnusbYJc=',
  'engine-worker.js': 'sha256-At5sBkl09aIIMrHpCqT4PwSdywh/fdlMWGLMuu2bc6U=',
  'engine.js': 'sha256-KttnC/zwDXxc/iQChQ6gG8eEAKrCr4arX6PZzmeTE5g=',
  'engraving.js': 'sha256-mfg7/Ax7qPEJmoMHNNtYSVIbw+9XalW4EPETqMSs7ak=',
  'fingering.js': 'sha256-Wc2oD7XfaWtH3MVd55cCCUYHeRUmA8vRdyqHOeHzWmY=',
  'host.js': 'sha256-i2zQXKDcwwxWZmoAFpB5YKVyedmkavPrk3oPVzULbuY=',
  'icon-192.png': 'sha256-ecDiucScVx8q59D77i1LBsK3cUbLqrmr20kGfk3XI9s=',
  'icon-512.png': 'sha256-QuDsjmsSuFLqb0wLvceHFs1wu+Ic2j4WRz4NB6G0fUI=',
  'icon-apple-180.png': 'sha256-jz4kSw3LJ3o+EtsPonRg4HHtolWLrbj8HLiuaMUHS9k=',
  'icon-cut-512.png': 'sha256-geJNwsGAFfaACKBgGtK++LKDTRrlx7qjguDpfbiJ14E=',
  'index.html': 'sha256-hAJCqjmAP22wKhA9U/myaE+EQZLvcvDERSAhojYhakw=',
  'levels.js': 'sha256-14RsB8S8zUa/B5HoZb7azqlN7y3iMcJuNR7YZSoGq+k=',
  'library.js': 'sha256-M1wVngOhZ5O1+OHRN3y8v+OGzKEwe2sNb3fIBe0dhmU=',
  'loudness.js': 'sha256-Gi9TeyB7oOEKXgYmhbySvwEW8EvmDcHbiR0q0/o2e80=',
  'lyric-rows.js': 'sha256-D9vKN044D3KmvaJv+VVhvhD58gVb6Fw28ARphtRueJw=',
  'lyrics.js': 'sha256-vNL+rkL62pTK9c8uir46iDJZM8Hhy7IsxN0RVZAU+fU=',
  'main.js': 'sha256-2HEC/F7VTjxGT9sh3pJgaWPDj7n0dzcUEME8E/UoPZQ=',
  'manifest.webmanifest': 'sha256-9OXvtjfIFipC7Sa6kMAvvdXnAleix6GREkjtEKBB+RQ=',
  'matcher.js': 'sha256-gNWQrQ/ppQFowe2G396k1Ng9IMhKLEuKDCiw2sdGhd0=',
  'mic.js': 'sha256-aAqca0ZZgu3B8332HMhZA2CmprhBe4HybAhkd+YmtTY=',
  'midi-in.js': 'sha256-P0JnVr09Y7UVfnVPS+h/oBfp9x4qFGWSMrA+ij5HAbU=',
  'midifile.js': 'sha256-XiZlX3yI9uwSTJ9h57RMM1FkXs8/n8oCkv+Nt4+BXls=',
  'model.js': 'sha256-BUylzVrZnhApzlDVRBbudTCEu2uqyUKNQAQSPsyB7yY=',
  'music-glyphs.js': 'sha256-XbGqAT1kZ1bz+HoKbTes5FMRwswuxBFj2fbxH6ThE44=',
  'notation.js': 'sha256-93k/biEA1TFx4CFQ2zeQ7X+uyMj1tBadeF1jgV5++Fw=',
  'offline.js': 'sha256-QQyitOYcZUrF3/ZS/iUVW4kNlccQF3NMetippCTJG8U=',
  'playback.js': 'sha256-FArwNHvMRsohhI2gUZjPm88F2WDfFQyT1U5K4N2ZpC0=',
  'recorder.js': 'sha256-M3KHqpEPi8Ct9awWbyXO3VynCKGDGXYJ5aR+QV1LwPQ=',
  'recordings.js': 'sha256-rB5lvQeIPFUfhVvgIcnquSSkooIB6hnn03rsKSO1S2c=',
  'replay.js': 'sha256-XdeGjQN5csZc/mmAF69irFaFhjnKB56TjPwwByLTu3k=',
  'score-layout.js': 'sha256-U3fDZ60xuWh69wrtkyZ/t2ISCtiR8EdTYz96xQ98YkY=',
  'score-load.js': 'sha256-6mpB0/ZURmumzJWcqDEwTdOGVaMK8G0loKktsaxX9E0=',
  'session.js': 'sha256-EfpaEJnC3TIBo3ozk4FUXid5dNU1j2Dj9EXObSsBcik=',
  'song.js': 'sha256-MshvslShQBxHt9kGRbNvd3Sxo/4/bsMpbO97Ah45a8U=',
  'soundcheck.js': 'sha256-RlfebaYMPpo+XHTGqjArVepGigirBe1RaNgVaw505pA=',
  'sources.js': 'sha256-sLGJuPpNSRi+kMhRpo9bNDFZ1YQRXQGyV1g35LiNvmc=',
  'store.js': 'sha256-HjE10ERx4/4bw/7iakk5JzJxSXpRIeq4O3zGf7bvgF4=',
  'strikes.js': 'sha256-PdoGiro+DAZpoUQHHRtARUHtLaQOBDJSX/Qa6Bowts8=',
  'style.css': 'sha256-oHM6Kq9qjGJh+waiBOm1Ch62Rjx+3aWvKMUXJBezvjU=',
  'synth.js': 'sha256-PVnuOX8BpIF4pEAdaoAixtPkz8MZuzXWz8BHxII7d+A=',
  'take.js': 'sha256-SSC4WC1f/Rzhv+1Gt3Q/N5cqmRK/yBlQPmkaUhaLpjM=',
  'tape.js': 'sha256-Qy44lEPmopy8eYxaaqF0zQUDJdrxB2pjPLhzDPVyVyE=',
  'theory.js': 'sha256-NB5ztV895EOmC8VdtpzzQX1+oOTaothdYe+SwxvHSIE=',
  'transport.js': 'sha256-CX6bPD4yMzbPEjiyv2Zy6TXcUVsXBc9VyTxx86SxpYM=',
  'view-board.js': 'sha256-acvH0CdRfrwoZ1MKSgiVmG+auCFYBfwii9YoYOuARYM=',
  'view-data.js': 'sha256-l6gHALiKVI7aR369z5KSYLHUYqaNXUtF2cw078uSU7Q=',
  'view-glyphs.js': 'sha256-HNJbtHisv15Y4PXsF+Uv3MG9TFqWcDFNIbjMry1iRFE=',
  'view-keys.css': 'sha256-XNXfDtIqAM3kT97EABlASVRmFDdNX+vtWd2JOEGbTZc=',
  'view-keys.js': 'sha256-Mz4OQornoLK1BdXQ7jl634MRzGyWoBlY9kVyjjmlxgw=',
  'view-layout.js': 'sha256-24F4pm4S9LRrYYbhVCs09QO0GjC3mdOYCKJD2drxWOU=',
  'view-list.js': 'sha256-m4a9abuQ5G6hDhwDmINb+RbvHTgk9eSZMEzaH9QyWFs=',
  'view-lyrics.css': 'sha256-MylimzcKMy1z3ODSAFoMZ4r3evMO8XWGCdcYeItk0dc=',
  'view-lyrics.js': 'sha256-2q+YiXf6NvVMmWjrZ0uIPZ+HRjHCFkDRW2LTyn/RPEs=',
  'view-menu.js': 'sha256-30f/2VoMDZ+euxufZm9wB2XuUwpkasQ10ZMdYE0g4LA=',
  'view-opening.js': 'sha256-JbqsfZvj9VXGXsVAw0k0yHp8pPY+rQMUnpIxO7PjrrM=',
  'view-pages.css': 'sha256-g/+nJCuZ16QAMLj479zJX12bCBbIs9V86/padWz+rO4=',
  'view-pages.js': 'sha256-E9YPERuDgSJjzeN0NGM3ku7Ryk18/l0Ty1iUBkPrPUQ=',
  'view-score.css': 'sha256-lGA/av1T1SgPR60tS+GLcCddAA4Q84jRK4+FZ1+FZyM=',
  'view-score.js': 'sha256-OfkIurFXq8iw5VSV25ciRpPQz8jKEOB5NiwHPqqVtMY=',
  'view-sign.css': 'sha256-O8N9HZBIbxRMelB9MfpVPWT7rNGmC7AxeYXrcKVbaQg=',
  'view-sign.js': 'sha256-gEKNsNtpScRLNxIn4qcXoeGmXAfGO1pxXHYw6OZFmfM=',
  'view-songs.css': 'sha256-Ik4HFe5fc+QQYsQ1TlVxTULbXvlAR1j1qfJrumytdKM=',
  'view-songs.js': 'sha256-Wi60DGK1METSp8UcqRvJQPQ2ahg4/JIvkUqo34YM4PY=',
  'view-strip.css': 'sha256-Z++sOEWp5kpEt2m+RygMBEzcnz1n/LvkM2PSaFB/WTI=',
  'view-strip.js': 'sha256-NeHznMgDIUMXa5tytAn2kTGQxiQ511vu0Au2Yx3Nwo8=',
  'view-takes.css': 'sha256-l3YNqobnlRC+0cCwDv15J0R8Mtlv7t9e9UW1iJGTISI=',
  'view-takes.js': 'sha256-veYeXF2ujE71Jcs93lyBDwvzMs8v7M6ZrlBO886qQh0=',
  'view-text.js': 'sha256-9JFSKam7EmeUsVan9RDJtzYjf0WyY7bnRv5x4AT6UOU=',
  'view.js': 'sha256-oVcIIIi2qtGjDrTa7sZYksxZi7eUEOcUD0nVSwahnEI=',
  'words.js': 'sha256-d2Gl9bRgkOb445FQkDeYsNJmdI53uMeNd0sseJpj0Zk=',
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
