import { useEffect } from 'react'
import { Check, Smartphone } from 'lucide-react'
import { primaryButton } from '@/features/cloud/components/CloudForms'
import { PairingPanel, REACH_PATCH, RelayLine } from '@/features/settings/components/sections/RemoteSection'
import { Segmented } from '@/features/settings/components/ui'
import { reachOf, useSettings, type Reach } from '@/features/settings/store'
import { useT } from '@/lib/i18n'

/** Setup → phone: where it may connect from (nothing until the user says so), and the code that pairs it — Settings' own. */
export function PhoneStep() {
  const t = useT()
  const o = t.onboarding
  const s = t.settings
  const { server, busy, error, devices, pairing, configureServer, createPairing } = useSettings()
  useEffect(() => {
    void useSettings.getState().load()
  }, [])
  const config = server?.config
  const reach = config ? reachOf(config) : 'off'
  return (
    <div className="space-y-3">
      <p className="font-sans text-[13px] text-text-secondary">{o.phoneIntro}</p>
      {config && server.configurable && (
        <div>
          <p className="mb-1.5 font-sans text-[13px] font-medium text-text-primary">{s.reachQuestion}</p>
          <Segmented<Reach>
            label={s.reachQuestion}
            value={reach}
            disabled={busy}
            options={(['off', 'lan', 'any'] as const).map((id) => ({ id, label: s.reachOptions[id] }))}
            onChange={(next) => void configureServer(REACH_PATCH[next])}
          />
          <p className="mt-1.5 font-sans text-[12px] text-text-muted">{s.reachDesc[reach]}</p>
          {config.relay && <RelayLine />}
        </div>
      )}
      {reach !== 'off' && !pairing && (
        <button type="button" disabled={busy || !server?.running} onClick={() => void createPairing('member')} className={primaryButton}>
          <Smartphone size={14} /> {o.phonePair}
        </button>
      )}
      <PairingPanel />
      {error && <p className="font-mono text-[11px] text-danger">{error}</p>}
      {devices.length > 0 && (
        <p className="flex items-center gap-2 font-sans text-[13px] text-text-primary">
          <Check size={13} className="text-green" /> {o.phonePaired(devices.length)}
        </p>
      )}
      <p className="font-sans text-[12px] text-text-muted">{o.phoneLater}</p>
    </div>
  )
}
