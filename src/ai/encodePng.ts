import type { Picture } from '../engine'

/** PNG bytes of a picture as base64, using the browser's canvas. Works in a page or a worker. */
export async function encodePng(picture: Picture): Promise<string> {
  const canvas = new OffscreenCanvas(picture.width, picture.height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot draw off-screen, which the AI rebuild needs.')
  context.putImageData(new ImageData(new Uint8ClampedArray(picture.data), picture.width, picture.height), 0, 0)
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let binary = ''
  for (let k = 0; k < bytes.length; k += 0x8000) binary += String.fromCharCode(...bytes.subarray(k, k + 0x8000))
  return btoa(binary)
}
