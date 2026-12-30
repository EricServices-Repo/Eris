import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      electron: resolve(__dirname, 'tests/mocks/electron.ts'),
      '@': resolve(__dirname, 'src')
    }
  },
  test: {
    // Allow filesystem cleanup to finish under concurrent Windows CI workloads.
    ...(process.platform === 'win32' && process.env.CI ? { hookTimeout: 60000 } : {}),
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    restoreMocks: true
  }
})
