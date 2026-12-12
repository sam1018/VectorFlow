import { compareImages, type Similarity } from '../engine'

export interface MetricsRequest {
  id: number
  width: number
  height: number
  source: Uint8ClampedArray
  rendered: Uint8ClampedArray
}

export interface MetricsResponse {
  id: number
  similarity: Similarity
}

self.onmessage = (event: MessageEvent<MetricsRequest>) => {
  const { id, width, height, source, rendered } = event.data
  const similarity = compareImages({ width, height, data: source }, { width, height, data: rendered })
  const response: MetricsResponse = { id, similarity }
  self.postMessage(response)
}
