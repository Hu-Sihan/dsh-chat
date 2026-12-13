// DSH NEXT 2.0.24-next test fixture. The desktop app is neither started nor
// connected. React and CSS are read from its local distribution at test time.
import { createRequire } from 'node:module'
import { existsSync, readdirSync, openSync, closeSync, readSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const require = createRequire(import.meta.url)
const local = join(homedir(), 'AppData', 'Local')
const here = dirname(fileURLToPath(import.meta.url))

function engine() {
  if (process.env.DSH_PLAYWRIGHT) return require(process.env.DSH_PLAYWRIGHT)
  for (const name of ['playwright','playwright-core']) {
    try { return require(name) } catch {}
  }
  const cache = join(local,'npm-cache','_npx')
  if (existsSync(cache)) for (const id of readdirSync(cache)) {
    const path = join(cache,id,'node_modules','playwright-core')
    if (existsSync(join(path,'package.json'))) return require(path)
  }
  throw Error('Set DSH_PLAYWRIGHT to the local playwright-core directory')
}

function assets() {
  const path = process.env.DSH_ASAR || join(local,'Programs','DSH NEXT','resources','app.asar')
  const fd = openSync(path,'r')
  function read(n, offset) {
    const data = Buffer.alloc(n)
    if (readSync(fd,data,0,n,offset) !== n) throw Error('Incomplete DSH asset')
    return data
  }
  try {
    const header = read(16,0)
    const start = header.readUInt32LE(4) + 8
    const files = JSON.parse(read(header.readUInt32LE(12),16)).files.node_modules.files['@deepseek-ai'].files
    const itemText = item => read(item.size, start + Number(item.offset)).toString('utf8')
    const web = files['dsh-web-frontend'].files.dist.files.assets.files
    const index = itemText(web[Object.keys(web).find(k=> /^index-.*\.js$/.test(k))])
    // Only the React distribution is needed. Never run the desktop boot code.
    const begin = index.indexOf('function qa(e){return e&&e.__esModule')
    const end = index.indexOf('function gS(e){return e}',begin)
    if (begin < 0 || end < begin || !index.slice(begin,end).includes('react-dom.production.min.js'))
      throw Error('Unsupported DSH renderer. Expected DSH NEXT 2.0.24-next')
    const runtime = '(()=>{function Qu(e,t){return Object.assign(e,...t)}' +
      index.slice(begin,end) + ';window.__fixtureReact={react:rS,"react-dom":fS,"react-dom/client":mS,"react/jsx-runtime":aS}})()'
    const source = name => itemText(files['dsh-client-ui-'+name].files.lib.files['client.js'])
    const theme = source('theme')
    const conversation = source('conversation')
    const css = Array.from(theme.matchAll(/var (?:base|corner_shape|design_platform|focus|scrollbar|gradient_shadow_text)_css_default=\x60([^\x60]+)\x60/g),m=>m[1])
    const classes = {}
    for (const m of conversation.matchAll(/const css(?:\$\d+)?=\x60([^\x60]+)\x60;const tagId(?:\$\d+)?=\x60[^\x60]+\/(ConversationRoot|InputBar|HeroShell)\.module\.css\x60/g)) {
      css.push(m[1])
      const found = conversation.match(new RegExp('var '+m[2]+'_module_css_default=(\\{[^}]+\\})'))
      classes[m[2]] = JSON.parse(found[1].replaceAll('\x60','"'))
    }
    if (!classes.InputBar?.card || !classes.HeroShell?.root || !classes.ConversationRoot?.composerSeat)
      throw Error('Missing DSH composer styles')
    return { runtime, classes, css: css.join('\n').replaceAll('\\\\','\\') }
  } finally { closeSync(fd) }
}

export async function launch({ width=1280, height=800, recordVideo, plugin=resolve(here,'../../temp/legacy-client.js'), dark=false, reducedMotion='no-preference' }={}) {
  const { runtime, classes, css } = assets()
  const executablePath = process.env.DSH_CHROMIUM || [
    join(local,'ms-playwright','chromium_headless_shell-1234','chrome-headless-shell-win64','chrome-headless-shell.exe'),
    join(process.env.ProgramFiles || 'C:/Program Files','Google','Chrome','Application','chrome.exe'),
  ].find(p=>existsSync(p))
  const browser = await engine().chromium.launch({ headless:true, executablePath })
  try {
    const page = await browser.newPage({recordVideo,viewport:{width,height}, reducedMotion, colorScheme:dark?'dark':'light'})
    await page.route('**/*', route => route.abort())
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.setContent('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>')
    await page.addStyleTag({ content:css })
    await page.addStyleTag({ path:join(here,'fixture.css') })
    await page.addScriptTag({ content:runtime })
    await page.evaluate(({classes,dark})=>{
      window.__fixtureClasses=classes
      if(dark) document.body.setAttribute('data-ds-dark-theme','')
    }, {classes,dark})
    await page.addScriptTag({ path:join(here,'fixture.js') })
    if (plugin) await page.addScriptTag({ content:readFileSync(plugin, 'utf8') })
    if(errors.length) throw Error(errors.join('\n'))
    await page.evaluate(()=>window.fixture.mount())
    await page.waitForSelector('[data-composer-card]',{timeout:3000})
    if(errors.length) throw Error(errors.join('\n'))
    return {page,browser,errors,close:()=>browser.close()}
  } catch (err) {
    await browser.close()
    throw err
  }
}
