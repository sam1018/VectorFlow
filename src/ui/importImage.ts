import type { RasterImage } from '../engine'

export interface Source {
  name: string
  /** Size of the file as chosen, in bytes. */
  bytes: number
  /** Dimensions of the file as chosen. */
  originalWidth: number
  originalHeight: number
  hasTransparency: boolean
  /** The pixels the engine works on, scaled down if the file was very large. */
  image: RasterImage
}

const MAX_FILE_BYTES = 50 * 1024 * 1024
const MAX_SOURCE_PIXELS = 64_000_000
/** Images above this are scaled down before vectorizing, to keep runs quick. */
const MAX_WORKING_PIXELS = 4_000_000

/** Reads an image file into pixels. Throws an Error with a message meant for the person using the app. */
export async function loadImageFile(file: File): Promise<Source> {
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error(`${file.name} is not an image. Choose a PNG, JPG or WebP file.`)
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`${file.name} is ${megabytes(file.size)} MB. The largest file this can open is 50 MB.`)
  }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(`${file.name} could not be read as an image. It may be damaged or in a format this browser cannot open.`)
  }
  const { width: originalWidth, height: originalHeight } = bitmap
  if (originalWidth * originalHeight > MAX_SOURCE_PIXELS) {
    bitmap.close()
    throw new Error(`${file.name} is ${originalWidth} × ${originalHeight} pixels, which is too large to open. The limit is 64 megapixels.`)
  }
  const scale = Math.min(1, Math.sqrt(MAX_WORKING_PIXELS / (originalWidth * originalHeight)))
  const width = Math.max(1, Math.round(originalWidth * scale))
  const height = Math.max(1, Math.round(originalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('This browser could not prepare the image for reading.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const data = context.getImageData(0, 0, width, height).data
  let hasTransparency = false
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      hasTransparency = true
      break
    }
  }
  return { name: file.name, bytes: file.size, originalWidth, originalHeight, hasTransparency, image: { width, height, data } }
}

function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}
