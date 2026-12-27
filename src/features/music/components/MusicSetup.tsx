import { useEffect, useState, type FormEvent } from 'react'
import { Trash2, X } from 'lucide-react'
import { ipc } from '@shared/ipc/client'
import type { MusicApp } from '@shared/types/music'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { Switch } from '@/features/settings/components/ui'
import { useProjects } from '@/features/projects/store'
import { errorCode, useMusic } from '../store'
import { control, MusicError } from './parts'

const field =
  'h-8 min-w-0 rounded-md border border-hud/60 bg-surface/60 px-2 font-sans text-[12.5px] text-text-primary outline-hidden placeholder:text-text-muted focus:border-cyan/50'
const heading = 'font-sans text-[12px] font-semibold uppercase tracking-wide text-text-muted'

/** Favorites, the soundtrack of each project, and what the music does on its own. */
export function MusicSetup() {
  const open = useMusic((s) => s.setup)
  const close = () => useMusic.setState({ setup: false, error: null })
  return (
    <Modal open={open} onClose={close} labelledBy="music-setup" closeOnScrim className="flex max-h-[80vh] w-[520px] flex-col gap-5 overflow-y-auto p-5">
      {open && <Body close={close} />}
    </Modal>
  )
}

function Body({ close }: { close: () => void }) {
  const t = useT().music
  const { favorites, soundtracks, options } = useMusic((s) => s.state!)
  const projects = useProjects((s) => s.projects)
  const [app, setApp] = useState<MusicApp>('spotify')
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [playlists, setPlaylists] = useState<string[]>()

  useEffect(() => void useProjects.getState().load(), [])
  // Apple Music can name its playlists (macOS asks once whether Mindeck may).
  useEffect(() => {
    if (app !== 'music') return
    ipc('music:playlists').then(
      (list) => setPlaylists(list),
      (err) => useMusic.setState({ error: errorCode(err) })
    )
  }, [app])

  const add = async (e: FormEvent) => {
    e.preventDefault()
    if (!target.trim()) return
    if (await useMusic.getState().addFavorite(app, name || (app === 'music' ? target : t.untitled), target)) {
      setName('')
      setTarget('')
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <h2 id="music-setup" className="flex-1 font-sans text-[15px] font-semibold text-text-primary">
          {t.setup}
        </h2>
        <button type="button" aria-label={t.close} onClick={close} className={cn(control, 'h-7 w-7')}>
          <X size={14} />
        </button>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className={heading}>{t.favorites}</h3>
        {favorites.map((f) => (
          <div key={f.id} className="flex items-center gap-2 font-sans text-[13px] text-text-primary">
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-[11.5px] text-text-muted">{t.apps[f.app]}</span>
            <button type="button" aria-label={t.remove(f.name)} title={t.remove(f.name)} onClick={() => void useMusic.getState().removeFavorite(f.id)} className={cn(control, 'h-7 w-7')}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <form onSubmit={add} className="flex flex-wrap items-center gap-1.5">
          <Select
            label={t.app}
            value={app}
            onChange={(value) => {
              setApp(value as MusicApp)
              setTarget('')
              useMusic.setState({ error: null })
            }}
            options={[
              { value: 'spotify', label: t.apps.spotify },
              { value: 'music', label: t.apps.music }
            ]}
            className="w-36"
          />
          <input aria-label={t.name} placeholder={t.name} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} className={cn(field, 'w-32')} />
          {app === 'spotify' ? (
            <input aria-label={t.link} placeholder={t.link} value={target} maxLength={500} onChange={(e) => setTarget(e.target.value)} className={cn(field, 'flex-1')} />
          ) : (
            <Select
              label={t.playlist}
              placeholder={t.playlist}
              value={target}
              onChange={setTarget}
              options={(playlists ?? []).map((p) => ({ value: p, label: p }))}
              className="flex-1"
            />
          )}
          <button type="submit" disabled={!target.trim()} className="h-8 rounded-md bg-cyan px-3 font-sans text-[12.5px] font-semibold text-void hover:brightness-110 disabled:opacity-40">
            {t.add}
          </button>
        </form>
        {app === 'spotify' && <p className="font-sans text-[11.5px] text-text-muted">{t.linkHint}</p>}
      </section>

      {favorites.length > 0 && projects.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className={heading}>{t.soundtracks}</h3>
          <p className="font-sans text-[11.5px] text-text-muted">{t.soundtracksHint}</p>
          {projects.map((p) => (
            <div key={p.id} className="flex items-center gap-2 font-sans text-[13px] text-text-primary">
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <Select
                label={t.soundtrackOf(p.name)}
                value={soundtracks[p.id] ?? ''}
                onChange={(id) => void useMusic.getState().setSoundtrack(p.id, id || null)}
                options={[{ value: '', label: t.none }, ...favorites.map((f) => ({ value: f.id, label: f.name }))]}
                className="w-48"
              />
            </div>
          ))}
        </section>
      )}

      <section className="flex flex-col gap-3">
        {(['single', 'duck'] as const).map((key) => (
          <div key={key} className="flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <p className="font-sans text-[13px] font-medium text-text-primary">{t.options[key].label}</p>
              <p className="font-sans text-[11.5px] text-text-muted">{t.options[key].hint}</p>
            </div>
            <Switch label={t.options[key].label} checked={options[key]} onChange={(on) => void useMusic.getState().setOptions({ [key]: on })} />
          </div>
        ))}
      </section>
      <MusicError />
    </>
  )
}
