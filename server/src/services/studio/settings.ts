// Per-user persistence for AI Builder Studio settings and GitHub credentials.
// Values are encrypted before storage; legacy global settings are read only as
// a migration fallback for the first user who has not saved a personal value.
import { getDb, getSetting } from '../../db/index.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { getGitHubUser } from './github.js';
import type { StudioLlmConfig } from './generator.js';

const LLM_SETTING = 'studio.llm';
const GITHUB_SETTING = 'studio.github';
interface EncryptedValue { encrypted: string; iv: string; authTag: string }
interface StoredLlm { baseUrl?: string; model?: string; apiKey?: EncryptedValue }
interface StoredGitHub { token?: EncryptedValue; login?: string; avatarUrl?: string }

function readJson<T>(key: string, userId?: number): T {
  if (userId) {
    const row = getDb().prepare('SELECT value FROM studio_user_settings WHERE user_id = ? AND key = ?').get(userId, key) as { value: string } | undefined;
    if (row) { try { return JSON.parse(row.value) as T } catch { return {} as T } }
  }
  const raw = getSetting(key); if (!raw) return {} as T;
  try { return JSON.parse(raw) as T } catch { return {} as T }
}
function readUserJson<T>(key: string, userId: number): T {
  const row = getDb().prepare('SELECT value FROM studio_user_settings WHERE user_id = ? AND key = ?').get(userId, key) as { value: string } | undefined;
  if (!row) return {} as T;
  try { return JSON.parse(row.value) as T } catch { return {} as T }
}
function writeJson(key: string, value: unknown, userId?: number): void {
  if (!userId) throw new Error('Studio settings require an authenticated user');
  getDb().prepare(`INSERT INTO studio_user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(userId, key, JSON.stringify(value));
}
function decryptOrNull(value?: EncryptedValue): string | null { if (!value) return null; try { return decrypt(value.encrypted, value.iv, value.authTag) } catch { return null } }

export interface LlmSettingsView { baseUrl: string; model: string; hasApiKey: boolean; apiKeyPreview: string | null; source: 'custom' | 'env' | 'default' }
export function resolveLlmConfig(userId?: number): StudioLlmConfig & { source: LlmSettingsView['source'] } {
  const stored = userId ? readUserJson<StoredLlm>(LLM_SETTING, userId) : readJson<StoredLlm>(LLM_SETTING); const storedKey = decryptOrNull(stored.apiKey);
  const envBase = process.env.AI_BUILDER_LLM_BASE_URL || process.env.STUDIO_LLM_BASE_URL;
  const baseUrl = stored.baseUrl || envBase || 'https://api.openai.com/v1';
  const providerKey = baseUrl.includes('generativelanguage.googleapis.com') ? process.env.GEMINI_API_KEY : baseUrl.includes('api.x.ai') ? process.env.XAI_API_KEY : undefined;
  const envKey = process.env.AI_BUILDER_LLM_API_KEY || process.env.STUDIO_LLM_API_KEY || providerKey;
  const apiKey = storedKey || envKey || '';
  const model = stored.model || process.env.AI_BUILDER_LLM_MODEL || process.env.STUDIO_LLM_MODEL || (providerKey === process.env.GEMINI_API_KEY ? 'gemini-2.5-flash' : providerKey === process.env.XAI_API_KEY ? 'grok-4-1-fast-reasoning' : 'gpt-4.1-mini');
  const source: LlmSettingsView['source'] = stored.baseUrl || storedKey ? 'custom' : envBase || envKey ? 'env' : 'default'; return { baseUrl, apiKey, model, source };
}
export function getLlmSettingsView(userId?: number): LlmSettingsView {
  const config = resolveLlmConfig(userId); const stored = userId ? readUserJson<StoredLlm>(LLM_SETTING, userId) : readJson<StoredLlm>(LLM_SETTING); const key = decryptOrNull(stored.apiKey) || process.env.AI_BUILDER_LLM_API_KEY || process.env.STUDIO_LLM_API_KEY || (config.baseUrl.includes('generativelanguage.googleapis.com') ? process.env.GEMINI_API_KEY : config.baseUrl.includes('api.x.ai') ? process.env.XAI_API_KEY : '') || '';
  return { baseUrl: config.baseUrl, model: config.model, hasApiKey: Boolean(key), apiKeyPreview: key ? `${key.slice(0, 4)}…${key.slice(-4)}` : null, source: config.source };
}
export function saveLlmSettings(input: { baseUrl?: string; model?: string; apiKey?: string | null }, userId: number): LlmSettingsView {
  const stored = readUserJson<StoredLlm>(LLM_SETTING, userId); if (input.baseUrl !== undefined) stored.baseUrl = input.baseUrl.trim() || undefined; if (input.model !== undefined) stored.model = input.model.trim() || undefined; if (input.apiKey === null) stored.apiKey = undefined; else if (typeof input.apiKey === 'string' && input.apiKey.trim()) stored.apiKey = encrypt(input.apiKey.trim());
  writeJson(LLM_SETTING, stored, userId); return getLlmSettingsView(userId);
}
export interface GitHubSettingsView { connected: boolean; login: string | null; avatarUrl: string | null }
export function getGitHubToken(userId?: number): string | null { return decryptOrNull((userId ? readUserJson<StoredGitHub>(GITHUB_SETTING, userId) : readJson<StoredGitHub>(GITHUB_SETTING)).token) }
export function getGitHubSettingsView(userId?: number): GitHubSettingsView { const stored = userId ? readUserJson<StoredGitHub>(GITHUB_SETTING, userId) : readJson<StoredGitHub>(GITHUB_SETTING); const token = decryptOrNull(stored.token); return { connected: Boolean(token), login: stored.login ?? null, avatarUrl: stored.avatarUrl ?? null } }
export async function saveGitHubToken(token: string, userId: number): Promise<GitHubSettingsView> { const user = await getGitHubUser(token.trim()); writeJson(GITHUB_SETTING, { token: encrypt(token.trim()), login: user.login, avatarUrl: user.avatarUrl } satisfies StoredGitHub, userId); return { connected: true, login: user.login, avatarUrl: user.avatarUrl } }
export function clearGitHubToken(userId: number): void { writeJson(GITHUB_SETTING, {} satisfies StoredGitHub, userId) }
