// Two-stage code generator for the AI Studio.
//
// Stage 1 (plan): one short call asks the model for a JSON manifest — project
// name, stack, and the list of files with a purpose each. Stage 2 (build): one
// call per file, streamed, so the UI can show code as it arrives and a single
// bad file never costs the whole project.
//
// Per-file calls exist for a practical reason: free and self-hosted endpoints
// cap output tokens per request (often around 4k), so asking for a whole app in
// one answer truncates halfway through the third file. Splitting also lets a
// refinement regenerate only the files it touches.

import { randomBytes } from 'node:crypto';
import { createAiBuilderProvider, type AiBuilderProviderConfig } from '../ai-builder/provider.js';

export type StudioLlmConfig = AiBuilderProviderConfig;

export type StudioStack = 'static' | 'react-vite';

export interface PlannedFile {
  path: string;
  purpose: string;
}

export interface StudioPlan {
  name: string;
  summary: string;
  stack: StudioStack;
  installCmd: string | null;
  devCmd: string | null;
  files: PlannedFile[];
  deletes: string[];
}

export interface ExistingFile {
  path: string;
  content: string;
}

export type StudioEvent =
  | { type: 'status'; message: string }
  | { type: 'plan'; plan: StudioPlan }
  | { type: 'file_start'; path: string; purpose: string; index: number; total: number }
  | { type: 'file_delta'; path: string; delta: string }
  | { type: 'file_done'; path: string; bytes: number; content: string }
  | { type: 'file_error'; path: string; message: string }
  | { type: 'done'; plan: StudioPlan; files: { path: string; content: string }[] }
  | { type: 'project'; project: Record<string, unknown> }
  | { type: 'error'; message: string };

export interface GenerateOptions {
  prompt: string;
  mode: 'create' | 'refine';
  existingFiles: ExistingFile[];
  config: StudioLlmConfig;
  emit: (event: StudioEvent) => void;
  signal: AbortSignal;
}

const MAX_FILES = 24;
const MAX_FILE_CHARS = 240_000;
const PLAN_MAX_TOKENS = 4096;
const FILE_MAX_TOKENS = 4096;

// ---------------------------------------------------------------------------
// AI Builder provider boundary
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Parsing and validation
// ---------------------------------------------------------------------------

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/^```[a-zA-Z0-9_+-]*\s*\n([\s\S]*?)\n?```$/);
  if (fence) return fence[1] ?? '';
  return trimmed;
}

function extractJson(text: string): unknown {
  const cleaned = stripFences(text);
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('Model did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** Reject anything that could escape the project directory when exported. */
export function safePath(path: string): string | null {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized || normalized.length > 160) return null;
  if (normalized.startsWith('/') || normalized.includes('..')) return null;
  if (!/^[A-Za-z0-9._\-/]+$/.test(normalized)) return null;
  if (normalized.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) return null;
  return normalized;
}

function normalizePlan(raw: unknown, prompt: string, existing: ExistingFile[]): StudioPlan {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const stack: StudioStack = obj.stack === 'react-vite' ? 'react-vite' : 'static';

  const seen = new Set<string>();
  const files: PlannedFile[] = [];
  for (const item of Array.isArray(obj.files) ? obj.files : []) {
    const record = item as Record<string, unknown>;
    const path = safePath(String(record.path ?? ''));
    if (!path || seen.has(path)) continue;
    seen.add(path);
    files.push({ path, purpose: String(record.purpose ?? '').slice(0, 240) });
    if (files.length >= MAX_FILES) break;
  }

  const deletes = (Array.isArray(obj.deletes) ? obj.deletes : [])
    .map(value => safePath(String(value)))
    .filter((value): value is string => Boolean(value) && existing.some(file => file.path === value));

  // A static project without an entry page has nothing to preview, so add it
  // rather than fail the whole run on a planner omission.
  if (stack === 'static' && !files.some(file => file.path === 'index.html')) {
    files.unshift({ path: 'index.html', purpose: 'Main page and application shell' });
  }
  if (!files.length) throw new Error('The model planned no files. Try a more specific prompt.');

  const name = String(obj.name ?? '').trim().slice(0, 60) || prompt.split(/\s+/).slice(0, 5).join(' ');
  return {
    name: name || 'Untitled project',
    summary: String(obj.summary ?? '').slice(0, 800),
    stack,
    installCmd: typeof obj.install === 'string' && obj.install.trim() ? obj.install.trim().slice(0, 120) : (stack === 'react-vite' ? 'npm install' : null),
    devCmd: typeof obj.dev === 'string' && obj.dev.trim() ? obj.dev.trim().slice(0, 120) : (stack === 'react-vite' ? 'npm run dev' : null),
    files,
    deletes,
  };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

function planSystemPrompt(): string {
  return [
    'You are the architect of a code-generation studio. Given a product brief, design the smallest complete file set that delivers it.',
    '',
    'Rules:',
    '- Return ONE JSON object and nothing else. No markdown fences, no commentary.',
    '- Schema: {"name": string, "summary": string, "stack": "static" | "react-vite", "install": string | null, "dev": string | null, "files": [{"path": string, "purpose": string}], "deletes": string[]}',
    '- "static" means plain HTML/CSS/JS that runs by opening index.html with no build step and no npm. Prefer it for landing pages, dashboards, tools and small apps.',
    '- Choose "react-vite" only when the brief explicitly needs React, TypeScript, or multiple components with shared state.',
    '- For static projects use relative paths (index.html, styles.css, app.js). CDN <script> tags are allowed when a library is genuinely needed.',
    '- For react-vite include package.json, vite.config.js, index.html, src/main.jsx, src/App.jsx and the CSS it imports.',
    '- Plan at most 12 files. Every file must have a clear purpose. No lockfiles, no binaries, no images (use CSS gradients, inline SVG or remote URLs instead).',
    '- Always include a README.md that explains how to run the project.',
  ].join('\n');
}

function fileSystemPrompt(): string {
  return [
    'You are a senior full-stack engineer. Write the complete content of exactly one file.',
    '',
    'Rules:',
    '- Output ONLY the raw file content. No markdown fences, no explanations, no "Here is the file".',
    '- The code must be complete and runnable as written — no placeholders, TODOs or truncated sections.',
    '- Keep it focused: this is one file of a small project, not a framework.',
    '- Use modern, accessible, responsive markup. Prefer clean CSS over utility classes unless the plan says otherwise.',
    '- Never invent imports that do not exist in the planned file list.',
  ].join('\n');
}

function existingContext(files: ExistingFile[], maxChars = 6000): string {
  if (!files.length) return 'No files exist yet.';
  let used = 0;
  const parts: string[] = [];
  for (const file of files) {
    if (used >= maxChars) break;
    const budget = Math.min(3000, maxChars - used);
    const content = file.content.length > budget ? `${file.content.slice(0, budget)}\n/* …truncated… */` : file.content;
    used += content.length;
    parts.push(`--- ${file.path} ---\n${content}`);
  }
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

async function planProject(options: GenerateOptions): Promise<StudioPlan> {
  const provider = createAiBuilderProvider(options.config);
  const { prompt, mode, existingFiles, emit, signal } = options;
  const refineContext = mode === 'refine' && existingFiles.length
    ? `\n\nCurrent project files (paths and current content):\n${existingContext(existingFiles)}\n\nOnly include files that must be created, rewritten or deleted to satisfy the new instruction. Leave untouched files out of "files".`
    : '';

  emit({ type: 'status', message: mode === 'refine' ? 'Reading the current project…' : 'Planning the project…' });

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reminder = attempt === 0 ? '' : '\n\nYour previous answer was not valid JSON. Return only the JSON object described above.';
    const result = await provider.chat([
      { role: 'system', content: planSystemPrompt() + reminder },
      { role: 'user', content: `Brief:\n${prompt}${refineContext}` },
    ], { maxTokens: PLAN_MAX_TOKENS, stream: false, signal });

    try {
      return normalizePlan(extractJson(result.content), prompt, existingFiles);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error('Could not plan the project');
}

/** A static site's script runs the moment index.html opens; a parse error
 * leaves it dead. `new Function` parses without executing, which is exactly the
 * check a browser would do. Modules (import/export) cannot be parsed this way. */
function scriptSyntaxError(path: string, content: string): string | null {
  if (!/\.(js|mjs)$/i.test(path)) return null;
  if (/^\s*(import|export)\s/m.test(content)) return null;
  try {
    new Function(content);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function writeFile(options: GenerateOptions, plan: StudioPlan, file: PlannedFile, index: number): Promise<{ path: string; content: string }> {
  const { emit, signal, existingFiles } = options;
  const provider = createAiBuilderProvider(options.config);
  const current = existingFiles.find(existing => existing.path === file.path);

  // For a refinement, the file being rewritten plus the entry page are the
  // context that keeps the change consistent with the rest of the app.
  const contextFiles = options.mode === 'refine'
    ? [current, existingFiles.find(existing => existing.path === 'index.html')]
      .filter((value): value is ExistingFile => Boolean(value))
    : [];

  const userPrompt = [
    `Project: ${plan.name}`,
    `Summary: ${plan.summary}`,
    `Stack: ${plan.stack}`,
    '',
    'Planned files:',
    ...plan.files.map(item => `- ${item.path}: ${item.purpose}`),
    '',
    `Write the file: ${file.path}`,
    `Its purpose: ${file.purpose}`,
    contextFiles.length ? `\nCurrent content to build on:\n${existingContext(contextFiles, 5000)}` : '',
  ].join('\n');

  let streamed = '';
  const result = await provider.chat([
    { role: 'system', content: fileSystemPrompt() },
    { role: 'user', content: userPrompt },
  ], {
    maxTokens: FILE_MAX_TOKENS,
    stream: true,
    signal,
    onDelta: delta => {
      streamed += delta;
      emit({ type: 'file_delta', path: file.path, delta });
    },
  });

  let content = stripFences(result.content || streamed);

  // A JSON file that does not parse breaks a Vite project on the first run;
  // one corrective retry is cheaper than debugging it later.
  if (file.path.endsWith('.json')) {
    try {
      JSON.parse(content);
    } catch {
      emit({ type: 'status', message: `Fixing invalid JSON in ${file.path}…` });
      const retry = await provider.chat([
        { role: 'system', content: fileSystemPrompt() },
        { role: 'user', content: `${userPrompt}\n\nThe previous attempt produced invalid JSON:\n${content.slice(0, 4000)}\n\nReturn corrected, valid JSON only.` },
      ], { maxTokens: FILE_MAX_TOKENS, stream: false, signal });
      content = stripFences(retry.content);
    }
  }

  // Same idea for scripts: a syntax error breaks the preview silently, so ask
  // for one corrected version before saving it.
  const syntax = scriptSyntaxError(file.path, content);
  if (syntax) {
    emit({ type: 'status', message: `Fixing a script error in ${file.path}…` });
    const retry = await provider.chat([
      { role: 'system', content: fileSystemPrompt() },
      { role: 'user', content: `${userPrompt}\n\nThe previous attempt did not parse (${syntax}).\n\nReturn the complete corrected file only.` },
    ], { maxTokens: FILE_MAX_TOKENS, stream: false, signal });
    const retried = stripFences(retry.content);
    if (retried.trim() && !scriptSyntaxError(file.path, retried)) content = retried;
  }

  if (!content.trim()) throw new Error('The model returned an empty file');
  if (content.length > MAX_FILE_CHARS) content = content.slice(0, MAX_FILE_CHARS);
  if (!content.endsWith('\n')) content += '\n';

  void index;
  return { path: file.path, content };
}

export async function generateProject(options: GenerateOptions): Promise<{ plan: StudioPlan; files: { path: string; content: string }[] }> {
  const plan = await planProject(options);
  options.emit({ type: 'plan', plan });

  const written: { path: string; content: string }[] = [];
  for (let index = 0; index < plan.files.length; index += 1) {
    const file = plan.files[index]!;
    options.emit({ type: 'file_start', path: file.path, purpose: file.purpose, index, total: plan.files.length });
    try {
      const result = await writeFile(options, plan, file, index);
      written.push(result);
      options.emit({ type: 'file_done', path: file.path, bytes: Buffer.byteLength(result.content, 'utf8'), content: result.content });
    } catch (error) {
      if (options.signal.aborted) throw error;
      options.emit({ type: 'file_error', path: file.path, message: error instanceof Error ? error.message : String(error) });
    }
  }

  if (!written.length) throw new Error('No files could be generated. Check the model and try again.');
  options.emit({ type: 'done', plan, files: written });
  return { plan, files: written };
}

export function newProjectId(): string {
  return `prj_${randomBytes(8).toString('hex')}`;
}
