const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.py'), 'utf8');
const script = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]).find(script => script.includes('function renderJobs('));
assert.ok(script, 'The application UI script must be tested');

function loadUI(protocol = 'http:') {
  const cards = [];
  const sockets = [];
  const parakeetOption = { disabled: false };
  const elements = {
    'job-list': { innerHTML: '', appendChild: card => cards.push(card) },
    totalTime: { textContent: '' },
    language: { value: 'en' },
    model: { value: 'parakeet', querySelector: () => parakeetOption },
  };
  const context = vm.createContext({
    document: {
      getElementById: id => elements[id],
      createElement: () => ({}),
      addEventListener: () => {},
    },
    location: { protocol, host: 'transcription.example:8443' },
    WebSocket: function (url) { sockets.push(url); },
  });
  vm.runInContext(script, context);
  return { context, cards, sockets, elements, parakeetOption };
}

for (const field of ['original_filename', 'mode', 'language', 'model', 'status', 'error']) {
  test(`renders ${field} as escaped text`, () => {
    const { context, cards } = loadUI();
    const payload = '<img src=x onerror="window.xss=1"> & \'quoted\'';
    const job = {
      original_filename: 'tone.wav', input_file: 'tone.wav', mode: 'one',
      language: 'en', status: 'failed', [field]: payload,
    };
    context.renderJobs({ synthetic: job });
    assert.equal(cards.length, 1);
    assert.ok(!cards[0].innerHTML.includes('<img'));
    assert.ok(cards[0].innerHTML.includes('&lt;img src=x onerror=&quot;window.xss=1&quot;&gt; &amp; &#39;quoted&#39;'));
  });
}

for (const [progress, eta, expected] of [
  [0, null, 'calculating...'],
  [0, undefined, 'calculating...'],
  [100, 0, 'finishing up...'],
  [90, 1, 'finishing up...'],
  [40, 75, '1m 15s'],
]) {
  test(`processing job at ${progress}% with ETA ${eta} shows ${expected}`, () => {
    const { context, cards } = loadUI();
    context.renderJobs({ synthetic: {
      original_filename: 'tone.wav', mode: 'one', language: 'en', model: 'parakeet',
      status: 'processing', progress, eta,
    } });
    assert.ok(cards[0].innerHTML.includes(`(ETA: ${expected})`));
  });
}

test('retains job labels and download controls', () => {
  const { context, cards } = loadUI();
  context.renderJobs({ synthetic: {
    original_filename: 'tone.wav', mode: 'one', language: 'en', model: 'parakeet', status: 'done',
  } });
  assert.ok(cards[0].innerHTML.includes('tone.wav'));
  assert.ok(cards[0].innerHTML.includes('Language: English'));
  assert.ok(cards[0].innerHTML.includes('Model: Parakeet Unified'));
  assert.ok(cards[0].innerHTML.includes('href="/download/synthetic/without"'));
  assert.ok(cards[0].innerHTML.includes('href="/download/synthetic/with"'));
  assert.ok(cards[0].innerHTML.includes("removeJob('synthetic')"));
});

test('falls back to job id when original_filename and input_file are missing or empty', () => {
  const { context, cards } = loadUI();
  context.renderJobs({
    job1: { mode: 'one', language: 'en', model: 'whisper', status: 'failed' },
    job2: { original_filename: '', input_file: '', mode: 'one', language: 'en', model: 'whisper', status: 'failed' },
    job3: { input_file: 'C:\\uploads\\clip.wav', mode: 'one', language: 'en', model: 'whisper', status: 'done' },
    job4: { input_file: 'jobs/abc/audio.wav', mode: 'one', language: 'en', model: 'whisper', status: 'done' },
  });
  assert.equal(cards.length, 4);
  assert.ok(cards[0].innerHTML.includes('>job1</div>'));
  assert.ok(cards[1].innerHTML.includes('>job2</div>'));
  assert.ok(cards[2].innerHTML.includes('>clip.wav</div>'));
  assert.ok(cards[3].innerHTML.includes('>audio.wav</div>'));
});

test('switches to Whisper for German and back to Parakeet for English', () => {
  const { context, elements, parakeetOption } = loadUI();
  elements.language.value = 'de';
  context.syncModelWithLanguage();
  assert.equal(elements.model.value, 'whisper');
  assert.equal(parakeetOption.disabled, true);
  elements.language.value = 'en';
  context.syncModelWithLanguage();
  assert.equal(elements.model.value, 'parakeet');
  assert.equal(parakeetOption.disabled, false);
});

for (const [protocol, expected] of [['http:', 'ws:'], ['https:', 'wss:']]) {
  test(`uses ${expected} for a page served over ${protocol}`, () => {
    const { context, sockets } = loadUI(protocol);
    context.connectWebSocket();
    assert.deepEqual(sockets, [`${expected}//transcription.example:8443/ws`]);
  });
}
