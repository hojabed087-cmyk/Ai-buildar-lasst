// AI Studio: projects, generation (SSE), ZIP export, GitHub push, settings.
//
// Generation is a POST that answers with text/event-stream rather than JSON:
// a project takes tens of seconds and the point of the screen is watching the
// files arrive. The client reads the stream with fetch + ReadableStream, so the
// usual EventSource GET restriction does not apply.

import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { generateProject, newProjectId, safePath, type StudioEvent } from '../services/studio/generator.js';
import { buildZip } from '../services/studio/zip.js';
import { pushFilesToGitHub, GitHubError, repoSlug, listGitHubRepositories, listGitHubBranches, listGitHubFiles, getGitHubFile, saveGitHubFile, githubOAuthConfigured, githubOAuthAuthorizeUrl } from '../services/studio/github.js';
import {
  resolveLlmConfig,
  getLlmSettingsView,
  saveLlmSettings,
  getGitHubSettingsView,
  saveGitHubToken,
  clearGitHubToken,
  getGitHubToken,
} from '../services/studio/settings.js';

export const studioRouter = Router();

interface ProjectRow {
  id: string;
  name: string;
  prompt: string;
  stack: string | null;
  model: string | null;
  status: string;
  summary: string | null;
  install_cmd: string | null;
  dev_cmd: string | null;
  github_repo: string | null;
  github_url: string | null;
  created_at: string;
  updated_at: string;
}

interface FileRow {
  path: string;
  content: string;
  updated_at: string;
}

function now(): string {
  return new Date().toISOString();
}

type AuthenticatedRequest = Request & { user?: { userId: number; email: string } };
function userId(req: Request): number { const id = (req as AuthenticatedRequest).user?.userId; if (!id) throw new Error('Authenticated user missing'); return id; }

function projectJson(row: ProjectRow, extra: Record<string, unknown> = {}) {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    stack: row.stack,
    model: row.model,
    status: row.status,
    summary: row.summary,
    installCmd: row.install_cmd,
    devCmd: row.dev_cmd,
    githubRepo: row.github_repo,
    githubUrl: row.github_url,
    previewKey: (row as ProjectRow & { preview_key?: string }).preview_key ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...extra,
  };
}

function getProjectRow(id: string, ownerId?: number): ProjectRow | undefined {
  return (ownerId == null ? getDb().prepare('SELECT * FROM studio_projects WHERE id = ?').get(id) : getDb().prepare('SELECT * FROM studio_projects WHERE id = ? AND owner_user_id = ?').get(id, ownerId)) as ProjectRow | undefined;
}

function listFiles(id: string): FileRow[] {
  return getDb().prepare('SELECT path, content, updated_at FROM studio_files WHERE project_id = ? ORDER BY path').all(id) as FileRow[];
}

function listMessages(id: string): { id: number; role: string; content: string; plan: string | null; createdAt: string }[] {
  const rows = getDb().prepare('SELECT id, role, content, plan, created_at FROM studio_messages WHERE project_id = ? ORDER BY id').all(id) as {
    id: number; role: string; content: string; plan: string | null; created_at: string;
  }[];
  return rows.map(row => ({ id: row.id, role: row.role, content: row.content, plan: row.plan, createdAt: row.created_at }));
}

function badRequest(res: Response, message: string, type = 'invalid_request_error'): void {
  res.status(400).json({ error: { message, type } });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const llmSettingsSchema = z.object({
  baseUrl: z.string().max(500).optional(),
  model: z.string().max(160).optional(),
  apiKey: z.string().max(600).nullable().optional(),
}).strict();

studioRouter.get('/settings', (req: Request, res: Response) => {
  const owner = userId(req); res.json({ llm: getLlmSettingsView(owner), github: getGitHubSettingsView(owner) });
});

studioRouter.put('/settings', (req: Request, res: Response) => {
  const parsed = llmSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    badRequest(res, `Invalid settings: ${parsed.error.issues.map(issue => issue.message).join(', ')}`);
    return;
  }
  if (parsed.data.baseUrl) {
    try {
      const parsedUrl = new URL(parsed.data.baseUrl); if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('scheme');
    } catch {
      badRequest(res, 'Base URL must be a valid http(s) URL');
      return;
    }
  }
  const owner = userId(req); res.json({ llm: saveLlmSettings(parsed.data, owner), github: getGitHubSettingsView(owner) });
});

const githubTokenSchema = z.object({ token: z.string().min(8).max(400) }).strict();

studioRouter.post('/settings/github', async (req: Request, res: Response) => {
  const parsed = githubTokenSchema.safeParse(req.body);
  if (!parsed.success) {
    badRequest(res, 'A GitHub personal access token is required');
    return;
  }
  try {
    res.json(await saveGitHubToken(parsed.data.token, userId(req)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(400).json({ error: { message: `GitHub rejected the token: ${message}`, type: 'github_auth_error' } });
  }
});

studioRouter.delete('/settings/github', (req: Request, res: Response) => {
  clearGitHubToken(userId(req));
  res.json(getGitHubSettingsView(userId(req)));
});

// Connected GitHub workspace. Tokens remain server-side; file writes use the
// remote blob SHA as a compare-and-swap value to prevent stale overwrites.
async function githubCall<T>(req: Request, res: Response, action: (token: string) => Promise<T>): Promise<void> {
  try {
    const token = getGitHubToken(userId(req));
    if (!token) { res.status(401).json({ error: { message: 'Connect a GitHub token in Settings first.', type: 'github_not_connected' } }); return; }
    res.json(await action(token));
  } catch (error) {
    const status = error instanceof GitHubError ? (error.status === 409 ? 409 : error.status === 401 || error.status === 403 ? error.status : error.status === 404 ? 404 : 400) : 502;
    const message = error instanceof GitHubError && error.status === 409 ? 'Remote repository changed. Refresh the file and try again.' : error instanceof GitHubError ? error.message : 'GitHub is temporarily unavailable.';
    res.status(status).json({ error: { message, type: status === 409 ? 'github_conflict' : 'github_error' } });
  }
}

studioRouter.get('/github/repos', (req, res) => { void githubCall(req, res, token => listGitHubRepositories(token)); });
studioRouter.get('/github/repos/:owner/:repo/branches', (req, res) => { void githubCall(req, res, token => listGitHubBranches(token, req.params.owner, req.params.repo)); });
studioRouter.get('/github/repos/:owner/:repo/tree', (req, res) => {
  const branch = typeof req.query.branch === 'string' ? req.query.branch : '';
  if (!branch || branch.length > 250) { badRequest(res, 'A valid branch is required'); return; }
  void githubCall(req, res, token => listGitHubFiles(token, req.params.owner, req.params.repo, branch).then(files => ({ files, branch })));
});
studioRouter.get('/github/repos/:owner/:repo/file', (req, res) => {
  const path = typeof req.query.path === 'string' ? req.query.path : '';
  const branch = typeof req.query.branch === 'string' ? req.query.branch : '';
  if (!path || path.includes('..') || path.startsWith('/') || !branch) { badRequest(res, 'A safe file path and branch are required'); return; }
  void githubCall(req, res, token => getGitHubFile(token, req.params.owner, req.params.repo, path, branch));
});
const githubFileSchema = z.object({ path: z.string().min(1).max(500), branch: z.string().min(1).max(250), content: z.string().max(2_000_000), sha: z.string().min(20).max(100), message: z.string().trim().min(1).max(200) }).strict();
studioRouter.put('/github/repos/:owner/:repo/file', (req, res) => {
  const parsed = githubFileSchema.safeParse(req.body);
  if (!parsed.success || parsed.data.path.includes('..') || parsed.data.path.startsWith('/')) { badRequest(res, 'Invalid file update. Check path, content, SHA, and commit message.'); return; }
  void githubCall(req, res, token => saveGitHubFile(token, req.params.owner, req.params.repo, parsed.data.path, parsed.data.branch, parsed.data.content, parsed.data.sha, parsed.data.message));
});

studioRouter.get('/github/oauth/start', (req, res) => {
  if (!githubOAuthConfigured()) { res.status(503).json({ error: { message: 'GitHub OAuth is not configured on the server.', type: 'github_oauth_not_configured' } }); return; }
  const state = randomBytes(32).toString('hex'); const stateHash = createHash('sha256').update(state).digest('hex');
  const returnPath = typeof req.query.returnTo === 'string' && req.query.returnTo.startsWith('/') ? req.query.returnTo : '/';
  getDb().prepare('INSERT INTO github_oauth_states (state_hash, user_id, return_path, expires_at_ms) VALUES (?, ?, ?, ?)').run(stateHash, userId(req), returnPath, Date.now() + 10 * 60 * 1000);
  const origin = `${req.protocol}://${req.get('host')}`; res.json({ authorizeUrl: githubOAuthAuthorizeUrl(state, `${origin}/api/auth/github/callback`) });
});

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

studioRouter.get('/projects', (req: Request, res: Response) => {
  const rows = getDb().prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM studio_files f WHERE f.project_id = p.id) AS file_count
    FROM studio_projects p
    WHERE p.owner_user_id = ?
    ORDER BY p.updated_at DESC
  `).all(userId(req)) as (ProjectRow & { file_count: number })[];
  res.json({ projects: rows.map(row => projectJson(row, { fileCount: row.file_count })) });
});

const createProjectSchema = z.object({
  prompt: z.string().trim().min(1).max(20_000),
  name: z.string().trim().max(80).optional(),
  model: z.string().trim().max(160).optional(),
}).strict();

studioRouter.post('/projects', (req: Request, res: Response) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    badRequest(res, 'Describe what you want to build (1–20,000 characters)');
    return;
  }
  const id = newProjectId();
  const timestamp = now();
  const name = parsed.data.name || parsed.data.prompt.split(/\s+/).slice(0, 6).join(' ').slice(0, 60) || 'Untitled project';
  getDb().prepare(`
    INSERT INTO studio_projects (id, owner_user_id, name, prompt, model, status, created_at, updated_at, preview_key)
    VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)
  `).run(id, userId(req), name, parsed.data.prompt, parsed.data.model ?? null, timestamp, timestamp, randomBytes(16).toString('hex'));
  const row = getProjectRow(id, userId(req))!;
  res.status(201).json({ project: projectJson(row, { files: [], messages: [] }) });
});

studioRouter.get('/projects/:id', (req: Request, res: Response) => {
  const row = getProjectRow(req.params.id as string, userId(req));
  if (!row) {
    res.status(404).json({ error: { message: 'Project not found', type: 'not_found' } });
    return;
  }
  res.json({
    project: projectJson(row, {
      files: listFiles(row.id).map(file => ({ path: file.path, content: file.content, updatedAt: file.updated_at })),
      messages: listMessages(row.id),
    }),
  });
});

studioRouter.delete('/projects/:id', (req: Request, res: Response) => {
  const id = req.params.id as string;
  const owned = getProjectRow(id, userId(req));
  if (!owned) { res.status(404).json({ error: { message: 'Project not found', type: 'not_found' } }); return; }
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM studio_files WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM studio_messages WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM studio_projects WHERE id = ?').run(id);
  })();
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// Generation (SSE)
// ---------------------------------------------------------------------------

const generateSchema = z.object({
  prompt: z.string().trim().max(20_000).optional(),
  model: z.string().trim().max(160).optional(),
  mode: z.enum(['create', 'refine']).optional(),
}).strict();

studioRouter.post('/projects/:id/generate', async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const project = getProjectRow(id, userId(req));
  if (!project) {
    res.status(404).json({ error: { message: 'Project not found', type: 'not_found' } });
    return;
  }
  const parsed = generateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    badRequest(res, 'Invalid generation request');
    return;
  }

  const mode = parsed.data.mode ?? 'create';
  const prompt = parsed.data.prompt?.trim() || project.prompt;
  const config = resolveLlmConfig(userId(req));
  if (parsed.data.model) config.model = parsed.data.model;
  const existingFiles = mode === 'refine'
    ? listFiles(id).map(file => ({ path: file.path, content: file.content }))
    : [];

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.socket?.setNoDelay(true);

  const db = getDb();
  const controller = new AbortController();
  let closed = false;
  // Listen on the RESPONSE, not the request: with express.json a POST's
  // IncomingMessage emits 'close' as soon as the body has been consumed, which
  // would abort every generation a millisecond after it starts.
  res.on('close', () => {
    if (res.writableEnded) return;
    closed = true;
    controller.abort();
  });

  const emit = (event: StudioEvent) => {
    // Save each file the moment it is finished, so a stopped or failed run
    // still leaves the user with everything generated up to that point.
    if (event.type === 'file_done') {
      try {
        db.prepare(`
          INSERT INTO studio_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at
        `).run(id, event.path, event.content, now());
        db.prepare("UPDATE studio_projects SET status = 'generating', updated_at = ? WHERE id = ?").run(now(), id);
      } catch {
        // A failed incremental save must not kill the stream; the final
        // transaction below writes every file again.
      }
    }
    if (closed) return;
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      closed = true;
    }
  };

  const startedAt = now();
  db.prepare("UPDATE studio_projects SET status = 'generating', model = ?, updated_at = ? WHERE id = ?").run(config.model, startedAt, id);
  db.prepare('INSERT INTO studio_messages (project_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(id, 'user', prompt, startedAt);

  emit({ type: 'status', message: mode === 'refine' ? 'Starting the update…' : 'Starting the build…' });

  try {
    const { plan, files } = await generateProject({
      prompt,
      mode,
      existingFiles,
      config,
      emit,
      signal: controller.signal,
    });

    const finishedAt = now();
    db.transaction(() => {
      for (const path of plan.deletes) {
        db.prepare('DELETE FROM studio_files WHERE project_id = ? AND path = ?').run(id, path);
      }
      for (const file of files) {
        db.prepare(`
          INSERT INTO studio_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at
        `).run(id, file.path, file.content, finishedAt);
      }
      // A refinement plans a change, not a new project: its "summary" describes
      // the edit, so the project keeps the name and pitch it was created with.
      const name = mode === 'create' ? plan.name : project.name;
      const summary = mode === 'create' ? plan.summary : project.summary;
      db.prepare(`
        UPDATE studio_projects
        SET name = ?, summary = ?, stack = ?, install_cmd = ?, dev_cmd = ?, status = 'ready', model = ?, updated_at = ?
        WHERE id = ?
      `).run(name, summary, plan.stack, plan.installCmd, plan.devCmd, config.model, finishedAt, id);
      db.prepare('INSERT INTO studio_messages (project_id, role, content, plan, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, 'assistant', `${plan.summary}\n\nFiles: ${files.map(file => file.path).join(', ')}`, JSON.stringify(plan), finishedAt);
    })();

    emit({ type: 'status', message: 'Saved to the project.' });
    const updated = getProjectRow(id, userId(req));
    if (updated) {
      emit({ type: 'project', project: projectJson(updated, { files: listFiles(id), messages: listMessages(id) }) });
    }
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = aborted
      ? 'Generation stopped.'
      : error instanceof Error ? error.message : String(error);
    db.prepare('UPDATE studio_projects SET status = ?, updated_at = ? WHERE id = ?')
      .run(listFiles(id).length ? 'ready' : 'error', now(), id);
    if (!aborted) emit({ type: 'error', message });
    else emit({ type: 'status', message });
  } finally {
    if (!closed) res.end();
  }
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

studioRouter.get('/projects/:id/zip', (req: Request, res: Response) => {
  const project = getProjectRow(req.params.id as string, userId(req));
  if (!project) {
    res.status(404).json({ error: { message: 'Project not found', type: 'not_found' } });
    return;
  }
  const files = listFiles(project.id);
  if (!files.length) {
    badRequest(res, 'This project has no files yet. Generate it first.');
    return;
  }
  const zip = buildZip(files.map(file => ({ path: file.path, content: file.content })));
  const filename = `${repoSlug(project.name)}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(zip.length));
  res.end(zip);
});

const pushSchema = z.object({
  repoName: z.string().trim().max(100).optional(),
  isPrivate: z.boolean().optional(),
  message: z.string().trim().max(200).optional(),
}).strict();

studioRouter.post('/projects/:id/push', async (req: Request, res: Response) => {
  const project = getProjectRow(req.params.id as string, userId(req));
  if (!project) {
    res.status(404).json({ error: { message: 'Project not found', type: 'not_found' } });
    return;
  }
  const parsed = pushSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    badRequest(res, 'Invalid push request');
    return;
  }
  const token = getGitHubToken(userId(req));
  if (!token) {
    res.status(400).json({ error: { message: 'Connect a GitHub token first', type: 'github_not_connected' } });
    return;
  }
  const files = listFiles(project.id);
  if (!files.length) {
    badRequest(res, 'This project has no files yet. Generate it first.');
    return;
  }

  try {
    const result = await pushFilesToGitHub({
      token,
      repoName: parsed.data.repoName || project.name,
      isPrivate: parsed.data.isPrivate ?? false,
      files: files.map(file => ({ path: file.path, content: file.content })),
      message: parsed.data.message || `Update from AI Builder (${new Date().toISOString().slice(0, 10)})`,
      description: project.summary ?? undefined,
    });
    getDb().prepare('UPDATE studio_projects SET github_repo = ?, github_url = ?, updated_at = ? WHERE id = ?')
      .run(`${result.owner}/${result.repo}`, result.repoUrl, now(), project.id);
    res.json(result);
  } catch (error) {
    const status = error instanceof GitHubError && error.status >= 400 && error.status < 500 ? 400 : 502;
    const message = error instanceof Error ? error.message : String(error);
    res.status(status).json({ error: { message: `GitHub push failed: ${message}`, type: 'github_error' } });
  }
});

// ---------------------------------------------------------------------------
// Preview (static files, token in the query string)
// ---------------------------------------------------------------------------

const MIME_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  map: 'application/json; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
};

const PREVIEW_SHIM = `<script>(function(){try{window.localStorage}catch(e){var make=function(){var s={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null},setItem:function(k,v){s[k]=String(v)},removeItem:function(k){delete s[k]},clear:function(){s={}},key:function(i){return Object.keys(s)[i]||null},get length(){return Object.keys(s).length}}};try{Object.defineProperty(window,'localStorage',{value:make(),configurable:true})}catch(_){}try{Object.defineProperty(window,'sessionStorage',{value:make(),configurable:true})}catch(_){}}})();</script>`;

function injectPreviewShim(html: string): string {
  const head = html.search(/<head[^>]*>/i);
  if (head !== -1) {
    const insertAt = head + html.slice(head).indexOf('>') + 1;
    return html.slice(0, insertAt) + PREVIEW_SHIM + html.slice(insertAt);
  }
  return PREVIEW_SHIM + html;
}

/** Serve a generated page behind its unguessable per-project preview key.
 *  Relative CSS/JS requests resolve under the same keyed path, so no header or
 *  cookie is needed and the dashboard session never leaves the dashboard. */
export function studioPreviewHandler(req: Request, res: Response): void {
  const url = new URL(req.originalUrl, 'http://localhost');
  const match = url.pathname.match(/^\/api\/studio\/preview\/([^/]+)\/([^/]+)\/?(.*)$/);
  if (!match) {
    res.status(404).type('text/plain').send('Not found');
    return;
  }
  const projectId = decodeURIComponent(match[1]!);
  const previewKey = decodeURIComponent(match[2]!);
  let relative = decodeURIComponent(match[3] || '');
  if (!relative) relative = 'index.html';

  const project = getDb().prepare('SELECT id, stack, preview_key FROM studio_projects WHERE id = ?').get(projectId) as { id: string; stack: string | null; preview_key: string | null } | undefined;
  if (!project || !project.preview_key || project.preview_key !== previewKey) {
    res.status(404).type('text/plain').send('Project not found');
    return;
  }

  const path = safePath(relative);
  if (!path) {
    res.status(400).type('text/plain').send('Invalid path');
    return;
  }

  let row = getDb().prepare('SELECT content FROM studio_files WHERE project_id = ? AND path = ?').get(projectId, path) as { content: string } | undefined;
  // "/" and any unknown route fall back to the entry page so client-side links
  // inside a generated app keep working in the preview.
  if (!row && !path.includes('.')) {
    row = getDb().prepare('SELECT content FROM studio_files WHERE project_id = ? AND path = ?').get(projectId, 'index.html') as { content: string } | undefined;
    relative = 'index.html';
  }
  if (!row) {
    res.status(404).type('text/plain').send(`File not found: ${relative}`);
    return;
  }

  const extension = relative.split('.').pop()?.toLowerCase() ?? '';
  // Generated apps expect localStorage; a sandboxed iframe without
  // allow-same-origin has an opaque origin where even reading the property
  // throws. Install an in-memory fallback before the app's own scripts run, so
  // previews work without granting the frame access to the dashboard's storage.
  const body = extension === 'html' || extension === 'htm'
    ? injectPreviewShim(row.content)
    : row.content;
  res.setHeader('Content-Type', MIME_TYPES[extension] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  // Generated apps routinely use inline scripts, CDN libraries and eval-based
  // playgrounds; the dashboard's strict CSP would blank them out. This header
  // applies only to preview documents, which run in a sandboxed iframe.
  res.setHeader('Content-Security-Policy', "default-src * data: blob: 'unsafe-inline' 'unsafe-eval';");
  // Helmet's same-origin CORP header would block every relative CSS/JS request
  // from the sandboxed iframe (opaque origin): ERR_BLOCKED_BY_RESPONSE.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(body);
}
