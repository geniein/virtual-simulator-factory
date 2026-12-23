import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'

test('web opens on SCADA and file preview stays in the offline editor',async()=>{
  const bundle=await build({entryPoints:['app.jsx'],bundle:true,platform:'node',format:'cjs',write:false,packages:'external'})
  const load=new Function('module','require','location',bundle.outputFiles[0].text)
  for(const protocol of ['http:','file:']){
    const mod={}
    load(mod,createRequire(import.meta.url),{protocol,hash:''})
    const html=renderToStaticMarkup(createElement(mod.exports.App))
    assert.doesNotMatch(html,/공장 모니터링/)
    if(protocol==='http:'){
      assert.match(html,/aria-pressed="true">SCADA/)
      assert.match(html,/배포 정보 수신 대기/)
      assert.match(html,/시나리오/)
    }else assert.match(html,/aria-pressed="true">Flow Editor/)
  }
})
