/** A new note's `id` (UUID v4). The phone's JavaScript engine has no `crypto`: an id is a name, not a secret, so `Math.random` does there. */
export function newId(uuid: (() => string) | undefined = globalThis.crypto?.randomUUID?.bind(globalThis.crypto)): string {
  if (uuid) return uuid()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    return (c === 'x' ? r : (r % 4) + 8).toString(16)
  })
}
