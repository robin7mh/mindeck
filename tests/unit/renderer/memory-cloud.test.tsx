import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { fail, installBridge, settle } from './bridge'
import type { MemoryCloudStatus } from '@shared/types/memory'
import { MemoryCloudCard } from '@/features/memory/components/MemoryCloudCard'

const KEY = '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV'
const status = (over: Partial<MemoryCloudStatus> = {}): MemoryCloudStatus => ({
  signedIn: true,
  on: false,
  exists: false,
  syncing: false,
  syncedAt: null,
  used: 0,
  quota: 0,
  error: null,
  copies: [],
  tooLarge: [],
  ...over
})
const ON = status({ on: true, exists: true, syncedAt: '2027-01-01T10:00:00.000Z', used: 3 * 1024 * 1024, quota: 200 * 1024 * 1024 })

async function show(first: MemoryCloudStatus, over: Record<string, (p: never) => unknown> = {}) {
  const b = installBridge({
    'memory:cloud': () => first,
    'memory:cloudOn': () => ON,
    'memory:cloudOff': () => status({ exists: true }),
    'memory:cloudKey': () => ({ vault: 'v', key: KEY }),
    'memory:cloudSync': () => ON,
    ...over
  })
  const view = render(<MemoryCloudCard signedIn />)
  await settle()
  return { b, view }
}
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }))
  await settle()
}

describe('the memory on all devices, in the account', () => {
  it('needs an account', () => {
    installBridge()
    render(<MemoryCloudCard signedIn={false} />)
    expect(screen.getByText('Sign in to have your memory on all devices.')).toBeTruthy()
  })

  it('the first device turns it on and shows the recovery key to keep', async () => {
    const copy = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true })
    const { b } = await show(status())
    await click('Turn on')
    expect(b.invoke).toHaveBeenCalledWith('memory:cloudOn', {})
    expect(screen.getByText(KEY)).toBeTruthy()
    expect(screen.getByText('3 of 200 MB used')).toBeTruthy()
    await click('Copy key')
    expect(copy).toHaveBeenCalledWith(KEY)
    await click('Recovery key')
    expect(screen.queryByText(KEY)).toBeNull()
    await click('Recovery key')
    expect(screen.getByText(KEY)).toBeTruthy()
    await click('Turn off here')
    expect(b.invoke).toHaveBeenCalledWith('memory:cloudOff', {})
    expect(screen.queryByText(KEY)).toBeNull()
  })

  it('another device joins with the key; a wrong one is said', async () => {
    let wrong = true
    const { b } = await show(status({ exists: true }), { 'memory:cloudOn': () => (wrong ? fail('x', 'bad-key') : ON) })
    const join = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(join.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/Enter its recovery key/), { target: { value: KEY } })
    await click('Connect')
    expect(screen.getByRole('alert').textContent).toContain('28 characters')
    wrong = false
    await click('Connect')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudOn', { key: KEY })
    expect(screen.queryByText(KEY)).toBeNull()
    expect(screen.getByText(/^Synced/)).toBeTruthy()
  })

  it('asks before the copy in the cloud goes, also for who lost the key', async () => {
    const { b } = await show(status({ exists: true }))
    await click('Lost the key? Start over')
    await click('Cancel')
    await click('Lost the key? Start over')
    await click('Delete the copy in the cloud')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudOff', { everywhere: true })
  })

  it('syncs now, and follows what the core says', async () => {
    const { b } = await show(status({ on: true, exists: true }))
    expect(screen.getByText('Not synced on this computer yet.')).toBeTruthy()
    await click('Sync now')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudSync', {})
    act(() => b.emit('memory:cloudStatus', { ...ON, syncing: true }))
    expect(screen.getByText('Syncing …')).toBeTruthy()
    act(() => b.emit('memory:cloudStatus', { ...ON, copies: ['a (Laptop 2027-01-01).md'], tooLarge: ['big.png', 'b.png'] }))
    expect(screen.getByText('a (Laptop 2027-01-01).md')).toBeTruthy()
    expect(screen.getByText(/stays on this computer: big.png, b.png/)).toBeTruthy()
    act(() => b.emit('memory:cloudStatus', { ...ON, error: 'vault_full' }))
    expect(screen.getByRole('alert').textContent).toContain('is full')
    expect(screen.getByText('Delete the copy in the cloud')).toBeTruthy()
  })

  it('notes gone here: brought back or deleted everywhere, as the user says', async () => {
    const { b } = await show({ ...ON, error: 'many-gone', gone: 12 })
    expect(screen.getByRole('alert').textContent).toContain('12 notes')
    await click('Bring them back')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudSync', { decision: 'restore' })
    act(() => b.emit('memory:cloudStatus', { ...ON, error: 'many-gone' }))
    await click('Delete everywhere')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudSync', { decision: 'delete' })
    act(() => b.emit('memory:cloudStatus', { ...ON, error: 'other-folder' }))
    await click('Sync this folder')
    expect(b.invoke).toHaveBeenLastCalledWith('memory:cloudSync', { decision: 'this-folder' })
  })

  it('an unknown error keeps its words, a bug gets ours; no key to show', async () => {
    const { b } = await show(ON, { 'memory:cloudSync': () => fail('Internal error', 'http-500'), 'memory:cloudKey': () => null })
    await click('Recovery key')
    expect(screen.queryByText(KEY)).toBeNull()
    await click('Sync now')
    expect(screen.getByRole('alert').textContent).toBe('Internal error')
    b.invoke.mockRejectedValueOnce(new TypeError('x'))
    await click('Sync now')
    expect(screen.getByRole('alert').textContent).toBe('The sync failed. Mindeck will try again.')
  })
})
