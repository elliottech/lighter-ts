const versionCore = (version: string) => {
  const dash = version.indexOf('-')
  return (dash === -1 ? version : version.slice(0, dash)).split('.').map(Number)
}

/** Whether `version` carries a pre-release suffix, as in `1.2.0-pr.abc`. */
export const isPrereleaseVersion = (version: string) => version.includes('-')

/**
 * Compares the dotted numeric cores of two versions, ignoring any pre-release
 * suffix: negative when `a` is older, positive when newer, 0 when equal.
 * Missing parts count as 0. NaN when the first differing part is not a number.
 */
export const compareVersions = (a: string, b: string): number => {
  const left = versionCore(a)
  const right = versionCore(b)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
