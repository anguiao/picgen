import { defineConfig } from '@playwright/test'

export default defineConfig({
  testMatch: '**/*.browser.spec.ts',
  use: { browserName: 'chromium' },
})
