// GitHub export for Studio projects. Uses the REST API's Git Data endpoints
// (blobs → tree → commit → ref) instead of shelling out to git: the server may
// run in a container without a git binary or a writable checkout, and the API
// path needs nothing but the user's token.

const GITHUB_API = 'https://api.github.com';

export interface GitHubUser {
  login: string;
  avatarUrl: string;
}

export interface PushResult {
  owner: string;
  repo: string;
  branch: string;
  repoUrl: string;
  commitUrl: string;
  commitSha: string;
  fileCount: number;
  created: boolean;
}

export interface PushOptions {
  token: string;
  repoName: string;
  isPrivate: boolean;
  files: { path: string; content: string }[];
  message?: string;
  description?: string;
}

export class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

/** Status check that survives a second copy of this module (bundled vs tsx):
 *  `instanceof` is not reliable across module instances, the numeric status is. */
function hasStatus(error: unknown, ...codes: number[]): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && codes.includes(status);
}

async function gh<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'FreeLLMAPI-Studio',
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const message = (body as { message?: string } | null)?.message;
    throw new GitHubError(message || `GitHub API returned HTTP ${res.status}`, res.status);
  }
  return body as T;
}

/** Sanitize a project name into a valid repository slug. */
export function repoSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);
  return slug || 'studio-project';
}

export async function getGitHubUser(token: string): Promise<GitHubUser> {
  const user = await gh<{ login: string; avatar_url: string }>(token, '/user');
  return { login: user.login, avatarUrl: user.avatar_url };
}

export async function pushFilesToGitHub(options: PushOptions): Promise<PushResult> {
  const { token, isPrivate, files } = options;
  if (!files.length) throw new GitHubError('Project has no files to push', 400);

  const user = await getGitHubUser(token);
  const owner = user.login;
  const repo = repoSlug(options.repoName);

  let created = false;
  let defaultBranch = 'main';
  try {
    const createdRepo = await gh<{ default_branch: string }>(token, '/user/repos', {
      method: 'POST',
      body: JSON.stringify({
        name: repo,
        private: isPrivate,
        description: options.description?.slice(0, 350) || 'Built with FreeLLMAPI Studio',
        auto_init: false,
      }),
    });
    created = true;
    defaultBranch = createdRepo.default_branch || 'main';
  } catch (error) {
    if (!hasStatus(error, 422)) throw error;
    // 422 = the repo already exists (or the name is invalid). Treat an existing
    // repo as "add a commit on top", which is what a user pressing Push twice
    // expects; a genuinely invalid name fails again on the next call.
    const existing = await gh<{ default_branch: string }>(token, `/repos/${owner}/${repo}`);
    defaultBranch = existing.default_branch || 'main';
  }

  // Parent commit, if the repository already has one. An empty repo answers
  // 409 ("Git Repository is empty"), which is the normal first-push case.
  let parentSha: string | null = null;
  let baseTree: string | null = null;
  try {
    const ref = await gh<{ object: { sha: string } }>(
      token,
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
    );
    parentSha = ref.object.sha;
    const parent = await gh<{ tree: { sha: string } }>(token, `/repos/${owner}/${repo}/git/commits/${parentSha}`);
    baseTree = parent.tree.sha;
  } catch (error) {
    if (!hasStatus(error, 409, 404)) throw error;
  }

  // A repository with no commits answers 409 to every Git Data call, blobs
  // included, so it needs one initial commit before the tree can be built.
  // The Contents API is the only endpoint that works on an empty repo; it
  // writes the project's README when there is one, otherwise an empty
  // .gitkeep that the tree below deletes again.
  let placeholder: string | null = null;
  if (!parentSha) {
    const readme = files.find(file => file.path === 'README.md');
    placeholder = readme ? 'README.md' : '.gitkeep';
    await gh(token, `/repos/${owner}/${repo}/contents/${placeholder}`, {
      method: 'PUT',
      body: JSON.stringify({
        message: 'Initialize repository',
        content: Buffer.from(readme?.content ?? '', 'utf8').toString('base64'),
        branch: defaultBranch,
      }),
    });
    const ref = await gh<{ object: { sha: string } }>(
      token,
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
    );
    parentSha = ref.object.sha;
    const parent = await gh<{ tree: { sha: string } }>(token, `/repos/${owner}/${repo}/git/commits/${parentSha}`);
    baseTree = parent.tree.sha;
  }

  // Blobs first: one request per file, run a few at a time so a 20-file
  // project does not trip GitHub's secondary rate limits.
  const tree: { path: string; mode: '100644'; type: 'blob'; sha: string | null }[] = [];
  const concurrency = 5;
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    const blobs = await Promise.all(batch.map(file => gh<{ sha: string }>(token, `/repos/${owner}/${repo}/git/blobs`, {
      method: 'POST',
      body: JSON.stringify({ content: file.content, encoding: 'utf-8' }),
    })));
    batch.forEach((file, index) => {
      tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blobs[index]!.sha });
    });
  }

  if (placeholder === '.gitkeep') {
    // null sha = delete this path from the base tree.
    tree.push({ path: '.gitkeep', mode: '100644', type: 'blob', sha: null });
  }

  const newTree = await gh<{ sha: string }>(token, `/repos/${owner}/${repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify(baseTree ? { base_tree: baseTree, tree } : { tree }),
  });

  const commit = await gh<{ sha: string; html_url: string }>(token, `/repos/${owner}/${repo}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({
      message: options.message || 'Initial commit from FreeLLMAPI Studio',
      tree: newTree.sha,
      ...(parentSha ? { parents: [parentSha] } : {}),
    }),
  });

  if (parentSha) {
    await gh(token, `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(defaultBranch)}`, {
      method: 'PATCH',
      body: JSON.stringify({ sha: commit.sha, force: false }),
    });
  } else {
    await gh(token, `/repos/${owner}/${repo}/git/refs`, {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${defaultBranch}`, sha: commit.sha }),
    });
  }

  return {
    owner,
    repo,
    branch: defaultBranch,
    repoUrl: `https://github.com/${owner}/${repo}`,
    commitUrl: `https://github.com/${owner}/${repo}/commit/${commit.sha}`,
    commitSha: commit.sha,
    fileCount: files.length,
    created,
  };
}
