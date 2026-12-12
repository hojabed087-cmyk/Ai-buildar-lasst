// Persistence for the two credentials the Studio needs: the LLM endpoint it
// generates code with, and the GitHub token it pushes with. Both live in the
// existing key/value `settings` table; secrets go through the same AES-GCM
// helper as provider keys, so a database backup never contains them in clear.

import { getSetting, setSetting } from '../../db/index.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { getGitHubUser } from './github.js';
import type { StudioLlmConfig } from './generator.js';

const LLM_SETTING = 'studio.llm';
const GITHUB_SETTING = 'studio.github';

interface EncryptedValue {
  encrypted: string;
  iv: string;
  authTag: string;
}

interface StoredLlm {
  baseUrl?: string;
  model?: string;
  apiKey?: EncryptedValue;
}

interface StoredGitHub {
  token?: EncryptedValue;
  login?: string;
  avatarUrl?: string;
}

function readJson<T>(key: string): T {
  const raw = getSetting(key);
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return {} as T;
  }
}

function decryptOrNull(value?: EncryptedValue): string | null {
  if (!value) return null;
  try {
    return decrypt(value.encrypted, value.iv, value.authTag);
  } catch {
    return null;
  }
}

export interface LlmSettingsView {
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyPreview: string | null;
  source: 'custom' | 'env' | 'default';
}

/** Resolve AI Builder's direct provider config. The Studio no longer falls
 *  back to an inherited router or a shared gateway key. */
export function resolveLlmConfig(): StudioLlmConfig & { source: LlmSettingsView['source'] } {
  const stored = readJson<StoredLlm>(LLM_SETTING);
  const storedKey = decryptOrNull(stored.apiKey);
  const envKey = process.env.AI_BUILDER_LLM_API_KEY || process.env.STUDIO_LLM_API_KEY;
  const envBase = process.env.AI_BUILDER_LLM_BASE_URL || process.env.STUDIO_LLM_BASE_URL;

  const baseUrl = stored.baseUrl || envBase || 'https://api.openai.com/v1';
  const apiKey = storedKey || envKey || '';
  const model = stored.model || process.env.AI_BUILDER_LLM_MODEL || process.env.STUDIO_LLM_MODEL || 'gpt-4.1-mini';
  const source: LlmSettingsView['source'] = stored.baseUrl || storedKey ? 'custom' : envBase || envKey ? 'env' : 'default';

  return { baseUrl, apiKey, model, source };
}

export function getLlmSettingsView(): LlmSettingsView {
  const config = resolveLlmConfig();
  const stored = readJson<StoredLlm>(LLM_SETTING);
  const storedKey = decryptOrNull(stored.apiKey);
  const key = storedKey || process.env.STUDIO_LLM_API_KEY || '';
  return {
    baseUrl: config.baseUrl,
    model: config.model,
    hasApiKey: Boolean(key),
    apiKeyPreview: key ? `${key.slice(0, 4)}…${key.slice(-4)}` : null,
    source: config.source,
  };
}

export function saveLlmSettings(input: { baseUrl?: string; model?: string; apiKey?: string | null }): LlmSettingsView {
  const stored = readJson<StoredLlm>(LLM_SETTING);
  if (input.baseUrl !== undefined) {
    stored.baseUrl = input.baseUrl.trim() || undefined;
  }
  if (input.model !== undefined) {
    stored.model = input.model.trim() || undefined;
  }
  // null/empty clears a previously saved key so the env/local fallback applies
  // again; undefined leaves it untouched (the settings form sends only fields
  // the user edited).
  if (input.apiKey === null) stored.apiKey = undefined;
  else if (typeof input.apiKey === 'string' && input.apiKey.trim()) stored.apiKey = encrypt(input.apiKey.trim());

  setSetting(LLM_SETTING, JSON.stringify(stored));
  return getLlmSettingsView();
}

export interface GitHubSettingsView {
  connected: boolean;
  login: string | null;
  avatarUrl: string | null;
}

export function getGitHubToken(): string | null {
  return decryptOrNull(readJson<StoredGitHub>(GITHUB_SETTING).token);
}

export function getGitHubSettingsView(): GitHubSettingsView {
  const stored = readJson<StoredGitHub>(GITHUB_SETTING);
  const token = decryptOrNull(stored.token);
  return {
    connected: Boolean(token),
    login: stored.login ?? null,
    avatarUrl: stored.avatarUrl ?? null,
  };
}

/** Validate a token against GitHub before saving it, and remember the login so
 *  the push dialog can name the account it will publish under. */
export async function saveGitHubToken(token: string): Promise<GitHubSettingsView> {
  const user = await getGitHubUser(token.trim());
  setSetting(GITHUB_SETTING, JSON.stringify({
    token: encrypt(token.trim()),
    login: user.login,
    avatarUrl: user.avatarUrl,
  } satisfies StoredGitHub));
  return { connected: true, login: user.login, avatarUrl: user.avatarUrl };
}

export function clearGitHubToken(): void {
  setSetting(GITHUB_SETTING, JSON.stringify({} satisfies StoredGitHub));
}
