import { useEffect, useState } from 'react'
import { Mail } from 'lucide-react'
import { ipc, onEvent } from '@shared/ipc/client'
import type { MailProjectItem } from '@shared/types/mail'
import type { ModuleId } from '@/types'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'
import { listDate } from '@/features/mail/date'
import { useMail } from '@/features/mail/store'
import { Section } from './parts'

const SHOWN = 6

/** The project's latest conversations by mail (its people: chosen in Mail). None: no card. */
export function ProjectMail({ projectId, onNavigate }: { projectId: string; onNavigate: (module: ModuleId) => void }) {
  const t = useT()
  const [items, setItems] = useState<MailProjectItem[]>([])
  useEffect(() => {
    let live = true
    let timer: number | undefined
    // (A paired device without the admin role has no mail: nothing to show.)
    const load = () => void ipc('mail:projects', { projectId, limit: SHOWN }).then((list) => live && setItems(list ?? []), () => live && setItems([]))
    load()
    const off = onEvent('mail:changed', () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(load, 500)
    })
    return () => {
      live = false
      window.clearTimeout(timer)
      off()
    }
  }, [projectId])
  if (!items.length) return null
  return (
    <Section icon={Mail} title={t.projects.mail} className="@3xl:col-span-2">
      <ul className="flex flex-col">
        {items.map(({ mail, open }) => (
          <li key={mail.id}>
            <button
              type="button"
              onClick={() => (useMail.getState().select(mail.id), onNavigate('mail'))}
              className="-mx-2 flex w-[calc(100%+16px)] items-baseline gap-2 rounded-sm px-2 py-1.5 text-left font-sans text-[13px] transition-colors hover:bg-elevated/60"
            >
              <span className={cn('min-w-0 flex-1 truncate text-text-primary', !mail.seen && 'font-semibold')}>{mail.subject || t.mail.noSubject}</span>
              <span className="min-w-0 max-w-[35%] truncate text-[12px] text-text-muted">{mail.from!.name || mail.from!.address}</span>
              {open && <span className="shrink-0 text-[12px] text-amber">{t.projects.mailOpen}</span>}
              <span className="shrink-0 text-[12px] text-text-muted">{listDate(mail.date)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}
