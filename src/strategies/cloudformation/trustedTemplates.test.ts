import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES } from './trustedTemplates'

describe('CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES', () => {
  it.each(CLOUD_FORMATION_TRUSTED_LINKS_AND_HASHES)(
    'matches the checked-in copy of $url',
    ({ url, sha256 }) => {
      const file = readFileSync(join(import.meta.dirname, url.slice(url.lastIndexOf('/') + 1)))
      expect(createHash('sha256').update(file).digest('hex')).toBe(sha256)
    },
  )
})
