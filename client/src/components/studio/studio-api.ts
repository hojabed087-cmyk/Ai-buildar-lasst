import { API_BASE, apiFetch, getToken } from '@/lib/api'

export interface StudioFile {
  path: string
  content: string
  updatedAt?: string
}

export interface StudioProject {
  id: string
  name: string
  prompt: string
  stack: 'static' | 'react-vite' | null
  model: string | null
  status: 'draft' | 'generating' | 'ready' | 'error' | string
  summary: string | null
  installCmd: string | null
  devCmd: string | null
  githubRepo: string | null
  githubUrl: string | null
  previewKey: string | null
  createdAt: string
  updatedAt: string
  fileCount?: number
  files?: StudioFile[]
  messages?: { id: number; role: string; content: string; plan: string | null; createdAt: string }[]
}

export interface StudioPlan {
  name: string
  summary: string
  stack: 'static' | 'react-vite'
  installCmd: string | null
  devCmd: string | null
  files: { path: string; purpose: string }[]
  deletes: string[]
}

export type StudioEvent =
  | { type: 'status'; message: string }
  | { type: 'plan'; plan: StudioPlan }
  | { type: 'file_start'; path: string; purpose: string; index: number; total: number }
  | { type: 'file_delta'; path: string; delta: string }
  | { type: 'file_done'; path: string; bytes: number; content: string }
  | { type: 'file_error'; path: string; message: string }
  | { type: 'done'; plan: StudioPlan; files: StudioFile[] }
  | { type: 'project'; project: StudioProject }
  | { type: 'error'; message: string }

export interface LlmSettings {
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyPreview: string | null
  source: 'custom' | 'env' | 'default'
}

export interface GitHubSettings {
  connected: boolean
  login: string | null
  avatarUrl: string | null
}

export interface StudioSettings {
  llm: LlmSettings
  github: GitHubSettings
}

export interface PushResult {
  owner: string
  repo: string
  branch: string
  repoUrl: string
  commitUrl: string
  commitSha: string
  fileCount: number
  created: boolean
}

export interface GitHubRepository { name: string; fullName: string; private: boolean; defaultBranch: string; htmlUrl: string }
export interface GitHubBranch { name: string; sha: string }
export interface GitHubRemoteFile { path: string; content: string; sha: string; branch: string }

export const studioApi = {
  listProjects: () => apiFetch<{ projects: StudioProject[] }>('/api/studio/projects'),
  getProject: (id: string) => apiFetch<{ project: StudioProject }>(`/api/studio/projects/${id}`),
  createProject: (input: { prompt: string; name?: string }) =>
    apiFetch<{ project: StudioProject }>('/api/studio/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteProject: (id: string) => apiFetch<void>(`/api/studio/projects/${id}`, { method: 'DELETE' }),
  getSettings: () => apiFetch<StudioSettings>('/api/studio/settings'),
  saveLlm: (input: { baseUrl?: string; model?: string; apiKey?: string | null }) =>
    apiFetch<StudioSettings>('/api/studio/settings', { method: 'PUT', body: JSON.stringify(input) }),
  saveGitHub: (token: string) =>
    apiFetch<GitHubSettings>('/api/studio/settings/github', { method: 'POST', body: JSON.stringify({ token }) }),
  clearGitHub: () => apiFetch<GitHubSettings>('/api/studio/settings/github', { method: 'DELETE' }),
  startGitHubOAuth: () => apiFetch<{ authorizeUrl: string }>('/api/studio/github/oauth/start'),
  push: (id: string, input: { repoName?: string; isPrivate?: boolean }) =>
    apiFetch<PushResult>(`/api/studio/projects/${id}/push`, { method: 'POST', body: JSON.stringify(input) }),
  listGitHubRepos: () => apiFetch<GitHubRepository[]>('/api/studio/github/repos'),
  listGitHubBranches: (owner: string, repo: string) => apiFetch<GitHubBranch[]>(`/api/studio/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`),
  listGitHubFiles: (owner: string, repo: string, branch: string) => apiFetch<{ files: string[]; branch: string }>(`/api/studio/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree?branch=${encodeURIComponent(branch)}`),
  getGitHubFile: (owner: string, repo: string, branch: string, path: string) => apiFetch<GitHubRemoteFile>(`/api/studio/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`),
  saveGitHubFile: (owner: string, repo: string, input: { path: string; branch: string; content: string; sha: string; message: string }) => apiFetch<{ commitSha: string; commitUrl: string }>(`/api/studio/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/file`, { method: 'PUT', body: JSON.stringify(input) }),
}

export function previewUrl(project: { id: string; previewKey: string | null }, path = 'index.html'): string {
  return `${API_BASE}/api/studio/preview/${project.id}/${project.previewKey ?? 'missing'}/${path}`
}

/** Fetch the ZIP with the dashboard token, then hand it to the browser as a
 *  normal download (a plain <a href> cannot carry the Authorization header). */
export async function downloadZip(project: StudioProject): Promise<void> {
  const res = await fetch(`${API_BASE}/api/studio/projects/${project.id}/zip`, {
    headers: { Authorization: `Bearer ${getToken() ?? ''}` },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error?.message || `Download failed (HTTP ${res.status})`)
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${slug(project.name)}.zip`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function slug(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'studio-project'
}

/** POST the generation request and parse the SSE frames as they arrive. */
export async function streamGeneration(
  projectId: string,
  body: { prompt?: string; mode?: 'create' | 'refine'; model?: string },
  onEvent: (event: StudioEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/studio/projects/${projectId}/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken() ?? ''}`,
    },
    body: JSON.stringify(body),
    signal,
  })

  if (!res.ok || !res.body) {
    const payload = await res.json().catch(() => null)
    throw new Error(payload?.error?.message || `Generation failed (HTTP ${res.status})`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const data = frame
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('')
      if (data) {
        try {
          onEvent(JSON.parse(data) as StudioEvent)
        } catch {
          // A partial frame at the end of a chunk is retried with the next read.
        }
      }
      boundary = buffer.indexOf('\n\n')
    }
  }
}
