import { promises as dns } from 'node:dns'
import { discover as discoverServers, type DiscoverDeps } from '@shared/mail/discover'
import type { MailDiscovery } from '@shared/types/mail'
import { probe } from './probe'

/** Where an address's servers are (@shared/mail/discover), with this machine's DNS and connections. */
export const discover = (email: string, deps: Partial<DiscoverDeps> = {}): Promise<MailDiscovery> =>
  discoverServers(email, { resolveMx: dns.resolveMx, resolveSrv: dns.resolveSrv, probe: (server) => probe(server), ...deps })
