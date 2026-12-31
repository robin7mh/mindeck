import { promises as dns } from 'node:dns'
import type { MailDiscovery, MailServer } from '@shared/types/mail'
import { probe as probeServer } from './probe'
import { providerByDomain, providerByMx, type MailProvider } from './providers'

export interface DiscoverDeps {
  fetch?: typeof fetch
  resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>
  resolveSrv?: (name: string) => Promise<{ name: string; port: number; priority: number }[]>
  probe?: (server: MailServer) => Promise<boolean>
  timeoutMs?: number
}

type Found = Pick<MailDiscovery, 'imap' | 'smtp' | 'username' | 'providerName'>

const ISPDB = 'https://autoconfig.thunderbird.net/v1.1/'

function fromProvider(base: Pick<MailDiscovery, 'email' | 'username'>, p: MailProvider): MailDiscovery {
  return { ...base, imap: p.imap, smtp: p.smtp, source: 'known', provider: p.id, providerName: p.name, ...(p.oauth ? { oauth: p.oauth } : {}), hint: p.hint, help: p.help }
}

/** `s12.mail.example.host` → `example.host` (Thunderbird asks its list for a hoster's domain, too). */
function baseDomain(host: string): string {
  return host.toLowerCase().replace(/\.$/, '').split('.').slice(-2).join('.')
}

function tag(block: string, name: string): string | undefined {
  return new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(block)?.[1]
}

/** A Thunderbird config (ISPDB, autoconfig.<domain>): its first IMAP and SMTP server with TLS — never one in plain text. */
export function parseConfig(xml: string, email: string): Found | null {
  const [local, domain] = [email.slice(0, email.lastIndexOf('@')), email.slice(email.lastIndexOf('@') + 1)]
  const fill = (v: string): string => v.replace(/%EMAILADDRESS%/g, email).replace(/%EMAILLOCALPART%/g, local).replace(/%EMAILDOMAIN%/g, domain)
  let username: string | undefined
  const server = (kind: 'incomingServer' | 'outgoingServer', type: string): MailServer | undefined => {
    const found: MailServer[] = []
    for (const [, block] of xml.matchAll(new RegExp(`<${kind}\\s+type="${type}"\\s*>([\\s\\S]*?)</${kind}>`, 'g'))) {
      const host = tag(block, 'hostname')
      const port = Number(tag(block, 'port'))
      const socket = tag(block, 'socketType')
      const security = socket === 'SSL' ? 'tls' : socket === 'STARTTLS' ? 'starttls' : undefined
      if (!host || !security || !Number.isInteger(port) || port < 1 || port > 65_535) continue
      found.push({ host: fill(host), port, security })
      const user = tag(block, 'username')
      if (kind === 'incomingServer' && user && username === undefined) username = fill(user)
    }
    // TLS from the start before STARTTLS, as Thunderbird prefers it.
    return found.find((s) => s.security === 'tls') ?? found[0]
  }
  const imap = server('incomingServer', 'imap')
  if (!imap) return null
  const smtp = server('outgoingServer', 'smtp')
  return { imap, smtp, username: username ?? email, providerName: tag(xml, 'displayName') }
}

/**
 * Where an address's servers are, in Thunderbird's order: a provider Mindeck knows
 * (by the domain or its MX host), Thunderbird's provider list (it learns only the
 * domain), the domain's own autoconfig, SRV records (RFC 6186/8314), then a guess
 * checked by a TLS handshake — the MX host first, how hosters such as webgo run it.
 */
export async function discover(email: string, deps: DiscoverDeps = {}): Promise<MailDiscovery> {
  const address = email.trim()
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase()
  const base = { email: address, username: address }
  const known = providerByDomain(domain)
  if (known) return fromProvider(base, known)

  const resolveMx = deps.resolveMx ?? dns.resolveMx
  const mx = await resolveMx(domain).then(
    (records) => records.sort((a, b) => a.priority - b.priority)[0]?.exchange.toLowerCase().replace(/\.$/, ''),
    () => undefined
  )
  const hosted = mx ? providerByMx(mx) : undefined
  if (hosted) return fromProvider(base, hosted)

  const timeoutMs = deps.timeoutMs ?? 6000
  const fetcher = deps.fetch ?? fetch
  const config = async (url: string): Promise<Found | null> => {
    try {
      const res = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
      return res.ok ? parseConfig(await res.text(), address) : null
    } catch {
      return null
    }
  }
  const listed = (await config(ISPDB + encodeURIComponent(domain))) ?? (mx && baseDomain(mx) !== domain ? await config(ISPDB + encodeURIComponent(baseDomain(mx))) : null)
  if (listed) return { ...base, ...listed, source: 'ispdb' }
  const own = await config(`https://autoconfig.${domain}/mail/config-v1.1.xml`)
  if (own) return { ...base, ...own, source: 'autoconfig' }

  const resolveSrv = deps.resolveSrv ?? dns.resolveSrv
  const srv = async (service: string, security: MailServer['security']): Promise<MailServer | undefined> => {
    const records = await resolveSrv(`${service}._tcp.${domain}`).catch(() => [])
    const best = records.sort((a, b) => a.priority - b.priority)[0]
    // "." : the service is not offered (RFC 2782).
    return best && best.name !== '.' && best.name !== '' ? { host: best.name.replace(/\.$/, ''), port: best.port, security } : undefined
  }
  const srvImap = (await srv('_imaps', 'tls')) ?? (await srv('_imap', 'starttls'))
  if (srvImap) return { ...base, imap: srvImap, smtp: (await srv('_submissions', 'tls')) ?? (await srv('_submission', 'starttls')), source: 'srv' }

  const probe = deps.probe ?? ((server: MailServer) => probeServer(server))
  const first = async (candidates: MailServer[]): Promise<MailServer | undefined> => {
    const ok = await Promise.all(candidates.map((c) => probe(c)))
    return candidates.find((_, i) => ok[i])
  }
  const hosts = (prefix: string): string[] => [...new Set([mx, `${prefix}.${domain}`, `mail.${domain}`].filter((h): h is string => !!h))]
  const imap = await first(hosts('imap').map((host) => ({ host, port: 993, security: 'tls' as const })))
  if (!imap) return { ...base, source: 'none' }
  const smtp = await first(hosts('smtp').flatMap((host) => [{ host, port: 465, security: 'tls' as const }, { host, port: 587, security: 'starttls' as const }]))
  return { ...base, imap, smtp, source: 'guess' }
}
