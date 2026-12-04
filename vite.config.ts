import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const commercialCapsulePath = path.resolve(__dirname, 'private/commercial/AccountCapsule.tsx')
const communityCapsulePath = path.resolve(__dirname, 'src/components/layout/CommunityEditionBadge.tsx')

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@commercial/account-capsule': fs.existsSync(commercialCapsulePath)
        ? commercialCapsulePath
        : communityCapsulePath,
    },
  },
  server: {
    watch: {
      ignored: ['**/aoci*.txt', '**/.aoci/**'],
    },
  },
})
