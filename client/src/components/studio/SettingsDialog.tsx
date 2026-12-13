import { useEffect, useState } from 'react'
import { GitBranch, Loader2, X } from 'lucide-react'
import { Dialog, DialogClose, DialogPopup, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toast } from '@/lib/toast'
import { studioApi, type StudioSettings } from './studio-api'

type Pane = 'model' | 'github'

export function SettingsDialog({ open, onOpenChange, settings, onChanged }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: StudioSettings | null
  onChanged: (settings: StudioSettings) => void
}) {
  const [pane, setPane] = useState<Pane>('model')
  const [model, setModel] = useState('')
  const [provider, setProvider] = useState<'openai' | 'gemini' | 'grok' | 'custom'>('openai')
  const [saving, setSaving] = useState(false)
  const [token, setToken] = useState('')
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    // The fields are seeded from the saved settings every time the dialog opens,
    // which is exactly what an effect on `open` is for.
    if (!open || !settings) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setModel(settings.llm.model)
    const base = settings.llm.baseUrl
    setProvider(base.includes('generativelanguage.googleapis.com') ? 'gemini' : base.includes('api.x.ai') ? 'grok' : base === 'https://api.openai.com/v1' ? 'openai' : 'custom')
    setToken('')
  }, [open, settings])

  const saveModel = async () => {
    setSaving(true)
    try {
      // Provider credentials stay in the main Keys page. Studio only chooses
      // which configured model should write the project.
      const baseUrl = provider === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta/openai' : provider === 'grok' ? 'https://api.x.ai/v1' : provider === 'openai' ? 'https://api.openai.com/v1' : settings?.llm.baseUrl
      const next = await studioApi.saveLlm({ model, ...(baseUrl ? { baseUrl } : {}) })
      onChanged(next)
        toast.success('Model settings saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const connectGitHub = async () => {
    setConnecting(true)
    try {
      const github = await studioApi.saveGitHub(token.trim())
      onChanged({ llm: settings!.llm, github })
      setToken('')
      toast.success(`Connected to GitHub as ${github.login}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setConnecting(false)
    }
  }

  const connectWithGitHub = async () => {
    try {
      const { authorizeUrl } = await studioApi.startGitHubOAuth()
      window.location.assign(authorizeUrl)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const disconnectGitHub = async () => {
    try {
      const github = await studioApi.clearGitHub()
      onChanged({ llm: settings!.llm, github })
      toast.success('GitHub disconnected')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup maxWidth="max-w-2xl">
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <DialogTitle>AI Builder settings</DialogTitle>
            <DialogDescription>Choose the model that writes code and the GitHub account that publishes it.</DialogDescription>
          </div>
          <DialogClose aria-label="Close" className="-mr-1 rounded-lg p-1 text-muted-foreground/70 transition-colors hover:text-foreground">
            <X className="size-4" />
          </DialogClose>
        </div>

        <SegmentedControl
          value={pane}
          onValueChange={setPane}
          options={[{ value: 'model', label: 'AI model' }, { value: 'github', label: 'GitHub' }]}
          ariaLabel="AI Builder settings sections"
          className="mb-5"
        />

        {pane === 'model' ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="studio-provider">Code generation provider</Label>
              <select id="studio-provider" value={provider} onChange={event => { const value = event.target.value as typeof provider; setProvider(value); if (value === 'gemini' && !model.startsWith('gemini-')) setModel('gemini-2.5-flash'); if (value === 'grok' && !model.startsWith('grok-')) setModel('grok-4-1-fast-reasoning'); if (value === 'openai' && !model.startsWith('gpt-')) setModel('gpt-4.1-mini') }} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                <option value="gemini">Google Gemini</option>
                <option value="grok">xAI Grok</option>
                <option value="openai">OpenAI-compatible / OpenAI</option>
                <option value="custom">Custom endpoint</option>
              </select>
              <p className="text-xs text-muted-foreground">Gemini uses <code>GEMINI_API_KEY</code>; Grok uses <code>XAI_API_KEY</code>. The keys stay server-side.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="studio-model">Code generation model</Label>
              <Input
                id="studio-model"
                value={model}
                onChange={event => setModel(event.target.value)}
                placeholder="Choose a model from your provider pool"
                spellCheck={false}
              />
              <p className="text-xs text-muted-foreground">
                    AI Builder uses the configured model provider. Add free or paid provider keys on the <a href="/keys" className="underline underline-offset-4 hover:text-foreground">Keys</a> page, then enter the model id served by that pool.
              </p>
            </div>

            <div className="flex justify-end pt-1">
              <Button onClick={saveModel} disabled={saving}>
                {saving && <Loader2 className="size-3.5 animate-spin" />}
                Save AI model
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {settings?.github.connected ? (
              <div className="flex items-center gap-3 rounded-xl border p-3">
                {settings.github.avatarUrl
                  ? <img src={settings.github.avatarUrl} alt="" className="size-9 rounded-full" />
                  : <div className="flex size-9 items-center justify-center rounded-full bg-muted"><GitBranch className="size-4" /></div>}
                <div className="min-w-0">
                  <p className="text-sm font-medium">@{settings.github.login}</p>
                  <p className="text-xs text-muted-foreground">New repositories will be created under this account.</p>
                </div>
                <Button variant="outline" size="sm" className="ml-auto" onClick={disconnectGitHub}>Disconnect</Button>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="studio-github-token">Personal access token</Label>
                  <Input
                    id="studio-github-token"
                    type="password"
                    value={token}
                    onChange={event => setToken(event.target.value)}
                    placeholder="ghp_… or github_pat_…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="text-xs text-muted-foreground">
                    Needs permission to create repositories and push commits. The token is encrypted before it is stored.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Button variant="outline" onClick={() => void connectWithGitHub()} disabled={connecting}>
                    Continue with GitHub OAuth
                  </Button>
                  <a
                    href="https://github.com/settings/tokens/new?scopes=repo&description=AI%20Builder"
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    Create a token on GitHub →
                  </a>
                  <Button onClick={connectGitHub} disabled={connecting || token.trim().length < 8}>
                    {connecting && <Loader2 className="size-3.5 animate-spin" />}
                    Connect GitHub
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </DialogPopup>
    </Dialog>
  )
}
