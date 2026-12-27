import { create } from 'zustand'
import { ipc, onEvent } from '@shared/ipc/client'
import type { MusicApp, MusicCommand, MusicOptions, MusicState } from '@shared/types/music'

interface MusicStore {
  state: MusicState | null
  /** The cover of what plays, as a data URL. */
  cover: string | null
  error: string | null
  /** The setup dialog (favorites, soundtracks, options). */
  setup: boolean
  /** Follow the core; returns: stop. */
  connect: () => () => void
  command: (command: MusicCommand) => Promise<void>
  seek: (seconds: number) => Promise<void>
  play: (id: string) => Promise<void>
  open: () => Promise<void>
  addFavorite: (app: MusicApp, name: string, target: string) => Promise<boolean>
  removeFavorite: (id: string) => Promise<void>
  setSoundtrack: (projectId: string, favoriteId: string | null) => Promise<void>
  setOptions: (options: Partial<MusicOptions>) => Promise<void>
}

/** The code of a failed call, for `t.music.errors`. */
export const errorCode = (err: unknown): string => (err as { code?: string }).code ?? 'music-failed'

export const useMusic = create<MusicStore>((set, get) => {
  /** Every action clears the last error and keeps its own. */
  const act = async (run: () => Promise<unknown>): Promise<boolean> => {
    set({ error: null })
    try {
      await run()
      return true
    } catch (err) {
      set({ error: errorCode(err) })
      return false
    }
  }

  let coverOf: string | undefined
  const take = (state: MusicState) => {
    set({ state })
    const id = state.now?.artworkId
    if (id === coverOf) return
    coverOf = id
    set({ cover: null })
    if (!id) return
    void ipc('music:artwork', { id }).then(
      (url) => coverOf === id && set({ cover: url }),
      () => {}
    )
  }

  /** The top bar and Core both ask: one subscription for both. */
  let users = 0
  let off: (() => void) | undefined

  return {
    state: null,
    cover: null,
    error: null,
    setup: false,
    connect: () => {
      if (!users++) {
        coverOf = undefined
        off = onEvent('music:changed', take)
        void ipc('music:state').then(
          (state) => state && !get().state && take(state),
          () => {}
        )
      }
      return () => {
        if (--users) return
        off?.()
        set({ state: null, cover: null, error: null })
      }
    },
    command: async (command) => void (await act(() => ipc('music:command', { command }))),
    seek: async (seconds) => void (await act(() => ipc('music:seek', { seconds }))),
    play: async (id) => void (await act(() => ipc('music:play', { id }))),
    open: async () => void (await act(() => ipc('music:open'))),
    addFavorite: (app, name, target) => act(() => ipc('music:addFavorite', { app, name, target })),
    removeFavorite: async (id) => void (await act(() => ipc('music:removeFavorite', { id }))),
    setSoundtrack: async (projectId, favoriteId) => void (await act(() => ipc('music:setSoundtrack', { projectId, favoriteId }))),
    setOptions: async (options) => void (await act(() => ipc('music:setOptions', options)))
  }
})
