// Connection details only. Translation, privacy and sending rules are shared.
export const providers = {
  chatgpt: { name:'ChatGPT', adapter:'direct', kind:'oauth' },
  api: { name:'OpenAI', adapter:'direct', kind:'key', help:'https://platform.openai.com/api-keys' },
  claude: { name:'Claude', adapter:'claude', kind:'cli' },
  'claude-api': { name:'Claude', adapter:'claudeApi', kind:'key', help:'https://platform.claude.com/settings/keys' },
  antigravity: { name:'Antigravity', adapter:'antigravity', kind:'cli' },
  'gemini-api': { name:'Gemini', adapter:'geminiApi', kind:'key', help:'https://aistudio.google.com/api-keys' },
  codex: { name:'Codex', adapter:'translation', kind:'local' },
};

export const externalMethods = Object.entries(providers).filter(([,p]) => p.adapter !== 'direct' && p.kind !== 'local');
