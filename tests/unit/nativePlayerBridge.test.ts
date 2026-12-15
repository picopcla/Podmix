// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({
  native: true,
  configureApiAuth: vi.fn(async () => ({ configured: true })),
  resetPlaybackResume: vi.fn(async () => ({ reset: true })),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
  registerPlugin: () => ({
    configureApiAuth: bridge.configureApiAuth,
    resetPlaybackResume: bridge.resetPlaybackResume,
  }),
}))

import { setApiToken } from '../../src/apiToken'
import { podmixPlayer } from '../../src/nativePlayer'

beforeEach(() => {
  localStorage.clear()
  bridge.native = true
  bridge.configureApiAuth.mockClear()
  bridge.resetPlaybackResume.mockClear()
})

describe('configureApiAuth', () => {
  it('envoie au natif l’adresse et le jeton courant', async () => {
    setApiToken('jeton-de-test')
    await expect(podmixPlayer.configureApiAuth('http://serveur.test:8099'))
      .resolves.toEqual({ configured: true })
    expect(bridge.configureApiAuth).toHaveBeenCalledWith({
      apiUrl: 'http://serveur.test:8099',
      apiToken: 'jeton-de-test',
    })
  })

  it('envoie un jeton vide quand il a été effacé, pour effacer la copie native', async () => {
    setApiToken('jeton-de-test')
    setApiToken('  ')
    await podmixPlayer.configureApiAuth('http://serveur.test:8099')
    expect(bridge.configureApiAuth).toHaveBeenCalledWith({
      apiUrl: 'http://serveur.test:8099',
      apiToken: '',
    })
  })

  it('ne touche pas au pont sur le web', async () => {
    bridge.native = false
    setApiToken('jeton-de-test')
    await expect(podmixPlayer.configureApiAuth('http://serveur.test:8099'))
      .resolves.toEqual({ configured: false })
    expect(bridge.configureApiAuth).not.toHaveBeenCalled()
  })
})

describe('resetPlaybackResume', () => {
  it('envoie l’épisode au natif', async () => {
    await expect(podmixPlayer.resetPlaybackResume('episode-1'))
      .resolves.toEqual({ reset: true })
    expect(bridge.resetPlaybackResume).toHaveBeenCalledWith({ episodeId: 'episode-1' })
  })

  it('ne touche pas au pont sur le web', async () => {
    bridge.native = false
    await expect(podmixPlayer.resetPlaybackResume('episode-1'))
      .resolves.toEqual({ reset: false })
    expect(bridge.resetPlaybackResume).not.toHaveBeenCalled()
  })
})
