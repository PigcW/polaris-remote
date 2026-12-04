import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcHtmlPath = path.resolve(__dirname, '../../../server/secondScreenClient.html')
const outTsPath = path.resolve(__dirname, '../src/secondScreenHtml.ts')

const html = fs.readFileSync(srcHtmlPath, 'utf8')
const banner = [
  '// Auto-generated from server/secondScreenClient.html by scripts/sync-second-screen.mjs',
  '// Do not edit directly; run `npm run sync:html` to refresh.',
  '',
].join('\n')

fs.writeFileSync(outTsPath, `${banner}export const SECOND_SCREEN_HTML: string = ${JSON.stringify(html)}\n`, 'utf8')
console.log(`Synced ${srcHtmlPath} -> ${outTsPath} (${Buffer.byteLength(html, 'utf8')} bytes)`)
