import { describe, expect, it } from 'vitest'
import { formatDurationLabel, formatTime } from '../../src/durationFormat'

describe('formatDurationLabel', () => {
  it('convertit les secondes brutes du RSS en durée lisible', () => {
    expect(formatDurationLabel('3540')).toBe('59:00')
    expect(formatDurationLabel('6969')).toBe('1:56:09')
    expect(formatDurationLabel('7531')).toBe('2:05:31')
  })

  it('laisse inchangées les durées déjà formatées', () => {
    expect(formatDurationLabel('10:00')).toBe('10:00')
    expect(formatDurationLabel('0:10')).toBe('0:10')
    expect(formatDurationLabel('1:59:00')).toBe('1:59:00')
  })

  it('garde une durée vide ou inconnue vide', () => {
    expect(formatDurationLabel('')).toBe('')
    expect(formatDurationLabel('   ')).toBe('')
  })
})

describe('formatTime', () => {
  it('formate les secondes comme avant', () => {
    expect(formatTime(3540)).toBe('59:00')
    expect(formatTime(6969)).toBe('1:56:09')
    expect(formatTime(0)).toBe('0:00')
  })
})
