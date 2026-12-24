import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createOpenAITranslation } from './openai-translation.mjs';
import { codexCandidates, codexRuntime } from './codex-runtime.mjs';
import { antigravityLaunchSpec, createAntigravityTranslation, resolveAntigravityBinary } from './antigravity.mjs';
import { localizedError, setLanguage } from './public/i18n.js';

function memorySettings(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getSetting: key => map.get(key) ?? null,
    setSetting: (key, value) => map.set(key, value),
  };
}

function makeOpenAI(t, http, initialConfig) {
  const dir = mkdtempSync(join(tmpdir(), 'sr-diag-openai-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'openai.json');
  if (initialConfig) writeFileSync(file, JSON.stringify(initialConfig), { mode: 0o600 });
  const settings = memorySettings({
    direct_selection: JSON.stringify({ mode: 'chatgpt', model: 'gpt-6-luna', effort: 'low' }),
  });
  const engine = createOpenAITranslation({
    file,
    getSetting: settings.getSetting,
    setSetting: settings.setSetting,
    http,
    verify: async () => ({ sub: 'user-1', email: 'user@example.com' }),
    readRules: async () => ({ policy: 'Translate.', skills: [] }),
  });
  return { engine, file, settings };
}

test('OpenAI safe diagnostics cover HTTP 400, 5xx, SSE events, invalid JSON, timeout and stream end without leaking secrets', async t => {
  const secretKey = 'sk-super-secret-value-123456789';
  const secretMsg = 'CONFIDENTIAL_MESSAGE_TEXT_42';
  const sse = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  let scenario;
  const { engine } = makeOpenAI(t, async (url, init) => {
    const u = new URL(url);
    assert.equal(init.redirect, 'error');
    if (u.pathname === '/v1/models') {
      if (scenario === 'models-500') {
        return Response.json({ error: { code: 'server_error', type: 'api_error', message: `${secretKey} ${secretMsg}` } }, { status: 500 });
      }
      if (scenario === 'models-bad-json') {
        return new Response(`not-json ${secretKey}`, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (scenario === 'models-timeout') {
        const err = new Error(`timed out ${secretKey}`);
        err.name = 'TimeoutError';
        throw err;
      }
      return Response.json({ models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list' }] });
    }
    if (scenario === 'http-400') {
      return Response.json(
        { error: { code: 'unsupported_parameter', type: 'invalid_request_error', message: `bad effort ${secretKey} ${secretMsg}` } },
        { status: 400 },
      );
    }
    if (scenario === 'http-400-secret-code') {
      return Response.json(
        { error: { code: secretKey, type: `bad ${secretMsg}`, message: secretMsg } },
        { status: 400 },
      );
    }
    if (scenario === 'http-502') {
      return Response.json({ error: { code: 'bad_gateway', type: 'server_error', message: secretMsg } }, { status: 502 });
    }
    if (scenario === 'sse-failed') {
      return new Response(sse({
        type: 'response.failed',
        response: { error: { code: 'server_error', type: 'api_error', message: `${secretKey} ${secretMsg}` } },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'sse-incomplete') {
      return new Response(sse({
        type: 'response.incomplete',
        response: { incomplete_details: { reason: 'max_output_tokens' } },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'sse-error') {
      return new Response(sse({
        type: 'error', code: 'rate_limit_exceeded', message: secretMsg,
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'sse-limit') {
      return new Response(sse({
        type: 'error', error: { code: 'subscription_sharing_usage_limit_exceeded', type: 'invalid_request_error' },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'sse-error-nested') {
      return new Response(sse({
        type: 'error', error: { code: 'server_error', type: 'tokens', message: `${secretKey} ${secretMsg}` },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'bad-json') {
      return new Response(sse({
        type: 'response.completed',
        response: { output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text: `{broken ${secretMsg}` }] }] },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (scenario === 'stream-end') {
      return new Response(sse({ type: 'response.output_text.delta', delta: secretMsg }), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (scenario === 'timeout') {
      const err = new Error(`request timeout ${secretKey}`);
      err.name = 'TimeoutError';
      throw err;
    }
    if (scenario === 'network') {
      throw new TypeError(`fetch failed ${secretKey}`, { cause: { code: 'ECONNRESET' } });
    }
    throw new Error('Unexpected scenario');
  }, {
    host: 'urn:uuid:host-1',
    key: secretKey,
    chatgpt: { clientId: 'oaiapp_existing', subject: 'user-1', access: 'plan-token', refresh: 'ref-token', expires: Date.now() + 3600_000, sharing: true },
  });

  const cases = [
    ['http-400', ['stage=request', 'http=400', 'reason=http_error', 'code=unsupported_parameter', 'type=invalid_request_error']],
    ['http-400-secret-code', ['stage=request', 'http=400', 'reason=http_error']],
    ['http-502', ['stage=request', 'http=502', 'reason=http_error', 'code=bad_gateway', 'type=server_error']],
    ['sse-failed', ['stage=stream', 'event=response.failed', 'code=server_error', 'type=api_error']],
    ['sse-incomplete', ['stage=stream', 'event=response.incomplete', 'code=max_output_tokens']],
    ['sse-error', ['stage=stream', 'event=error', 'code=rate_limit_exceeded']],
    ['sse-error-nested', ['stage=stream', 'event=error', 'code=server_error', 'type=tokens']],
    ['bad-json', ['stage=parse', 'reason=invalid_json']],
    ['stream-end', ['stage=stream', 'reason=stream_ended']],
    ['timeout', ['stage=request', 'reason=timeout']],
    ['network', ['stage=request', 'reason=network', 'code=ECONNRESET']],
  ];
  for (const [name, expectedParts] of cases) {
    scenario = name;
    await assert.rejects(() => engine.translate(secretMsg, 'ru', 'es'), error => {
      assert.equal(error.status, 502);
      assert.equal('diagnostic' in error, false, `${name} must not attach dead error.diagnostic`);
      for (const part of expectedParts) assert.ok(error.message.includes(part), `${name}: missing ${part} in ${error.message}`);
      assert.equal(error.message.includes(secretKey), false, `${name} leaked secretKey`);
      assert.equal(error.message.includes(secretMsg), false, `${name} leaked secretMsg`);
      setLanguage('en');
      const en = localizedError(error.message);
      setLanguage('ru');
      assert.match(en, /^OpenAI didn't complete the request\. Try again\. \(stage=/);
      return true;
    });
  }

  scenario = 'sse-limit';
  await assert.rejects(() => engine.translate(secretMsg, 'ru', 'es'), error => {
    assert.equal(error.status, 429);
    assert.equal(error.message, 'Лимит ChatGPT исчерпан. Проверь использование в ChatGPT. На API не переключаемся.');
    return true;
  });

  scenario = 'models-500';
  await assert.rejects(() => engine.models('chatgpt'), error => {
    assert.ok(error.message.includes('stage=models'));
    assert.ok(error.message.includes('http=500'));
    assert.equal(error.message.includes(secretKey), false);
    assert.equal(error.message.includes(secretMsg), false);
    return true;
  });
  scenario = 'models-bad-json';
  await assert.rejects(() => engine.models('chatgpt'), error => {
    assert.ok(error.message.includes('stage=models'));
    assert.ok(error.message.includes('reason=invalid_json'));
    assert.equal(error.message.includes(secretKey), false);
    return true;
  });
  scenario = 'models-timeout';
  await assert.rejects(() => engine.models('chatgpt'), error => {
    assert.ok(error.message.includes('stage=models'));
    assert.ok(error.message.includes('reason=timeout'));
    assert.equal(error.message.includes(secretKey), false);
    return true;
  });
});

test('OpenAI preserves legacy Dialog clientId on reconnect and sends SameReply hint after disconnect', async t => {
  const { engine } = makeOpenAI(t, async url => {
    assert.equal(new URL(url).pathname, '/api/accounts/oauth/revoke');
    return new Response(null, { status: 200 });
  }, {
    host: 'urn:uuid:host-1',
    chatgpt: { clientId: 'oaiapp_legacy_dialog', subject: 'user-1', access: 'old', refresh: 'ref', expires: Date.now() + 3600_000, sharing: true },
  });
  const reconnectUrl = new URL(engine.startSignIn('http://127.0.0.1:4318').url);
  assert.equal(reconnectUrl.searchParams.get('client_id'), 'oaiapp_legacy_dialog');
  assert.equal(reconnectUrl.searchParams.has('agent_name_hint'), false);
  await engine.disconnect('chatgpt');
  const freshUrl = new URL(engine.startSignIn('http://127.0.0.1:4318').url);
  assert.equal(freshUrl.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(freshUrl.searchParams.get('agent_name_hint'), 'SameReply');
});

test('Codex Windows discovery checks app paths and distinguishes missing, launch failure and version mismatch', async () => {
  const env = {
    PATH: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\sergey',
    LOCALAPPDATA: 'C:\\Users\\sergey\\AppData\\Local',
  };
  const localAppExe = 'C:\\Users\\sergey\\AppData\\Local\\Programs\\Codex\\resources\\codex.exe';
  const aliasExe = 'C:\\Users\\sergey\\AppData\\Local\\Microsoft\\WindowsApps\\codex.exe';
  const wingetExe = 'C:\\Users\\sergey\\AppData\\Local\\Microsoft\\WinGet\\Links\\codex.exe';
  const candidates = codexCandidates({ platform: 'win32', env });
  assert.deepEqual(candidates, [
    'C:\\Windows\\System32\\codex.exe',
    localAppExe,
    'C:\\Users\\sergey\\AppData\\Local\\Programs\\Codex\\codex.exe',
    aliasExe,
    wingetExe,
  ]);

  const missing = codexRuntime('C:\\Tools', {
    platform: 'win32', env, override: '', exists: () => false,
  });
  assert.deepEqual(await missing.check(), { installed: false, installable: false, reason: 'missing', code: 'ENOENT' });

  const mismatch = codexRuntime('C:\\Tools', {
    platform: 'win32', env, override: '',
    exists: file => file === localAppExe,
    runCommand: async () => ({ stdout: 'something-else 9.9.9\n' }),
  });
  assert.deepEqual(await mismatch.check(), { installed: false, installable: false, reason: 'version_mismatch' });

  const denied = codexRuntime('C:\\Tools', {
    platform: 'win32', env, override: '',
    exists: file => file === localAppExe,
    runCommand: async () => { throw Object.assign(new Error('nope'), { code: 'EACCES' }); },
  });
  assert.deepEqual(await denied.check(), { installed: false, installable: false, reason: 'permission_denied', code: 'EACCES' });

  const fallback = codexRuntime('C:\\Tools', {
    platform: 'win32', env, override: '',
    exists: file => file === localAppExe || file === aliasExe,
    runCommand: async file => file === localAppExe
      ? { stdout: 'incompatible 0.1' }
      : { stdout: 'codex-cli 0.177.4\n' },
  });
  assert.deepEqual(await fallback.check(), { installed: true, installable: false });
  assert.equal(fallback.binary(), aliasExe);
});

test('Antigravity Windows resolves .exe/.cmd, quotes cmd launch safely and explains desktop-only install', async () => {
  const env = {
    PATH: 'C:\\Tools Bin',
    USERPROFILE: 'C:\\Users\\sergey',
    LOCALAPPDATA: 'C:\\Users\\sergey\\AppData\\Local',
    APPDATA: 'C:\\Users\\sergey\\AppData\\Roaming',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  };
  const cmdFile = 'C:\\Users\\sergey\\AppData\\Roaming\\npm\\agy.cmd';
  const exeFile = 'C:\\Tools Bin\\agy.exe';
  const desktopExe = 'C:\\Users\\sergey\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe';

  assert.deepEqual(
    resolveAntigravityBinary('agy', { platform: 'win32', env, exists: file => file === exeFile || file === cmdFile }),
    { command: exeFile, desktopOnly: false },
  );
  assert.deepEqual(
    resolveAntigravityBinary('agy', { platform: 'win32', env, exists: file => file === cmdFile }),
    { command: cmdFile, desktopOnly: false },
  );
  assert.deepEqual(
    resolveAntigravityBinary('agy', { platform: 'win32', env, exists: file => file === desktopExe }),
    { command: '', desktopOnly: true },
  );

  const spec = antigravityLaunchSpec(cmdFile, ['acp', '--add-dir', 'C:\\Users\\My Name\\tmp'], { platform: 'win32', env });
  assert.equal(spec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(spec.windowsVerbatimArguments, true);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.ok(spec.args[3].includes('"C:\\Users\\My Name\\tmp"'));
  assert.throws(() => antigravityLaunchSpec(cmdFile, ['--add-dir', 'C:\\bad%PATH%'], { platform: 'win32', env }), { status: 503 });

  const exeSpec = antigravityLaunchSpec(exeFile, ['acp'], { platform: 'win32', env });
  assert.equal(exeSpec.command, exeFile);
  assert.equal(exeSpec.windowsVerbatimArguments, false);

  let launched = 0;
  const desktopOnly = createAntigravityTranslation({
    platform: 'win32', env, exists: file => file === desktopExe,
    getSetting: () => null, setSetting: () => {},
    launch: () => { launched++; return new EventEmitter(); },
  });
  await assert.rejects(() => desktopOnly.models(), error => {
    assert.equal(error.status, 503);
    assert.match(error.message, /настольное приложение Antigravity.*CLI agy/);
    return true;
  });
  assert.equal(launched, 0);

  let captured;
  const viaCmd = createAntigravityTranslation({
    platform: 'win32', env, exists: file => file === cmdFile,
    getSetting: () => null, setSetting: () => {},
    launch(command, args, options) {
      captured = { command, args, options };
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => child.emit('close', 0);
      child.stdin.setEncoding('utf8').on('data', chunk => {
        const msg = JSON.parse(chunk);
        if (msg.method === 'initialize') child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
        if (msg.method === 'session/new') child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [] } }) + '\n');
      });
      return child;
    },
  });
  assert.deepEqual(await viaCmd.models(), []);
  assert.equal(captured.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(captured.options.windowsVerbatimArguments, true);
});
