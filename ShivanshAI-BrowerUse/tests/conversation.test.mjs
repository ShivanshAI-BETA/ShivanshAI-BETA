import test from 'node:test';
import assert from 'node:assert/strict';
import { browserIntent, conversation, parseAction, respond } from '../src/sidepanel/conversation.ts';
import { checkControl, requestedURL } from '../src/sidepanel/browser.ts';

const user = (text) => ({ role: 'user', text });
function run(text, responses, overrides = {}) {
  const observations = [], actions = [], prompts = [], parts = [];
  const options = {
    messages: [user(text)], browser: true, signal: new AbortController().signal,
    status() {}, delta(part) { parts.push(part); },
    async observe(visual) {
      observations.push(visual);
      return {
        context: 'Page ' + observations.length, screenshot: visual ? 'local screenshot' : undefined,
        async perform(action) { actions.push(action); return 'Clicked next'; },
      };
    },
    async generate(prompt, signal, stream) {
      prompts.push(prompt);
      const response = responses.shift();
      assert.ok(response, 'unexpected model call');
      stream(response);
      return response;
    },
    ...overrides,
  };
  return { observations, actions, prompts, parts, result: respond(options) };
}

test('ordinary chat and browser-off turns never observe the tab or execute chat text', async () => {
  const json = '{"type":"click","controlId":0}';
  for (const [text, browser] of [['Explain how buttons work', true], ['Click next', false]]) {
    const turn = run(text, [json], { browser });
    assert.equal(await turn.result, json);
    assert.deepEqual(turn.observations, []);
    assert.deepEqual(turn.actions, []);
  }
});

test('routes page reading and direct commands separately', () => {
  for (const text of ['Hey', 'How do I click a link?', 'Do not browse', 'Tell me about open source']) assert.equal(browserIntent(text), 'chat');
  for (const text of ['Explain this chart on my screen', 'Summarize this page', 'What is the selected text?']) assert.equal(browserIntent(text), 'read');
  for (const text of ['Please click next', 'Open https://example.com', 'Can you scroll down?', '/browse see more']) assert.equal(browserIntent(text), 'act');
});

test('only visual questions request a screenshot, read requests never call a planner', async () => {
  const turn = run('Explain this chart on my screen', ['The line rises.']);
  assert.equal(await turn.result, 'The line rises.');
  assert.deepEqual(turn.observations, [true]);
  assert.equal(turn.prompts[0].screenshot, 'local screenshot');
  assert.deepEqual(turn.actions, []);
});

test('refreshes the page after every action and streams only the conversational answer', async () => {
  const turn = run('Click Next twice', ['{"type":"click","controlId":3}', '{"type":"click","controlId":4}', '{"type":"done"}', 'Now on page 3.']);
  assert.equal(await turn.result, 'Now on page 3.');
  assert.deepEqual(turn.actions.map(a => a.controlId), [3, 4]);
  assert.deepEqual(turn.observations, [false, false, false]);
  assert.deepEqual(turn.parts, ['Now on page 3.']);
  assert.match(turn.prompts.at(-1).messages.at(-1).content, /Page 3/);
});

test('pauses, malformed tool calls and cancellation stop before the next action', async () => {
  for (const raw of ['{"type":"pause_for_user","reason":"Please sign in."}', '{"type":"run_skill"}', 'not JSON']) {
    const turn = run('Click Next', [raw]);
    await turn.result;
    assert.deepEqual(turn.actions, []);
    assert.equal(turn.prompts.length, 1);
  }
  const stop = new AbortController();
  const turn = run('Click Next', [], {signal: stop.signal, async generate() { stop.abort(); return '{"type":"click","controlId":2}'; }});
  await assert.rejects(turn.result, { name: 'AbortError' });
  assert.deepEqual(turn.actions, []);
});

test('repeated unchanged steps and long loops are bounded', async () => {
  let n = 0;
  const repeat = run('Scroll down', Array(2).fill('{"type":"scroll","direction":"down"}'), {
    async observe() { return { context: 'Same page', perform: async () => { n++; return 'Scrolled'; } }; },
  });
  assert.match(await repeat.result, /stopped/);
  assert.equal(n, 1);
  const many = run('Scroll down', [...Array(12).fill('{"type":"scroll","direction":"down"}'), 'Enough.']);
  assert.match(await many.result, /12-step/);
  assert.equal(many.actions.length, 12);
});

test('bounded conversation keeps the latest question and prior messages', () => {
  const messages = [user('x'.repeat(12_000)), {role:'assistant', text:'apple'}, user('What fruit?')];
  const turns = conversation(messages);
  assert.equal(turns.at(-1).content, 'What fruit?');
  assert.equal(turns.at(-2).content, 'apple');
  assert.ok(turns[1].content.length < 9000);
});

test('rejects ungrounded targets, submitted forms, risky controls and arbitrary URLs', () => {
  for (const raw of ['{"type":"click","selector":"body"}', '{"type":"type","controlId":1,"submit":true,"text":"x"}', '{"type":"click","controlId":-1}', '[{"type":"go_back"}]', '{"type":"open_url","url":"javascript:void(0)"}']) {
    assert.equal(parseAction(raw), null);
  }
  for (const c of [{label:'Send'}, {submit:true}, {privateField:true}, {href:'javascript:alert(1)'}, {label:'Delete account'}]) {
    assert.throws(() => checkControl(c));
  }
  assert.doesNotThrow(() => checkControl({label:'Next', href:'https://example.com/page'}));
  assert.equal(requestedURL('Open example.com', 'https://example.com'), 'https://example.com/');
  assert.throws(() => requestedURL('Open example.com', 'https://example.com/?token=private'));
  assert.throws(() => requestedURL('Open example.com', 'https://evil.example'));
});
