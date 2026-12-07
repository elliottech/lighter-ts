import { describe, expect, it } from 'vitest'

import { sanitizeNumberInput } from './common'
import {
  type NumberInputSelection,
  getGroupedNumberInputCaret,
  groupNumberInput,
  ungroupNumberInput,
} from './numberInputGrouping'

const edit = (
  previousDisplay: string,
  text: string,
  previousSelection?: NumberInputSelection,
  decimals = 2,
) => {
  const { raw, charsAfterCaret } = ungroupNumberInput(text, previousDisplay, previousSelection)
  const sanitized = sanitizeNumberInput(raw, decimals)
  if (sanitized === null) return null
  const display = groupNumberInput(sanitized)
  return { sanitized, display, caret: getGroupedNumberInputCaret(display, charsAfterCaret) }
}

const at = (position: number): NumberInputSelection => ({ start: position, end: position })

describe('groupNumberInput', () => {
  it.each([
    ['', ''],
    ['0', '0'],
    ['999', '999'],
    ['1000', '1,000'],
    ['5000000', '5,000,000'],
    ['5000000.', '5,000,000.'],
    ['1234.50', '1,234.50'],
    ['0.000001', '0.000001'],
    ['.5', '.5'],
    ['-1234567.8', '-1,234,567.8'],
    ['-', '-'],
  ])('groups %j as %j', (raw, display) => {
    expect(groupNumberInput(raw)).toBe(display)
  })

  it('leaves text that is not a raw number untouched', () => {
    expect(groupNumberInput('1,000')).toBe('1,000')
    expect(groupNumberInput('abc')).toBe('abc')
  })
})

describe('grouped number field edits', () => {
  it('groups digits as they are typed at the end', () => {
    let display = ''
    for (const key of '5000000.5') {
      const result = edit(display, display + key, at(display.length))
      expect(result).not.toBeNull()
      display = result!.display
      expect(result!.caret).toBe(display.length)
    }
    expect(display).toBe('5,000,000.5')
  })

  it('ignores a decimal separator typed when the value already has one', () => {
    expect(edit('1,234.5', '1,23.4.5', at(4), 4)).toMatchObject({ sanitized: '1234.5' })
    expect(edit('1.2', '1.2.', at(3))).toMatchObject({ sanitized: '1.2' })
    expect(edit('1.2', '1.2.3', at(3))).toMatchObject({ sanitized: '1.23' })
    expect(edit('5,001.2', '5,001.2,3', at(7))).toMatchObject({ sanitized: '5001.23' })
    expect(edit('1', '1.2.3', at(1))).toMatchObject({ sanitized: '1.23' })
    expect(edit('1', '1.2.3')).toMatchObject({ sanitized: '1.23' })
    expect(edit('5', '5,1,2', at(1))).toMatchObject({ sanitized: '5.12' })
  })

  it('keeps the decimal point when a comma is typed after decimals', () => {
    expect(edit('1.234', '1.234,', at(5), 4)).toMatchObject({
      sanitized: '1.234',
      display: '1.234',
    })
  })

  it('reads a typed comma as the decimal point', () => {
    expect(edit('5,000', '5,000,', at(5))).toMatchObject({ sanitized: '5000.', display: '5,000.' })
    expect(edit('5,000.', '5,000.5', at(6))).toMatchObject({ sanitized: '5000.5' })
    expect(edit('12', '12,', at(2))).toMatchObject({ sanitized: '12.', display: '12.' })
  })

  it('keeps the cursor beside the digit typed in the middle', () => {
    expect(edit('5,000,000', '5,0900,000', at(3))).toEqual({
      sanitized: '50900000',
      display: '50,900,000',
      caret: 4,
    })
  })

  it('keeps the cursor beside a digit typed next to an identical one', () => {
    expect(edit('5,000', '5,0000', at(2))).toEqual({
      sanitized: '50000',
      display: '50,000',
      caret: 2,
    })
  })

  it('keeps the cursor right after a typed digit that adds a separator', () => {
    expect(edit('1,234,567.5', '19,234,567.5', at(1), 1)).toEqual({
      sanitized: '19234567.5',
      display: '19,234,567.5',
      caret: 2,
    })
  })

  it('deletes the digit before a separator removed with backspace', () => {
    expect(edit('12,345', '12345', at(3))).toEqual({
      sanitized: '1345',
      display: '1,345',
      caret: 1,
    })
  })

  it('deletes the digit after a separator removed with forward delete', () => {
    expect(edit('12,345', '12345', at(2))).toEqual({
      sanitized: '1245',
      display: '1,245',
      caret: 3,
    })
  })

  it('keeps the cursor in place when deleting between identical digits', () => {
    expect(edit('1,155', '1,15', { start: 4, end: 4, deletion: 'backward' })).toEqual({
      sanitized: '115',
      display: '115',
      caret: 2,
    })
    expect(edit('1,155', '1,15', { start: 4, end: 4, deletion: 'forward' })).toEqual({
      sanitized: '115',
      display: '115',
      caret: 3,
    })
  })

  it('keeps every digit when only a separator is cut', () => {
    expect(edit('12,345', '12345', { start: 2, end: 3 })).toMatchObject({
      sanitized: '12345',
      display: '12,345',
    })
  })

  it('regroups after a digit is deleted', () => {
    expect(edit('1,234', '1,23', at(5))).toEqual({ sanitized: '123', display: '123', caret: 3 })
    expect(edit('1,234,567', '1,24,567', at(4))).toEqual({
      sanitized: '124567',
      display: '124,567',
      caret: 2,
    })
  })

  it('reads a pasted en-US grouped number as grouped', () => {
    expect(edit('', '5,000,000', at(0))).toMatchObject({ sanitized: '5000000' })
    expect(edit('', '3,301.12', at(0))).toMatchObject({ sanitized: '3301.12' })
    expect(edit('1,000', '1,5,000', { start: 2, end: 5 })).toMatchObject({ sanitized: '15000' })
  })

  it('reads a pasted grouped number with a trailing point like typing it', () => {
    expect(edit('', '1,234.', at(0), 4)).toMatchObject({ sanitized: '1.234' })
    expect(edit('', '5,000,000', at(0), 4)).toMatchObject({ sanitized: '5000000' })
  })

  it('reads a pasted copy of its own display with a trailing point', () => {
    const display = groupNumberInput('5000000.')
    expect(edit('', display, at(0), 2)).toMatchObject({ sanitized: '5000000.' })
    expect(edit('', display, at(0), 6)).toMatchObject({ sanitized: '5000000.' })
  })

  it('reads a pasted Indian or European grouped number over a selection', () => {
    expect(edit('15.25', '12,34,567.89', { start: 0, end: 5 })).toMatchObject({
      sanitized: '1234567.89',
    })
    expect(edit('15.25', '1.234.567,89', { start: 0, end: 5 })).toMatchObject({
      sanitized: '1234567.89',
    })
  })

  it('reads a paste over the whole value on its own', () => {
    expect(edit('12', '1,234', { start: 0, end: 2 })).toMatchObject({
      sanitized: '1234',
      display: '1,234',
    })
    expect(edit('1,234', '1,25', { start: 0, end: 5 })).toMatchObject({
      sanitized: '1.25',
      display: '1.25',
    })
  })

  it('still reads a lone pasted comma as the decimal point', () => {
    expect(edit('', '12,5', at(0))).toMatchObject({ sanitized: '12.5' })
  })

  it('rejects edits the sanitizer rejects', () => {
    expect(edit('1.25', '1.255', at(4))).toBeNull()
    expect(edit('1,000', '1,a000', at(2))).toBeNull()
  })

  it('falls back to comparing the text when the selection does not match the edit', () => {
    expect(edit('5,000', '5,0001', at(9))).toMatchObject({ display: '50,001', caret: 6 })
    expect(edit('5,000', '5,9000', at(3))).toMatchObject({ sanitized: '59000' })
  })

  it('works without a selection', () => {
    expect(edit('5,000', '5,0001')).toMatchObject({ display: '50,001', caret: 6 })
    expect(edit('5,000', '15,000')).toMatchObject({ display: '15,000', caret: 1 })
    expect(edit('12,345', '12345')).toMatchObject({ sanitized: '1345' })
    expect(edit('', '5,000,000')).toMatchObject({ sanitized: '5000000' })
  })
})
