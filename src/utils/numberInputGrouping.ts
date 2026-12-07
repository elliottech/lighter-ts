const GROUPING_SEPARATOR = ','
const RAW_NUMBER_INPUT = /^-?\d*\.?\d*$/
const COMMA_GROUPED_DECIMAL = /^-?\d{1,3}(,\d{2,3})*,\d{3}\.\d+$/
const DOT_GROUPED_DECIMAL = /^-?\d{1,3}(\.\d{3})+,\d+$/
const EN_US_GROUPED_NUMBER = /^-?\d{1,3}((,\d{3})+(\.\d+)?|(,\d{3}){2,}\.)$/

export type NumberInputSelection = {
  start: number
  end: number
  deletion?: 'backward' | 'forward'
}

type EditRange = {
  start: number
  end: number
  deletion?: 'backward' | 'forward'
}

const removeGrouping = (value: string) => value.replaceAll(GROUPING_SEPARATOR, '')

export const groupNumberInput = (raw: string) => {
  if (!RAW_NUMBER_INPUT.test(raw)) return raw

  const [integerPart = '', decimalPart] = raw.split('.')
  const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, GROUPING_SEPARATOR)
  return decimalPart === undefined ? grouped : `${grouped}.${decimalPart}`
}

const isEditOf = (text: string, previousDisplay: string, start: number, end: number) =>
  start >= 0 &&
  start <= end &&
  end <= previousDisplay.length &&
  text.length >= start + previousDisplay.length - end &&
  text.startsWith(previousDisplay.slice(0, start)) &&
  text.endsWith(previousDisplay.slice(end))

const getEditRangeFromSelection = (
  text: string,
  previousDisplay: string,
  { start, end, deletion }: NumberInputSelection,
): EditRange | null => {
  if (start === end && text.length === previousDisplay.length - 1) {
    const backward = isEditOf(text, previousDisplay, start - 1, start)
    const forward = isEditOf(text, previousDisplay, start, start + 1)
    if (forward && (deletion === 'forward' || !backward)) {
      return { start, end: start + 1, deletion: 'forward' }
    }
    if (backward) return { start: start - 1, end: start, deletion: 'backward' }
  }
  return isEditOf(text, previousDisplay, start, end) ? { start, end } : null
}

const getEditRangeFromText = (text: string, previousDisplay: string): EditRange => {
  const shorter = Math.min(text.length, previousDisplay.length)
  let start = 0
  while (start < shorter && text[start] === previousDisplay[start]) start++
  let suffixLength = 0
  while (
    suffixLength < shorter - start &&
    text[text.length - 1 - suffixLength] ===
      previousDisplay[previousDisplay.length - 1 - suffixLength]
  ) {
    suffixLength++
  }
  const end = previousDisplay.length - suffixLength
  return text.length < previousDisplay.length
    ? { start, end, deletion: 'backward' }
    : { start, end }
}

// Only the separators the field rendered are removed. A typed `,` stays, since
// it is the decimal key on many regional keypads and `sanitizeNumberInput`
// reads it as one. Without the selection from before the edit, a paste that
// starts with the field's own leading digits cannot be told apart from typing.
export const ungroupNumberInput = (
  text: string,
  previousDisplay: string,
  previousSelection?: NumberInputSelection,
) => {
  const range =
    (previousSelection && getEditRangeFromSelection(text, previousDisplay, previousSelection)) ??
    getEditRangeFromText(text, previousDisplay)

  let prefix = removeGrouping(previousDisplay.slice(0, range.start))
  let suffix = removeGrouping(previousDisplay.slice(range.end))
  let inserted = text.slice(range.start, text.length - (previousDisplay.length - range.end))
  const removed = previousDisplay.slice(range.start, range.end)

  if (inserted === '' && removed === GROUPING_SEPARATOR) {
    if (range.deletion === 'backward') prefix = prefix.slice(0, -1)
    if (range.deletion === 'forward') suffix = suffix.slice(1)
  }

  if (EN_US_GROUPED_NUMBER.test(inserted)) {
    inserted = removeGrouping(inserted)
  } else if (COMMA_GROUPED_DECIMAL.test(inserted)) {
    inserted = removeGrouping(inserted)
  } else if (DOT_GROUPED_DECIMAL.test(inserted)) {
    inserted = inserted.replaceAll('.', '').replace(',', '.')
  }

  // Only one decimal separator survives: fast typing can deliver an extra one
  // together with the next digits, and reading it as grouping could multiply
  // the amount.
  if ((prefix + suffix).includes('.')) {
    inserted = inserted.replace(/[.,]/g, '')
  } else {
    const first = inserted.search(/[.,]/)
    if (first !== -1) {
      inserted = inserted.slice(0, first + 1) + inserted.slice(first + 1).replace(/[.,]/g, '')
    }
  }

  return { raw: prefix + inserted + suffix, charsAfterCaret: suffix.length }
}

export const getGroupedNumberInputCaret = (display: string, charsAfterCaret: number) => {
  let remaining = charsAfterCaret
  let caret = display.length
  while (caret > 0 && remaining > 0) {
    caret--
    if (display[caret] !== GROUPING_SEPARATOR) remaining--
  }
  while (caret > 0 && display[caret - 1] === GROUPING_SEPARATOR) caret--
  return caret
}
