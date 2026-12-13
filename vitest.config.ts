import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // One file at a time: the interface tests time the app's responsiveness, and
    // engine tests running alongside would be measured as the app being slow.
    fileParallelism: false,
  },
})
