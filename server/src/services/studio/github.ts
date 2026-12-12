// GitHub export and repository editing for Studio projects.

const GITHUB_API = 'https://api.github.com';

export interface GitHubUser { login: string; avatarUrl: string }
export interface GitHubRepository { name: string; fullName: string; private: boolean; defaultBranch: string; htmlUrl: string }
export interface GitHubBranch { name: string; sha: string }
export interface GitHubRemoteFile { path: string; content: string; sha: string; branch: string }
export interface PushResult { owner: string; repo: string; branch: string; repoUrl: string; commitUrl: string; commitSha: string; fileCount: number; created: boolean }
export interface PushOptions { token: string; repoName: string; isPrivate: boolean; files: { path: string; content: string }[]; message?: string; description?: string }

export class GitHubError extends Error {
  status: number;
  details?: string;
  constructor(message: string, status: number, details?: string) { super(message); this.name = 'GitHubError'; this.status = status; this.details = details }
}
function hasStatus(error: unknown, ...codes: number[]): boolean { const status = (error as { status?: unknown } | null)?.status; return typeof status === 'number' && codes.includes(status) }
function encodePath(path: string): string { return path.split('/').map(segment => encodeURIComponent(segment)).join('/') }

async function gh<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${GITHUB_API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'AI-Builder-Studio', 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  const text = await res.text(); let body: any = null; try { body = text ? JSON.parse(text) : null } catch { /* non-json error */ }
  if (!res.ok) throw new GitHubError(body?.message || `GitHub API returned HTTP ${res.status}`, res.status, body?.documentation_url);
  return body as T;
}

export function repoSlug(name: string): string {
  const slug = name.toLowerCase().trim().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90);
  return slug || 'studio-project';
}
export function parseRepo(value: string): { owner: string; repo: string } {
  const match = value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) throw new GitHubError('Repository must be in owner/name format.', 400);
  return { owner: match[1]!, repo: match[2]! };
}
export async function getGitHubUser(token: string): Promise<GitHubUser> { const user = await gh<{ login: string; avatar_url: string }>(token, '/user'); return { login: user.login, avatarUrl: user.avatar_url } }

export function githubOAuthConfigured(): boolean {
  return Boolean(process.env.GITHUB_OAUTH_CLIENT_ID && process.env.GITHUB_OAUTH_CLIENT_SECRET);
}
export function githubOAuthAuthorizeUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({ client_id: process.env.GITHUB_OAUTH_CLIENT_ID || '', redirect_uri: redirectUri, scope: 'repo read:user user:email', state });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}
export async function exchangeGitHubOAuthCode(code: string, redirectUri: string): Promise<GitHubUser & { token: string }> {
  const response = await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'AI-Builder-Studio' }, body: JSON.stringify({ client_id: process.env.GITHUB_OAUTH_CLIENT_ID, client_secret: process.env.GITHUB_OAUTH_CLIENT_SECRET, code, redirect_uri: redirectUri }) });
  const body = await response.json() as { access_token?: string; error?: string; error_description?: string };
  if (!response.ok || !body.access_token) throw new GitHubError(body.error_description || body.error || 'GitHub OAuth exchange failed', response.status || 502);
  const user = await getGitHubUser(body.access_token); return { ...user, token: body.access_token };
}

export async function listGitHubRepositories(token: string): Promise<GitHubRepository[]> {
  const repos = await gh<Array<{ name: string; full_name: string; private: boolean; default_branch: string; html_url: string }>>(token, '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
  return repos.map(repo => ({ name: repo.name, fullName: repo.full_name, private: repo.private, defaultBranch: repo.default_branch, htmlUrl: repo.html_url }));
}
export async function listGitHubBranches(token: string, owner: string, repo: string): Promise<GitHubBranch[]> {
  const branches = await gh<Array<{ name: string; commit: { sha: string } }>>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`);
  return branches.map(branch => ({ name: branch.name, sha: branch.commit.sha }));
}
export async function listGitHubFiles(token: string, owner: string, repo: string, branch: string): Promise<string[]> {
  const result = await gh<{ tree: Array<{ path?: string; type?: string }> }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  return result.tree.filter(item => item.type === 'blob' && item.path).map(item => item.path!).sort();
}
export async function getGitHubFile(token: string, owner: string, repo: string, path: string, branch: string): Promise<GitHubRemoteFile> {
  const file = await gh<{ path: string; content?: string; sha: string; encoding?: string }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`);
  if (!file.content || file.encoding !== 'base64') throw new GitHubError('This repository item is not a text file.', 400);
  return { path: file.path, content: Buffer.from(file.content.replace(/\n/g, ''), 'base64').toString('utf8'), sha: file.sha, branch };
}
export async function saveGitHubFile(token: string, owner: string, repo: string, path: string, branch: string, content: string, sha: string, message: string): Promise<{ commitSha: string; commitUrl: string }> {
  const result = await gh<{ commit: { sha: string; html_url: string } }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`, { method: 'PUT', body: JSON.stringify({ message: message.slice(0, 200) || `Update ${path} from AI Builder`, content: Buffer.from(content, 'utf8').toString('base64'), sha, branch }) });
  return { commitSha: result.commit.sha, commitUrl: result.commit.html_url };
}

export async function pushFilesToGitHub(options: PushOptions): Promise<PushResult> {
  const { token, isPrivate, files } = options; if (!files.length) throw new GitHubError('Project has no files to push', 400);
  const user = await getGitHubUser(token); const owner = user.login; const repo = repoSlug(options.repoName); let created = false; let defaultBranch = 'main';
  try { const createdRepo = await gh<{ default_branch: string }>(token, '/user/repos', { method: 'POST', body: JSON.stringify({ name: repo, private: isPrivate, description: options.description?.slice(0, 350) || 'Built with AI Builder', auto_init: false }) }); created = true; defaultBranch = createdRepo.default_branch || 'main' }
  catch (error) { if (!hasStatus(error, 422)) throw error; const existing = await gh<{ default_branch: string }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`); defaultBranch = existing.default_branch || 'main' }
  let parentSha: string | null = null; let baseTree: string | null = null;
  try { const ref = await gh<{ object: { sha: string } }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`); parentSha = ref.object.sha; const parent = await gh<{ tree: { sha: string } }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${parentSha}`); baseTree = parent.tree.sha }
  catch (error) { if (!hasStatus(error, 409, 404)) throw error }
  let placeholder: string | null = null;
  if (!parentSha) { const readme = files.find(file => file.path === 'README.md'); placeholder = readme ? 'README.md' : '.gitkeep'; await gh(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${placeholder}`, { method: 'PUT', body: JSON.stringify({ message: 'Initialize repository', content: Buffer.from(readme?.content ?? '', 'utf8').toString('base64'), branch: defaultBranch }) }); const ref = await gh<{ object: { sha: string } }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`); parentSha = ref.object.sha; const parent = await gh<{ tree: { sha: string } }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${parentSha}`); baseTree = parent.tree.sha }
  const tree: { path: string; mode: '100644'; type: 'blob'; sha: string | null }[] = []; const concurrency = 5;
  for (let i = 0; i < files.length; i += concurrency) { const batch = files.slice(i, i + concurrency); const blobs = await Promise.all(batch.map(file => gh<{ sha: string }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: file.content, encoding: 'utf-8' }) }))); batch.forEach((file, index) => tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blobs[index]!.sha })) }
  if (placeholder === '.gitkeep') tree.push({ path: '.gitkeep', mode: '100644', type: 'blob', sha: null });
  const newTree = await gh<{ sha: string }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, { method: 'POST', body: JSON.stringify(baseTree ? { base_tree: baseTree, tree } : { tree }) });
  const commit = await gh<{ sha: string; html_url: string }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`, { method: 'POST', body: JSON.stringify({ message: options.message || 'Initial commit from AI Builder', tree: newTree.sha, ...(parentSha ? { parents: [parentSha] } : {}) }) });
  if (parentSha) await gh(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(defaultBranch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
  else await gh(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${defaultBranch}`, sha: commit.sha }) });
  return { owner, repo, branch: defaultBranch, repoUrl: `https://github.com/${owner}/${repo}`, commitUrl: `https://github.com/${owner}/${repo}/commit/${commit.sha}`, commitSha: commit.sha, fileCount: files.length, created };
}
