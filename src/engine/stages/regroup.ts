import type { FillModel } from './fills'
import type { Segmentation } from './segment'

/**
 * Rebuilds a segmentation after regions have been merged or emptied.
 *
 * `rootOf` maps each region id to the id of the region it now belongs to. Regions
 * left with no pixels are dropped, ids are renumbered densely, and each new region
 * takes the record and fill of its root (`fillOf` and `recordOf` may override
 * them). Mutates `seg` and returns the fills for its new regions.
 */
export function regroup(
  seg: Segmentation,
  fills: FillModel[],
  rootOf: (id: number) => number,
  override?: (root: number) => { fill: FillModel; record: Segmentation['regions'][number] } | null,
): FillModel[] {
  const { width: w, height: h, labels, regions } = seg
  const used = new Uint8Array(regions.length)
  for (let p = 0; p < w * h; p++) used[rootOf(labels[p])] = 1

  const newId = new Int32Array(regions.length).fill(-1)
  const merged: Segmentation['regions'] = []
  const mergedFills: FillModel[] = []
  for (const region of regions) {
    const root = rootOf(region.id)
    if (!used[root]) continue
    if (newId[root] < 0) {
      newId[root] = merged.length
      const changed = override?.(root)
      merged.push({ ...(changed?.record ?? regions[root]), id: merged.length, area: 0 })
      mergedFills.push(changed?.fill ?? fills[root])
    }
    newId[region.id] = newId[root]
  }
  for (let p = 0; p < w * h; p++) {
    labels[p] = newId[labels[p]]
    merged[labels[p]].area++
  }
  regions.length = 0
  regions.push(...merged)
  return mergedFills
}
