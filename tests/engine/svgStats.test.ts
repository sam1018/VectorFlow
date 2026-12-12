import { describe, expect, it } from 'vitest'
import { pathStats, svgStats } from '../harness/svgStats'

describe('pathStats', () => {
  it('counts a closed polygon once per vertex', () => {
    expect(pathStats('M0 0L10 0L10 10L0 10Z')).toEqual({ anchors: 4, subpaths: 1 })
  })

  it('does not double count a loop that returns to its start before closing', () => {
    expect(pathStats('M0 0L10 0L10 10L0 10L0 0Z')).toEqual({ anchors: 4, subpaths: 1 })
    expect(pathStats('M10 5C10 8 8 10 5 10C2 10 0 8 0 5C0 2 2 0 5 0C8 0 10 2 10 5Z')).toEqual({ anchors: 4, subpaths: 1 })
  })

  it('handles relative commands, implicit repeats and compact numbers', () => {
    expect(pathStats('m0 0 10 0 0 10-10 0z')).toEqual({ anchors: 4, subpaths: 1 })
    expect(pathStats('M0 0h10v10h-10z')).toEqual({ anchors: 4, subpaths: 1 })
    expect(pathStats('M.5.5l1e1 0 0 1e1z')).toEqual({ anchors: 3, subpaths: 1 })
  })

  it('counts holes as separate subpaths', () => {
    expect(pathStats('M0 0L10 0L10 10L0 10ZM3 3L7 3L7 7L3 7Z')).toEqual({ anchors: 8, subpaths: 2 })
  })

  it('counts an open path including both ends', () => {
    expect(pathStats('M0 0L10 0L10 10')).toEqual({ anchors: 3, subpaths: 1 })
  })

  it('rejects malformed data instead of guessing', () => {
    expect(() => pathStats('10 10L5 5')).toThrow()
    expect(() => pathStats('M0 0L10')).toThrow()
  })
})

describe('svgStats', () => {
  it('counts basic shapes, paths and gradients', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="a"/><radialGradient id="b"/></defs>
      <rect width="4" height="4"/><rect width="4" height="4" rx="1"/>
      <circle r="2"/><polygon points="0,0 4,0 2,3"/>
      <path d="M0 0L1 0L1 1Z"/></svg>`
    expect(svgStats(svg)).toMatchObject({
      shapes: 5,
      subpaths: 5,
      anchors: 4 + 8 + 4 + 3 + 3,
      linearGradients: 1,
      radialGradients: 1,
    })
  })
})
