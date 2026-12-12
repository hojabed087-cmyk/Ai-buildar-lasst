import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp, Check, CircleAlert, Code2, Download, ExternalLink, Eye, FileCode2, PanelLeft,
  GitBranch, Loader2, Package, Plus, RefreshCw, Rocket, Settings, Sparkles, Square, Trash2, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { FileList, CodePane } from '@/components/studio/CodeViewer'
import { SettingsDialog } from '@/components/studio/SettingsDialog'
import {
  downloadZip, previewUrl, slug, streamGeneration, studioApi,
  type StudioEvent, type StudioFile, type StudioPlan, type StudioProject, type StudioSettings, type PushResult, type GitHubRepository, type GitHubBranch, type GitHubRemoteFile,
} from '@/components/studio/studio-api'

type Tab = 'preview' | 'code' | 'export' | 'github'

type TimelineItem =
  | { kind: 'user'; text: string }
  | { kind: 'plan'; plan: StudioPlan }
  | { kind: 'file'; path: string; purpose: string; status: 'pending' | 'writing' | 'done' | 'error'; bytes?: number; message?: string }
  | { kind: 'status'; text: string }
  | { kind: 'error'; text: string }

const SUGGESTIONS = [
  'A portfolio site for a photographer, with a dark gallery',
  'An expense tracker with charts and localStorage',
  'A SaaS landing page for an AI note-taking app',
  'A recipe finder that searches a public API',
  'A Pomodoro timer with task history',
]

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}

function rebuildTimeline(project: StudioProject): TimelineItem[] {
  const sizes = new Map((project.files ?? []).map(file => [file.path, new Blob([file.content]).size]))
  const items: TimelineItem[] = []
  for (const message of project.messages ?? []) {
    if (message.role === 'user') {
      items.push({ kind: 'user', text: message.content })
      continue
    }
    let plan: StudioPlan | null = null
    if (message.plan) {
      try { plan = JSON.parse(message.plan) as StudioPlan } catch { plan = null }
    }
    if (!plan) {
      // Older builds stored only the summary line.
      items.push({ kind: 'plan', plan: { name: project.name, summary: message.content.split('\n')[0] ?? message.content, stack: project.stack ?? 'static', installCmd: project.installCmd, devCmd: project.devCmd, files: [], deletes: [] } })
      continue
    }
    items.push({ kind: 'plan', plan })
    for (const file of plan.files) {
      const bytes = sizes.get(file.path)
      // A file the build deleted, or one that never landed, has nothing to open.
      if (bytes === undefined) continue
      items.push({ kind: 'file', path: file.path, purpose: file.purpose, status: 'done', bytes })
    }
  }
  return items
}

function StatusDot({ status }: { status: string }) {
  const color = status === 'generating' ? 'bg-amber-500 animate-pulse'
    : status === 'ready' ? 'bg-emerald-500'
      : status === 'error' ? 'bg-red-500'
        : 'bg-muted-foreground/40'
  return <span className={cn('size-1.5 shrink-0 rounded-full', color)} />
}

function FileCard({ item, onOpen }: { item: Extract<TimelineItem, { kind: 'file' }>; onOpen: () => void }) {
  const stateLabel = item.status === 'pending' ? 'queued'
    : item.status === 'writing' ? 'writing…'
      : item.status === 'error' ? 'failed'
        : item.bytes ? `${(item.bytes / 1024).toFixed(1)} KB` : 'done'
  return (
    <button type="button" onClick={onOpen} className="w-full rounded-xl border bg-card text-left transition-colors hover:border-foreground/20">
      <div className="flex items-center gap-2 px-3 py-2">
        {item.status === 'writing' || item.status === 'pending'
          ? <Loader2 className={cn('size-3.5 shrink-0 text-muted-foreground', item.status === 'writing' && 'animate-spin')} />
          : item.status === 'error'
            ? <CircleAlert className="size-3.5 shrink-0 text-red-500" />
            : <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />}
        <span className="truncate font-mono text-xs">{item.path}</span>
        <span className={cn('ml-auto shrink-0 text-[11px]', item.status === 'error' ? 'text-red-500' : 'text-muted-foreground')}>{stateLabel}</span>
      </div>
      {item.status === 'error' && item.message && (
        <p className="border-t px-3 py-1.5 text-[11px] text-red-500">{item.message}</p>
      )}
    </button>
  )
}

export default function StudioPage() {
  const [projects, setProjects] = useState<StudioProject[]>([])
  const [project, setProject] = useState<StudioProject | null>(null)
  const [settings, setSettings] = useState<StudioSettings | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [loading, setLoading] = useState(true)

  const [prompt, setPrompt] = useState('')
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [timeline, setTimeline] = useState<TimelineItem[]>([])
  const [liveFiles, setLiveFiles] = useState<Record<string, string>>({})
  const [generationError, setGenerationError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [tab, setTab] = useState<Tab>('preview')
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [previewKey, setPreviewKey] = useState(0)
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const [repoName, setRepoName] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [pushResult, setPushResult] = useState<PushResult | null>(null)
  const [githubRepos, setGithubRepos] = useState<GitHubRepository[]>([])
  const [githubRepo, setGithubRepo] = useState<GitHubRepository | null>(null)
  const [githubBranches, setGithubBranches] = useState<GitHubBranch[]>([])
  const [githubBranch, setGithubBranch] = useState('')
  const [githubFiles, setGithubFiles] = useState<string[]>([])
  const [githubFile, setGithubFile] = useState<GitHubRemoteFile | null>(null)
  const [githubDraft, setGithubDraft] = useState('')
  const [githubMessage, setGithubMessage] = useState('Update from AI Builder')
  const [githubLoading, setGithubLoading] = useState(false)
  const [githubSaving, setGithubSaving] = useState(false)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const refreshProjects = async () => {
    try {
      const data = await studioApi.listProjects()
      setProjects(data.projects)
      return data.projects
    } catch {
      return []
    }
  }

  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      try {
        const [list, config] = await Promise.all([studioApi.listProjects(), studioApi.getSettings()])
        if (cancelled) return
        setProjects(list.projects)
        setSettings(config)
        if (list.projects[0]) {
          await openProject(list.projects[0].id)
        }
      } catch (error) {
        if (!cancelled) toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void boot()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [timeline, status])

  const projectName = project?.name
  useEffect(() => {
    // The repository field follows the project until the user types in it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (projectName) setRepoName(slug(projectName))
  }, [projectName])

  const files: StudioFile[] = useMemo(() => {
    const map = new Map<string, StudioFile>()
    for (const file of project?.files ?? []) map.set(file.path, file)
    for (const [path, content] of Object.entries(liveFiles)) map.set(path, { path, content })
    return [...map.values()].sort((a, b) => a.path.localeCompare(b.path))
  }, [project, liveFiles])

  const activeFile = files.find(file => file.path === selectedFile) ?? files[0] ?? null
  const hasFiles = files.length > 0

  async function openProject(id: string) {
    try {
      const data = await studioApi.getProject(id)
      setProject(data.project)
      const initial = data.project.files ?? []
      setSelectedFile(initial.find(file => file.path === 'index.html')?.path ?? initial[0]?.path ?? null)
      setTimeline(rebuildTimeline(data.project))
      setLiveFiles({})
      setGenerationError(null)
      setStatus(null)
      setPushResult(null)
      setTab('preview')
      setPreviewKey(key => key + 1)
      setSidebarOpen(false)
      return data.project
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return null
    }
  }

  function startNew() {
    setProject(null)
    setTimeline([])
    setLiveFiles({})
    setPrompt('')
    setStatus(null)
    setGenerationError(null)
    setPushResult(null)
    setSidebarOpen(false)
    setTimeout(() => textareaRef.current?.focus(), 50)
  }

  function handleEvent(event: StudioEvent) {
    switch (event.type) {
      case 'status':
        // The active status is rendered under the timeline; adding it to the
        // list as well would show every message twice while it is current.
        setStatus(event.message)
        break
      case 'plan':
        setTimeline(previous => [
          ...previous,
          { kind: 'plan', plan: event.plan },
          ...event.plan.files.map(file => ({ kind: 'file' as const, path: file.path, purpose: file.purpose, status: 'pending' as const })),
        ])
        break
      case 'file_start':
        setStatus(`Writing ${event.path}…`)
        setTimeline(previous => previous.map(item =>
          item.kind === 'file' && item.path === event.path ? { ...item, status: 'writing' } : item))
        break
      case 'file_delta':
        setLiveFiles(previous => ({ ...previous, [event.path]: (previous[event.path] ?? '') + event.delta }))
        break
      case 'file_done':
        setLiveFiles(previous => ({ ...previous, [event.path]: event.content }))
        setTimeline(previous => previous.map(item =>
          item.kind === 'file' && item.path === event.path ? { ...item, status: 'done', bytes: event.bytes } : item))
        break
      case 'file_error':
        setTimeline(previous => previous.map(item =>
          item.kind === 'file' && item.path === event.path ? { ...item, status: 'error', message: event.message } : item))
        break
      case 'error':
        setGenerationError(event.message)
        setTimeline(previous => [...previous, { kind: 'error', text: event.message }])
        break
      case 'project':
        setProject(event.project)
        setLiveFiles({})
        break
      case 'done':
        break
    }
  }

  async function runGeneration(target: StudioProject, text: string, mode: 'create' | 'refine') {
    setGenerating(true)
    setGenerationError(null)
    setStatus('Starting…')
    setLiveFiles({})
    setTimeline(previous => [...previous, { kind: 'user', text }])
    setTab('preview')
    setWorkspaceOpen(true)
    setPrompt('')

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await streamGeneration(target.id, { prompt: text, mode }, handleEvent, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error)
        setGenerationError(message)
        setTimeline(previous => [...previous, { kind: 'error', text: message }])
      }
    } finally {
      abortRef.current = null
      setGenerating(false)
      setStatus(null)
      setPreviewKey(key => key + 1)
      const list = await refreshProjects()
      if (list.some(item => item.id === target.id)) {
        // Reload the saved files but keep this run's timeline on screen.
        const data = await studioApi.getProject(target.id)
        setProject(data.project)
        setLiveFiles({})
      }
    }
  }

  async function submit() {
    const text = prompt.trim()
    if (!text || generating) return

    if (!project) {
      try {
        const data = await studioApi.createProject({ prompt: text })
        setProject(data.project)
        setProjects(previous => [data.project, ...previous])
        setPrompt(text)
        await runGeneration(data.project, text, 'create')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
      return
    }

    await runGeneration(project, text, 'refine')
  }

  function stop() {
    abortRef.current?.abort()
  }

  async function removeProject(id: string) {
    if (!window.confirm('Delete this project and all of its files?')) return
    try {
      await studioApi.deleteProject(id)
      const list = await refreshProjects()
      if (project?.id === id) {
        if (list[0]) await openProject(list[0].id)
        else startNew()
      }
      toast.success('Project deleted')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleDownloadZip() {
    if (!project) return
    try {
      await downloadZip(project)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handlePush() {
    if (!project) return
    setPushing(true)
    try {
      const result = await studioApi.push(project.id, { repoName: repoName.trim() || undefined, isPrivate })
      setPushResult(result)
      toast.success(result.created ? `Repository created: ${result.owner}/${result.repo}` : `Pushed to ${result.owner}/${result.repo}`)
      const fresh = await studioApi.getProject(project.id)
      setProject(fresh.project)
      void refreshProjects()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPushing(false)
    }
  }

  async function loadGithubRepos() {
    setGithubLoading(true)
    try {
      const repos = await studioApi.listGitHubRepos()
      setGithubRepos(repos)
      if (!githubRepo && repos[0]) await selectGithubRepo(repos[0])
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) } finally { setGithubLoading(false) }
  }
  async function selectGithubRepo(repo: GitHubRepository) {
    setGithubRepo(repo); setGithubFile(null); setGithubFiles([]); setGithubLoading(true)
    try {
      const [owner, name] = repo.fullName.split('/')
      const branches = await studioApi.listGitHubBranches(owner!, name!)
      setGithubBranches(branches); const branch = branches.find(item => item.name === repo.defaultBranch) ?? branches[0]
      if (branch) { setGithubBranch(branch.name); const tree = await studioApi.listGitHubFiles(owner!, name!, branch.name); setGithubFiles(tree.files) }
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) } finally { setGithubLoading(false) }
  }
  async function selectGithubBranch(branch: string) {
    if (!githubRepo) return; setGithubBranch(branch); setGithubFile(null); setGithubLoading(true)
    try { const [owner, name] = githubRepo.fullName.split('/'); const tree = await studioApi.listGitHubFiles(owner!, name!, branch); setGithubFiles(tree.files) } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) } finally { setGithubLoading(false) }
  }
  async function openGithubFile(path: string) {
    if (!githubRepo || !githubBranch) return; setGithubLoading(true)
    try { const [owner, name] = githubRepo.fullName.split('/'); const file = await studioApi.getGitHubFile(owner!, name!, githubBranch, path); setGithubFile(file); setGithubDraft(file.content) } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) } finally { setGithubLoading(false) }
  }
  async function saveGithubFile() {
    if (!githubRepo || !githubFile) return; setGithubSaving(true)
    try { const [owner, name] = githubRepo.fullName.split('/'); const result = await studioApi.saveGitHubFile(owner!, name!, { path: githubFile.path, branch: githubFile.branch, content: githubDraft, sha: githubFile.sha, message: githubMessage }); setGithubFile({ ...githubFile, content: githubDraft }); toast.success(`Committed ${result.commitSha.slice(0, 7)}`); const fresh = await studioApi.getGitHubFile(owner!, name!, githubFile.branch, githubFile.path); setGithubFile(fresh); setGithubDraft(fresh.content) } catch (error) { toast.error(error instanceof Error ? error.message : String(error)) } finally { setGithubSaving(false) }
  }

  return (
    <div className="relative flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Project rail */}
      <aside className={cn(
        'absolute inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r bg-background transition-transform md:static md:translate-x-0 md:bg-muted/20',
        sidebarOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full',
      )}>
        <div className="flex items-center gap-2 border-b px-3 py-2.5">
          <Sparkles className="size-4" />
          <span className="text-sm font-medium">AI Builder</span>
          <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={startNew} title="New build">
            <Plus className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {projects.length === 0 && !loading && (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">No builds yet.</p>
          )}
          {projects.map(item => (
            <div
              key={item.id}
              className={cn(
                'group mb-0.5 flex items-center gap-2 rounded-lg px-2 py-2 transition-colors',
                project?.id === item.id ? 'bg-accent' : 'hover:bg-muted',
              )}
            >
              <button type="button" onClick={() => void openProject(item.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <StatusDot status={item.status} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">{item.name}</span>
                  <span className="block text-[10.5px] text-muted-foreground">
                    {item.fileCount ?? 0} files · {relativeTime(item.updatedAt)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => void removeProject(item.id)}
                title="Delete project"
                className="hidden rounded p-1 text-muted-foreground hover:text-red-500 group-hover:block"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}
        </div>

        <div className="border-t p-2">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Settings className="size-3.5" />
            AI Builder settings
            <span className="ml-auto max-w-[90px] truncate font-mono text-[10px]">{settings?.llm.model ?? ''}</span>
          </button>
        </div>
      </aside>

      {sidebarOpen && (
        <button type="button" aria-label="Close project list" className="absolute inset-0 z-30 bg-black/30 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setSidebarOpen(true)} title="Projects">
            <PanelLeft className="size-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium">{project?.name ?? 'New build'}</span>
              {project?.stack && (
                <span className="rounded-full border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">{project.stack}</span>
              )}
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {project ? (project.summary || project.prompt) : 'Describe it, then let AI Builder write the code.'}
            </p>
          </div>

          <div className="ml-auto flex items-center gap-1">
            {generating && <span className="mr-1 flex items-center gap-1.5 text-[11px] text-muted-foreground"><Loader2 className="size-3 animate-spin" />building</span>}
            {project && (
              <>
                <Button variant="ghost" size="icon-sm" onClick={() => setPreviewKey(key => key + 1)} title="Refresh preview">
                  <RefreshCw className="size-3.5" />
                </Button>
                <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={() => setWorkspaceOpen(value => !value)} title="Workspace">
                  <Eye className="size-3.5" />
                </Button>
              </>
            )}
            <Button variant="ghost" size="icon-sm" onClick={() => setSettingsOpen(true)} title="Settings">
              <Settings className="size-3.5" />
            </Button>
          </div>
        </header>

        {!project ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-5 py-10">
              <div className="mb-7 text-center">
                <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-foreground text-background">
                  <Sparkles className="size-6" />
                </div>
                <h1 className="text-3xl font-semibold tracking-tight">What should we build?</h1>
                <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
                  Describe an app or website. AI Builder plans it, writes every file, previews it live, then ships it to GitHub or a ZIP.
                </p>
              </div>

              <div className="rounded-2xl border bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-ring/30">
                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={event => setPrompt(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      void submit()
                    }
                  }}
                  rows={3}
                  placeholder="A dashboard for a freelance designer: clients, invoices and monthly revenue…"
                  className="w-full resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
                />
                <div className="flex items-center justify-between gap-2 px-1 pb-0.5">
                  <span className="truncate text-[11px] text-muted-foreground">
                    {settings?.llm.model ? `Model: ${settings.llm.model}` : 'Model configured in settings'} · Enter to send
                  </span>
                  <Button size="sm" onClick={() => void submit()} disabled={!prompt.trim() || generating}>
                    {generating ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                    Generate
                  </Button>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map(suggestion => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => { setPrompt(suggestion); textareaRef.current?.focus() }}
                    className="rounded-full border px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>

              <div className="mt-10 grid grid-cols-3 gap-3 text-center">
                {[
                  { icon: Code2, title: 'Plans the files', text: 'A manifest first, then one pass per file.' },
                  { icon: Eye, title: 'Live preview', text: 'Static builds run instantly in the pane.' },
                  { icon: GitBranch, title: 'Ships anywhere', text: 'Push to a new GitHub repo or grab the ZIP.' },
                ].map(item => (
                  <div key={item.title} className="rounded-xl border bg-card/60 p-3">
                    <item.icon className="mx-auto mb-1.5 size-4 text-muted-foreground" />
                    <p className="text-[11px] font-medium">{item.title}</p>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">{item.text}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            {/* Build timeline */}
            <div className={cn('flex min-h-0 flex-1 flex-col lg:w-[400px] lg:flex-none lg:border-r', workspaceOpen && 'hidden lg:flex')}>
              <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                {timeline.length === 0 && (
                  <div className="rounded-xl border border-dashed p-4 text-xs text-muted-foreground">
                    <p className="font-medium text-foreground">This project is ready.</p>
                    <p className="mt-1">Ask for a change below — AI Builder rewrites only the files it needs to.</p>
                    <p className="mt-2 font-mono text-[10.5px]">{project.prompt}</p>
                  </div>
                )}

                {timeline.map((item, index) => {
                  if (item.kind === 'user') {
                    return (
                      <div key={index} className="ml-6 rounded-2xl rounded-br-md bg-muted px-3 py-2 text-sm">
                        {item.text}
                      </div>
                    )
                  }
                  if (item.kind === 'plan') {
                    return (
                      <div key={index} className="rounded-xl border bg-card p-3">
                        <div className="flex items-center gap-2">
                          <Sparkles className="size-3.5 text-muted-foreground" />
                          <span className="text-xs font-medium">Plan</span>
                          <span className="ml-auto rounded-full border px-1.5 py-px text-[10px] uppercase text-muted-foreground">{item.plan.stack}</span>
                        </div>
                        <p className="mt-1.5 text-xs text-muted-foreground">{item.plan.summary}</p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {item.plan.files.map(file => (
                            <span key={file.path} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{file.path}</span>
                          ))}
                        </div>
                      </div>
                    )
                  }
                  if (item.kind === 'file') {
                    return (
                      <FileCard
                        key={`${item.path}-${index}`}
                        item={item}
                        onOpen={() => {
                          setSelectedFile(item.path)
                          setTab('code')
                          setWorkspaceOpen(true)
                        }}
                      />
                    )
                  }
                  if (item.kind === 'error') {
                    return (
                      <div key={index} className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600">
                        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                        <span>{item.text}</span>
                      </div>
                    )
                  }
                  return (
                    <p key={index} className="flex items-center gap-2 pl-1 text-[11px] text-muted-foreground">
                      <span className="size-1 rounded-full bg-muted-foreground/40" />
                      {item.text}
                    </p>
                  )
                })}

                {generating && status && (
                  <p className="flex items-center gap-2 pl-1 text-[11px] text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {status}
                  </p>
                )}
                {!generating && generationError && timeline[timeline.length - 1]?.kind !== 'error' && (
                  <p className="flex items-center gap-2 pl-1 text-[11px] text-red-500"><CircleAlert className="size-3" />{generationError}</p>
                )}
              </div>

              <div className="shrink-0 border-t p-3">
                <div className="rounded-xl border bg-card p-1.5 focus-within:ring-2 focus-within:ring-ring/30">
                  <textarea
                    value={prompt}
                    onChange={event => setPrompt(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault()
                        void submit()
                      }
                    }}
                    rows={2}
                    placeholder="Ask for a change: add a pricing section, dark mode, a contact form…"
                    className="w-full resize-none bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-muted-foreground"
                  />
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10.5px] text-muted-foreground">{files.length} files</span>
                    {generating ? (
                      <Button size="sm" variant="outline" onClick={stop}>
                        <Square className="size-3" />
                        Stop
                      </Button>
                    ) : (
                      <Button size="sm" onClick={() => void submit()} disabled={!prompt.trim()}>
                        <ArrowUp className="size-3.5" />
                        Update
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Workspace */}
            <div className={cn(
              'absolute inset-0 z-20 flex-col bg-background lg:static lg:z-auto lg:flex lg:min-w-0 lg:flex-1',
              workspaceOpen ? 'flex' : 'hidden',
            )}>
              <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
                <SegmentedControl
                  value={tab}
                  onValueChange={setTab}
                  options={[
                    { value: 'preview', label: 'Preview' },
                    { value: 'code', label: 'Code' },
                    { value: 'github', label: 'GitHub' },
                    { value: 'export', label: 'Export' },
                  ]}
                  ariaLabel="Workspace view"
                />
                <div className="ml-auto flex items-center gap-1">
                  {tab === 'preview' && hasFiles && (
                    <>
                      <Button variant="ghost" size="icon-sm" onClick={() => setPreviewKey(key => key + 1)} title="Reload preview">
                        <RefreshCw className="size-3.5" />
                      </Button>
                      <a
                        href={previewUrl(project)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        title="Open in a new tab"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    </>
                  )}
                  <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={() => setWorkspaceOpen(false)} title="Back to the build">
                    <X className="size-4" />
                  </Button>
                </div>
              </div>

              {tab === 'preview' && (
                <div className="relative min-h-0 flex-1 bg-white">
                  {!hasFiles ? (
                    <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">
                      {generating ? 'The first file is on its way…' : 'No preview yet.'}
                    </div>
                  ) : project.stack === 'react-vite' ? (
                    <div className="flex h-full items-center justify-center bg-background p-8">
                      <div className="max-w-sm text-center text-sm text-muted-foreground">
                        <Package className="mx-auto mb-2 size-5" />
                        This is a Vite + React project, so it needs a build before it can render. Read the code here, or download the ZIP and run
                        <code className="mx-1 rounded bg-muted px-1 py-0.5 font-mono text-[11px]">npm install &amp;&amp; npm run dev</code>.
                      </div>
                    </div>
                  ) : (
                    <iframe
                      key={previewKey}
                      title="Project preview"
                      src={previewUrl(project)}
                      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
                      className="h-full w-full border-0"
                    />
                  )}
                  {generating && hasFiles && (
                    <div className="pointer-events-none absolute right-3 top-3 flex items-center gap-1.5 rounded-full bg-foreground/90 px-2.5 py-1 text-[11px] text-background shadow">
                      <Loader2 className="size-3 animate-spin" />
                      updating
                    </div>
                  )}
                </div>
              )}

              {tab === 'code' && (
                <div className="flex min-h-0 flex-1">
                  <FileList files={files} selected={activeFile?.path ?? null} onSelect={setSelectedFile} className="w-52 shrink-0 border-r" />
                  <CodePane file={activeFile} />
                </div>
              )}

              {tab === 'github' && (
                <div className="flex min-h-0 flex-1 flex-col">
                  {!settings?.github.connected ? (
                    <div className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground"><GitBranch className="mx-auto mb-2 size-6" /><p>Connect GitHub in Settings to browse and edit repositories.</p><Button className="mt-3" variant="outline" onClick={() => setSettingsOpen(true)}>Connect GitHub</Button></div>
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col">
                      <div className="flex flex-wrap items-center gap-2 border-b p-2">
                        <select className="h-8 min-w-48 rounded-md border bg-background px-2 text-xs" value={githubRepo?.fullName ?? ''} onFocus={() => { if (!githubRepos.length) void loadGithubRepos() }} onChange={event => { const repo = githubRepos.find(item => item.fullName === event.target.value); if (repo) void selectGithubRepo(repo) }}>
                          <option value="">{githubLoading ? 'Loading repositories…' : 'Select repository'}</option>{githubRepos.map(repo => <option key={repo.fullName} value={repo.fullName}>{repo.fullName}{repo.private ? ' (private)' : ''}</option>)}
                        </select>
                        <select className="h-8 min-w-32 rounded-md border bg-background px-2 text-xs" value={githubBranch} onChange={event => void selectGithubBranch(event.target.value)} disabled={!githubRepo}>
                          {githubBranches.map(branch => <option key={branch.name} value={branch.name}>{branch.name}</option>)}
                        </select>
                        <Button size="sm" variant="outline" onClick={() => void loadGithubRepos()} disabled={githubLoading}><RefreshCw className={cn('size-3.5', githubLoading && 'animate-spin')} />Refresh</Button>
                      </div>
                      <div className="flex min-h-0 flex-1">
                        <div className="w-56 shrink-0 overflow-y-auto border-r p-2">{githubFiles.map(path => <button key={path} type="button" onClick={() => void openGithubFile(path)} className={cn('block w-full truncate rounded px-2 py-1 text-left font-mono text-[11px] hover:bg-muted', githubFile?.path === path && 'bg-accent')}>{path}</button>)}</div>
                        {githubFile ? <div className="flex min-w-0 flex-1 flex-col"><div className="flex flex-wrap items-center gap-2 border-b p-2"><span className="font-mono text-xs">{githubFile.path}</span><Input className="ml-auto h-8 max-w-xs text-xs" value={githubMessage} onChange={event => setGithubMessage(event.target.value)} placeholder="Commit message" /><Button size="sm" onClick={() => void saveGithubFile()} disabled={githubSaving || githubDraft === githubFile.content}>{githubSaving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}Commit</Button></div><textarea value={githubDraft} onChange={event => setGithubDraft(event.target.value)} spellCheck={false} className="min-h-0 flex-1 resize-none bg-muted/20 p-4 font-mono text-xs leading-relaxed outline-none" /></div> : <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">Select a repository and file to edit it directly. Commits use optimistic SHA checks.</div>}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === 'export' && (
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                  <div className="mx-auto max-w-xl space-y-3">
                    <div className="rounded-2xl border bg-card p-4">
                      <div className="flex items-center gap-2">
                        <Package className="size-4" />
                        <h2 className="text-sm font-medium">Download the source</h2>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Every file in this project, zipped. Static builds run by opening <code className="font-mono">index.html</code>.
                      </p>
                      <Button className="mt-3" onClick={() => void handleDownloadZip()} disabled={!hasFiles}>
                        <Download className="size-3.5" />
                        Download .zip
                      </Button>
                    </div>

                    <div className="rounded-2xl border bg-card p-4">
                      <div className="flex items-center gap-2">
                        <GitBranch className="size-4" />
                        <h2 className="text-sm font-medium">Push to GitHub</h2>
                        {settings?.github.connected && (
                          <span className="ml-auto flex items-center gap-1 text-[11px] text-emerald-600"><Check className="size-3" />@{settings.github.login}</span>
                        )}
                      </div>

                      {!settings?.github.connected ? (
                        <>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Connect a personal access token once, then publish any project as a new repository in a click.
                          </p>
                          <Button className="mt-3" variant="outline" onClick={() => setSettingsOpen(true)}>
                            <GitBranch className="size-3.5" />
                            Connect GitHub
                          </Button>
                        </>
                      ) : (
                        <>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Creates the repository if it does not exist, then commits every file to its default branch.
                          </p>
                          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]">
                            <div className="space-y-1">
                              <label htmlFor="studio-repo" className="text-[11px] text-muted-foreground">Repository name</label>
                              <Input id="studio-repo" value={repoName} onChange={event => setRepoName(event.target.value)} spellCheck={false} />
                            </div>
                            <label className="flex items-end gap-2 pb-1.5 text-xs text-muted-foreground">
                              <Switch checked={isPrivate} onCheckedChange={setIsPrivate} />
                              Private
                            </label>
                          </div>
                          <Button className="mt-3" onClick={() => void handlePush()} disabled={pushing || !hasFiles}>
                            {pushing ? <Loader2 className="size-3.5 animate-spin" /> : <Rocket className="size-3.5" />}
                            {project.githubUrl ? 'Push update' : 'Create repository & push'}
                          </Button>

                          {(pushResult || project.githubUrl) && (
                            <div className="mt-3 rounded-lg border bg-muted/30 p-2.5 text-xs">
                              {pushResult ? (
                                <>
                                  <p className="font-medium">{pushResult.created ? 'Repository created' : 'Commit pushed'}</p>
                                  <p className="mt-0.5 text-muted-foreground">{pushResult.fileCount} files on <span className="font-mono">{pushResult.branch}</span></p>
                                  <a href={pushResult.repoUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-foreground underline-offset-4 hover:underline">
                                    {pushResult.owner}/{pushResult.repo} <ExternalLink className="size-3" />
                                  </a>
                                </>
                              ) : (
                                <a href={project.githubUrl!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                                  {project.githubRepo} <ExternalLink className="size-3" />
                                </a>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    <div className="rounded-2xl border bg-card p-4">
                      <div className="flex items-center gap-2">
                        <FileCode2 className="size-4" />
                        <h2 className="text-sm font-medium">Run it locally</h2>
                      </div>
                      <dl className="mt-2 grid grid-cols-[90px_1fr] gap-y-1 text-xs">
                        <dt className="text-muted-foreground">Stack</dt>
                        <dd className="font-mono">{project.stack ?? 'static'}</dd>
                        <dt className="text-muted-foreground">Files</dt>
                        <dd>{files.length}</dd>
                        {project.installCmd && (<><dt className="text-muted-foreground">Install</dt><dd className="font-mono">{project.installCmd}</dd></>)}
                        {project.devCmd && (<><dt className="text-muted-foreground">Run</dt><dd className="font-mono">{project.devCmd}</dd></>)}
                        {!project.installCmd && (<><dt className="text-muted-foreground">Run</dt><dd className="font-mono">open index.html</dd></>)}
                      </dl>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onChanged={setSettings}
      />
    </div>
  )
}
