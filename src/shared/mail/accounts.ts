import type { MailFiles } from './files'
import type { MailOAuthProvider, MailServer } from '../types/mail'

/** An account as it is kept: no password — that is in the secrets (the OS keychain encrypts it). */
export interface StoredAccount {
  id: string
  name: string
  email: string
  username: string
  imap: MailServer
  smtp: MailServer
  provider?: string
  /** Signed in with the provider: the secret is its refresh token, not a password. */
  oauth?: MailOAuthProvider
  signature?: string
  added: number
}

/** Where secrets live: SecretStore (encrypted by the keychain on the desktop). */
export interface SecretsLike {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string | null): Promise<void>
}

const secretName = (id: string): string => `mail:${id}`

const FILE = 'accounts.json'

/** The mail accounts in `accounts.json`, their passwords in the secrets. */
export class MailAccounts {
  private accounts: StoredAccount[] = []
  private loaded = false

  constructor(
    private readonly files: MailFiles,
    private readonly secrets: SecretsLike
  ) {}

  /**
   * A damaged file is set aside and logged (readJson): the accounts are added again. One that
   * can't be read right now (EACCES, EMFILE) throws — and is never written over: a change loads it first.
   */
  async load(): Promise<void> {
    const stored = await this.files.readJson<{ accounts?: unknown }>(FILE)
    const list = Array.isArray(stored?.accounts) ? (stored.accounts as StoredAccount[]) : []
    this.accounts = list.filter((a) => typeof a?.id === 'string' && typeof a.email === 'string' && !!a.imap && !!a.smtp)
    this.loaded = true
  }

  list(): StoredAccount[] {
    return this.accounts
  }

  get(id: string): StoredAccount | undefined {
    return this.accounts.find((a) => a.id === id)
  }

  password(id: string): Promise<string | undefined> {
    return this.secrets.get(secretName(id))
  }

  /** A new password (or refresh token) alone. */
  setPassword(id: string, password: string): Promise<void> {
    return this.secrets.set(secretName(id), password)
  }

  /** Added or changed; the password too, when one is given. */
  async save(account: StoredAccount, password?: string): Promise<void> {
    if (!this.loaded) await this.load()
    if (password !== undefined) await this.setPassword(account.id, password)
    const i = this.accounts.findIndex((a) => a.id === account.id)
    this.accounts = i < 0 ? [...this.accounts, account] : this.accounts.map((a, j) => (j === i ? account : a))
    await this.write()
  }

  async remove(id: string): Promise<void> {
    if (!this.loaded) await this.load()
    this.accounts = this.accounts.filter((a) => a.id !== id)
    await this.write()
    await this.secrets.set(secretName(id), null)
  }

  private write(): Promise<void> {
    return this.files.write(FILE, JSON.stringify({ version: 1, accounts: this.accounts }, null, 2))
  }
}
