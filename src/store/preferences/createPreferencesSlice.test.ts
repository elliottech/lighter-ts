import { beforeEach, describe, expect, it } from 'vitest'
import { createStore } from 'zustand'

import { persistence } from '../../lib/persistence'
import { createPreferencesSlice, defaultPreferences } from './createPreferencesSlice'

const storage = new Map<string, string>()

beforeEach(() => {
  storage.clear()
  persistence.getItem = (key) => storage.get(key) ?? null
  persistence.setItem = (key, value) => {
    storage.set(key, value)
  }
})

const loadStore = () => {
  const store = createStore(createPreferencesSlice)
  store.getState().loadPreferences()
  return store
}

describe('groupInputDigits preference', () => {
  it('is off for users with no saved value and keeps their other choices', () => {
    const { groupInputDigits: _, ...savedBeforeTheSetting } = defaultPreferences
    storage.set('preferences', JSON.stringify({ ...savedBeforeTheSetting, resolveEnsNames: false }))
    const { preferences } = loadStore().getState()
    expect(preferences.groupInputDigits).toBe(false)
    expect(preferences.resolveEnsNames).toBe(false)
  })

  it('keeps a saved value across a reload', () => {
    loadStore().getState().setPreference('groupInputDigits', true)
    expect(loadStore().getState().preferences.groupInputDigits).toBe(true)
  })
})
