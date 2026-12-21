import {build} from 'esbuild'
import {readFileSync,writeFileSync} from 'node:fs'
const js=await build({entryPoints:['app.jsx'],bundle:true,minify:true,write:false})
writeFileSync('index.html',`<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VSF | 의장 공장 모니터</title><style>${readFileSync('style.css')}</style>
<div id="root"></div><script>${js.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></html>`)
