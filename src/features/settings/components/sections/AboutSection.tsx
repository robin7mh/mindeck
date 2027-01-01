import { useState } from 'react'
import { Bug, Check, ClipboardCopy, FileText, FolderOpen, Mail } from 'lucide-react'
import { ipc, isDesktop } from '@shared/ipc/client'
import { useLocale, useT } from '@/lib/i18n'
import { legalUrl, SUPPORT_EMAIL, withdrawUrl, type LegalPage } from '@/lib/legal'
import { useSession } from '@/features/session/store'
import { useCloud } from '@/features/cloud/store'
import { Group, Row, SectionHeader, btn } from '../ui'

const link = 'font-sans text-[13px] text-cyan underline-offset-2 hover:underline'

/**
 * Settings → About & diagnostics: the version, this core and client, the logs and diagnostics for
 * support — and who is behind Mindeck: support, the legal pages, the open-source licenses.
 */
export function AboutSection() {
  const t = useT()
  const s = t.settings
  const info = useSession((st) => st.info)
  const locale = useLocale((st) => st.locale)
  const webUrl = useCloud((st) => st.status?.webUrl)
  const desktop = isDesktop()
  const [copied, setCopied] = useState(false)
  /** No file manager took the logs folder: where it is, instead. */
  const [logsAt, setLogsAt] = useState<string>()
  /** The notices file couldn't be opened (a dev run has none): why. */
  const [licensesError, setLicensesError] = useState<string>()
  const legal: { page: LegalPage; label: string }[] = [
    { page: 'imprint', label: s.imprint },
    { page: 'privacy', label: s.privacy },
    { page: 'terms', label: s.terms },
    { page: 'withdrawal', label: s.withdrawal }
  ]
  const openLicenses = () =>
    void ipc('desktop:openLicenses').then(
      () => setLicensesError(undefined),
      (err: { code?: string; message?: string }) => setLicensesError(err.code === 'not-found' ? s.licensesInstalled : err.message)
    )

  const value = (text: string) => <span className="font-mono text-[12.5px] text-text-secondary">{text}</span>
  const openLogs = () =>
    void ipc('desktop:openLogs').then(
      () => setLogsAt(undefined),
      () =>
        void ipc('desktop:status').then(
          (status) => setLogsAt(status.logsDir),
          () => {}
        )
    )
  const copyDiagnostics = () =>
    ipc('desktop:diagnostics')
      .then((text) => navigator.clipboard.writeText(text))
      .then(() => setCopied(true))
      .catch(() => {})
  /** The diagnostics go onto the clipboard, not into the link: a mail program cuts long ones off. */
  const reportProblem = () =>
    void copyDiagnostics().then(() =>
      window.open(
        `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(s.reportSubject(info?.version ?? ''))}&body=${encodeURIComponent(s.reportBody)}`,
        '_blank',
        'noopener,noreferrer'
      )
    )

  return (
    <>
      <SectionHeader title={s.sections.about.title} intro={s.sections.about.intro} />
      {info && (
        <Group>
          <Row label={s.version}>{value(info.version)}</Row>
          <Row label={s.core}>{value(info.mode === 'desktop' ? s.desktopApp : s.server)}</Row>
          <Row label={s.host}>{value(`${info.hostname} (${info.platform})`)}</Row>
          <Row label={s.client}>{value(desktop ? s.desktopWindow : s.pairedBrowser)}</Row>
        </Group>
      )}
      {desktop && (
        <Group>
          <Row
            label={s.logs}
            hint={
              <>
                {s.logsHint}
                {logsAt && (
                  <span role="status" className="mt-1 block select-text break-all text-amber">
                    {t.stability.logsAt(logsAt)}
                  </span>
                )}
              </>
            }
          >
            <button type="button" className={btn} onClick={openLogs}>
              <FolderOpen size={14} /> {t.stability.openLogs}
            </button>
          </Row>
          <Row label={s.diagnostics} hint={s.diagnosticsHint}>
            <button type="button" className={btn} onClick={() => void copyDiagnostics()}>
              {copied ? <Check size={14} className="text-green" /> : <ClipboardCopy size={14} />} {copied ? t.stability.copied : t.stability.copyDiagnostics}
            </button>
          </Row>
          <Row label={s.reportProblem} hint={s.reportHint}>
            <button type="button" className={btn} onClick={reportProblem}>
              <Bug size={14} /> {s.reportProblem}
            </button>
          </Row>
        </Group>
      )}
      <Group>
        <Row label={s.support} hint={s.supportHint}>
          <a href={`mailto:${SUPPORT_EMAIL}`} className={btn}>
            <Mail size={14} /> {SUPPORT_EMAIL}
          </a>
        </Row>
        <Row label={s.legal}>
          <span className="flex flex-wrap justify-end gap-x-3 gap-y-1">
            {legal.map(({ page, label }) => (
              <a key={page} href={legalUrl(page, locale, webUrl ?? undefined)} target="_blank" rel="noreferrer" className={link}>
                {label}
              </a>
            ))}
            <a href={withdrawUrl(locale, webUrl ?? undefined)} target="_blank" rel="noreferrer" className={link}>
              {s.withdraw}
            </a>
          </span>
        </Row>
        {desktop && (
          <Row
            label={s.licenses}
            hint={
              <>
                {s.licensesHint}
                {licensesError && (
                  <span role="status" className="mt-1 block text-amber">
                    {licensesError}
                  </span>
                )}
              </>
            }
          >
            <button type="button" className={btn} onClick={openLicenses}>
              <FileText size={14} /> {s.showLicenses}
            </button>
          </Row>
        )}
      </Group>
    </>
  )
}
