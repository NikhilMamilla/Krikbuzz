import { LlmClient, type LlmProvider } from './client';
import { DEFAULT_BASE_URLS, loadLlmEnv, type LlmEnv, type ProviderName } from './env';

// npm run llm:check [-- --filter <regex>] [-- --all] [-- --model google=<id> ...]
// For each provider with a key: lists the models that key can use (GET /models), then makes one tiny classification
// call with the configured model and reports latency and success. Use it to choose model names; never guess them.
// It prints names, counts and timings only: every line goes through redact(), so a key can not appear in the output.

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const overrides = new Map<string, string>();
args.forEach((a, i) => { if (a === '--model' && args[i + 1]?.includes('=')) { const [k, ...rest] = args[i + 1]!.split('='); overrides.set(k!.toLowerCase(), rest.join('=')); } });

const secrets: string[] = [];
const redact = (s: string) => secrets.reduce((out, k) => out.split(k).join('[key]'), s);
const say = (s = '') => console.log(redact(s));

// Not chat models, so never useful for classification.
const NOT_CHAT = /embed|imagen|image|tts|whisper|rerank|guard|moderation|veo|aqa|vision-only|audio|speech|transcri|video|ocr/i;

async function listModels(base: string, key: string): Promise<{ status: number; ids: string[] } | { error: string }> {
  try {
    const res = await fetch(`${base.replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { status: res.status, ids: [] };
    const body = (await res.json()) as { data?: { id?: unknown }[]; models?: { name?: unknown }[] };
    const raw = body.data?.map((m) => m.id) ?? body.models?.map((m) => m.name) ?? [];
    return { status: res.status, ids: raw.filter((x): x is string => typeof x === 'string') };
  } catch (err) {
    return { error: (err as { name?: string }).name === 'TimeoutError' ? 'timed out' : 'network error' };
  }
}

async function checkOne(name: ProviderName, env: LlmEnv): Promise<boolean> {
  const P = name.toUpperCase() as Uppercase<ProviderName>;
  const key = env[`${P}_API_KEY`];
  say(`== ${name}`);
  if (!key) { say('   no API key set: skipped'); return true; }
  secrets.push(key);
  const base = env[`${P}_BASE_URL`] || DEFAULT_BASE_URLS[name];
  say(`   base URL: ${base}`);

  const listed = await listModels(base, key);
  if ('error' in listed) say(`   GET /models: ${listed.error}`);
  else if (listed.status !== 200) say(`   GET /models: HTTP ${listed.status}`);
  else {
    const chat = listed.ids.filter((id) => !NOT_CHAT.test(id));
    const re = value('filter') ? new RegExp(value('filter')!, 'i') : null;
    const shown = (re ? chat.filter((id) => re.test(id)) : chat);
    const cap = flag('all') ? shown.length : 40;
    say(`   GET /models: HTTP 200, ${listed.ids.length} models (${chat.length} look like chat models${re ? `, ${shown.length} match the filter` : ''})`);
    for (const id of shown.slice(0, cap)) say(`     ${id}`);
    if (shown.length > cap) say(`     ... ${shown.length - cap} more (use --filter <regex> or --all)`);
  }

  const model = overrides.get(name) || env[`${P}_MODEL`];
  if (!model) { say(`   model: not set. Pick one from the list and set ${P}_MODEL (or try it with --model ${name}=<id>)`); return true; }
  const provider: LlmProvider = { name, baseUrl: base, apiKey: key, model };
  let failure = '';
  const client = new LlmClient([provider], { dailyBudget: 10, providerTimeoutMs: 20_000, log: { warn: (o) => { failure = String((o as { failure?: string }).failure ?? ''); } } });
  try {
    const r = await client.complete({
      deadlineMs: 25_000, maxTokens: 80,
      messages: [
        { role: 'system', content: 'Classify the message in the user turn. Reply with only this JSON: {"blocked": true} if it is abusive, otherwise {"blocked": false}.' },
        { role: 'user', content: 'what a brilliant yorker, well bowled' },
      ],
    });
    say(`   model ${model}: OK in ${r.latencyMs} ms, reply: ${r.text.replace(/\s+/g, ' ').slice(0, 80)}`);
    return true;
  } catch {
    say(`   model ${model}: FAILED (${failure || 'unavailable'})`);
    return false;
  }
}

async function main() {
  const env = loadLlmEnv();
  say(`providers in failover order: ${env.LLM_PROVIDERS.join(', ')}`);
  let ok = true;
  for (const name of env.LLM_PROVIDERS) ok = (await checkOne(name, env)) && ok;
  say(ok ? '\nDone.' : '\nAt least one configured model failed; choose another with --model <provider>=<id>.');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(redact(err instanceof Error ? err.message : 'failed'));
  process.exit(1);
});
