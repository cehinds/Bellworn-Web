// node tools/check-packed.cjs [launcher-root]   (playwright-core and CHROME_PATH)
// Offline. Route every request, serve only local UI files and tiny fixtures, never run Unity.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {gzipSync, gunzipSync} = require('node:zlib');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const origin = 'https://localhost';
const id = 'cad1beef002a55ee0077';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = Buffer.concat([Buffer.from('UnityWebData1.0\0'), Buffer.from('a small offline fixture\0'.repeat(32))]);
// Preserve the exported gzip filename/comment convention. Split one stream, not four gzip files.
function pack(level) {
    const buf = gzipSync(raw, {level});
    buf[3] = 0x18;
    return Buffer.concat([buf.subarray(0,10), Buffer.from('webgl.data\0UnityWeb Compressed Content (gzip)\0'), buf.subarray(10)]);
}
const classic = pack(0), packed = pack(5);
assert.deepEqual(gunzipSync(packed),raw);
assert.deepEqual(gunzipSync(classic),raw);
assert.notEqual(classic.length,packed.length);
const chunks = [packed.subarray(0,13), packed.subarray(13,39), packed.subarray(39,71), packed.subarray(71)];
const pieces = chunks.map((buf,i)=>({sha256:sha(buf), bytes:buf.length, shared:i===1||i===3}));
assert.equal(new Set(pieces.map(p=>p.sha256)).size,4);
const limit = 24*1024*1024;
function fixture(channel) {
    const old = [classic.subarray(0,10), classic.subarray(10)];
    return {channel, id, version:'0.1.9.102', lifetimeBuild:529, loader:'stub.js', framework:'stub.framework.js',
        wasm:'stub.wasm', data:'Web.data.unityweb', dataBytes:classic.length,
        parts:['classic.0.bin','classic.1.bin'], partBytes:old.map(b=>b.length), partSha256:old.map(sha),
        transport:{format:'unity-gzip-v1', id, rawSha256:sha(raw), dataBytes:packed.length, parts:structuredClone(pieces)}};
}

function loaderStub() {
    window.createUnityInstance = async (_, options, progress) => {
        window.starts++;
        const r = await fetch(options.dataUrl);
        const copy = await fetch(new Request(options.dataUrl));
        window.mount = {
            url:options.dataUrl, sync:options.autoSyncPersistentDataPath, cache:options.cacheControl(options.dataUrl),
            bytes:[...new Uint8Array(await r.arrayBuffer())], second:[...new Uint8Array(await copy.arrayBuffer())],
            encoding:r.headers.get('Content-Encoding'), framework:options.frameworkUrl, assets:options.streamingAssetsUrl
        };
        progress(1);
    };
}

const malformed = {
    'wrong format': t=>{ t.format='unity-gzip-v2'; },
    'different content ID': t=>{ t.id='f'.repeat(20); },
    'bad raw hash': t=>{ t.rawSha256='A'.repeat(64); },
    'short part hash': t=>{ t.parts[1].sha256='a'.repeat(63); },
    'uppercase part hash': t=>{ t.parts[1].sha256='A'.repeat(64); },
    'relative path as hash': t=>{ t.parts[3].sha256='../'+'f'.repeat(61); },
    'URL as hash': t=>{ t.parts[3].sha256='https://invalid.invalid/asset.bin'; },
    'non-boolean share flag': t=>{ t.parts[0].shared=1; },
    'missing part': t=>{ t.parts[1]=null; },
    'single part': t=>{ t.parts=[t.parts[0]]; t.dataBytes=t.parts[0].bytes; },
    '257 parts': t=>{ t.parts=Array(257).fill(t.parts[0]); t.dataBytes=257*t.parts[0].bytes; },
    'zero bytes': t=>{ t.dataBytes-=t.parts[1].bytes; t.parts[1].bytes=0; },
    'fractional bytes': t=>{ t.dataBytes+=0.5; t.parts[1].bytes+=0.5; },
    'over 24 MiB': t=>{ t.dataBytes+=limit+1-t.parts[1].bytes; t.parts[1].bytes=limit+1; },
    'over 1 GiB': t=>{ t.parts=Array(43).fill({...t.parts[0],bytes:limit}); t.dataBytes=43*limit; },
    'archive branch': t=>{ t.archiveCommit='main'; },
    'archive path': t=>{ t.archiveCommit='../'.repeat(12)+'abcd'; },
    'archive type': t=>{ t.archiveCommit=['a'.repeat(40)]; },
    'wrong total': t=>{ t.dataBytes++; }
};

async function run(browser,channel,preview=false) {
    const site = preview?'Bellworn-Dev-Preview':channel==='dev'?'Bellworn-Dev':'Bellworn-Test';
    const otherDev = preview?'Bellworn-Dev':'Bellworn-Dev-Preview';
    const base = '/'+site+'/builds/'+id+'/';
    const pagePath = '/Bellworn-Web/'+channel+'/';
    const href = origin+pagePath+'?build='+id+'&silent=1';
    const ctx = await browser.newContext({serviceWorkers:'block',acceptDownloads:false,viewport:{width:1280,height:720}});
    try {
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errors=[], unexpected=[];
        let requests=[], config, fault, local=false;
        page.on('pageerror',e=>errors.push(e.message));
        await page.addInitScript(()=>{
            window.starts=0;
            window.nativeFetch=window.fetch;
            window.revoked=[];
            const revoke=URL.revokeObjectURL.bind(URL);
            URL.revokeObjectURL=value=>{ window.revoked.push(value); revoke(value); };
        });
        const exact = new Map();
        for (const [i,p] of pieces.entries()) {
            exact.set('/'+site+'/objects/'+p.sha256+'.bin','C'+i);
            if (p.shared) exact.set('/Bellworn-Assets/objects/'+p.sha256+'.bin','S'+i);
        }
        const files = new Map(['channels.js','player.js','theme.css','Cinzel.ttf','gate.js','gate.png']
            .map(name=>['/Bellworn-Web/'+name,name]));
        files.set(pagePath,channel+'/index.html');
        await ctx.route('**/*',async route=>{
            const req=route.request(), u=new URL(req.url()), f=u.pathname;
            const reject=()=>{ unexpected.push(u.href); return route.abort('blockedbyclient'); };
            const archive='https://raw.githubusercontent.com/cehinds/'+site+'/'+'a'.repeat(40)+'/objects/';
            if(channel==='dev' && fault==='archived' && req.method()==='GET' && u.href.startsWith(archive)){
                const i=pieces.findIndex(p=>u.href===archive+p.sha256+'.bin');
                if(i<0)return reject();
                requests.push('A'+i);
                return route.fulfill({body:chunks[i],headers:{'access-control-allow-origin':'*'}});
            }
            if(u.origin!==origin || req.method()!=='GET' || (u.search && u.href!==href))return reject();
            if(files.has(f))return route.fulfill({path:path.join(root,files.get(f))});
            if(channel==='dev'&&(f==='/'+otherDev+'/version.json'||f==='/'+otherDev+'/builds.json'))
                return route.fulfill({status:404,body:''});
            if(f==='/'+site+'/version.json')return route.fulfill({json:local?{}:config});
            if(f===pagePath+'version.json')return route.fulfill({json:local?config:{}});
            if(f==='/'+site+'/builds.json'||f==='/Bellworn-Web/builds.json')return route.fulfill({json:{builds:[]}});
            const prefix=local?'/Bellworn-Web/builds/'+id+'/':base;
            if(f===prefix+config.loader)return route.fulfill({contentType:'text/javascript',body:'('+loaderStub.toString()+')()'});
            const key=exact.get(f);
            if(!key)return reject(); // includes classic files, other channels and unexpected redirects
            requests.push(key);
            const body=Buffer.from(chunks[Number(key[1])]);
            if(key==='S1'){
                if(fault==='offline'||fault==='transient')return route.abort('connectionreset');
                if(fault==='short')return route.fulfill({body:body.subarray(1)});
                if(fault==='redirect')return route.fulfill({status:302,headers:{location:'/redirect-must-not-run'}});
                if(fault==='corrupt'||fault==='both')body[0]^=1;
            }
            if(key==='C1'&&(fault==='both'||(fault==='transient'&&requests.filter(k=>k==='C1').length===1)))body[0]^=1;
            if(key==='C2'&&fault==='private-short')return route.fulfill({body:body.subarray(1)});
            return route.fulfill({body,contentType:'application/octet-stream'});
        });
        async function check(name,mode,expected,failure,mutate,click=false){
            config=fixture(channel);
            if(mutate)mutate(config.transport);
            fault=mode;
            requests=[];
            if(click)await Promise.all([page.waitForEvent('framenavigated'),page.locator('#retry').click()]);
            else await page.goto(href,{waitUntil:'domcontentloaded'});
            // The first exhausted part on Dev causes three fresh page loads before the retry button.
            const reopens=channel==='dev' && mode==='both';
            if (reopens) await page.locator('#retry').waitFor({timeout:60000});
            else await page.waitForFunction(()=>document.querySelector('#load').hidden||!document.querySelector('#retry').hidden);
            assert.equal(page.url(),href,name);
            assert.deepEqual(unexpected,[],name+' unexpected route');
            assert.deepEqual(errors,[],name+' page error');
            const state=await page.evaluate(()=>({starts, mount:window.mount, revoked, native:fetch===nativeFetch}));
            assert.equal(state.native,true,name);
            assert.deepEqual(requests,reopens?Array(4).fill(expected).flat():expected,name+' request order');
            if(failure){
                assert.equal(state.starts,0,name+' must not mount');
                assert.equal(await page.locator('#retry').isVisible(),true,name);
                assert.match(await page.locator('[role=status]:visible').innerText(),failure,name);
                assert.equal(state.mount,undefined,name);
            }else{
                assert.equal(state.starts,1,name);
                const m=state.mount;
                assert.deepEqual(m.bytes,[...packed],name);
                assert.deepEqual(m.second,m.bytes,name);
                assert.equal(m.encoding,null);
                assert.equal(m.sync,true);
                assert.equal(m.cache,'no-store');
                assert.match(m.url,/^blob:/);
                assert(state.revoked.includes(m.url));
                assert.equal(m.framework,origin+base+config.framework);
                assert.equal(m.assets,origin+base+'StreamingAssets');
                assert(await page.locator('#load').isHidden());
            }
            console.log('PASS',site,name,requests.join(' ')||'no pieces','starts='+state.starts);
        }
        const hit=['C0','S1','C2','S3'],fallback=['C0','S1','C1','C2','C3'];
        await check('shared hit','hit',hit);
        for(const mode of ['offline','corrupt','short','redirect'])await check('shared '+mode,mode,fallback);
        await check('one bad channel attempt after offline','transient',['C0','S1','C1','C1','C2','C3']);
        await check('both corrupt','both',['C0','S1','C1','C1'],/Game data 2 of 4 failed.*checksum mismatch/);
        await check('Retry after repair','hit',hit,null,null,true);
        const pin=t=>{ t.archiveCommit='a'.repeat(40); };
        if(channel==='test')await check('no Test archive','invalid',[],/Invalid game data manifest/,pin);
        if(channel==='dev'){
            await check('pinned Dev data','archived',['A0','S1','A2','S3'],null,pin);
            await check('private part truncated','private-short',['C0','S1','C2','C2','C2'],/Game data 3 of 4 failed.*incomplete download/);
            for(const [name,mutate] of Object.entries(malformed))
                await check(name,'invalid',[],/Invalid game data manifest/,mutate);
            local=true;
            await check('packed descriptor on legacy Web base','invalid',[],/Invalid game data manifest/);
        }
    } finally {await ctx.close();}
}
(async()=>{
    const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,
        args:['--mute-audio','--disable-background-networking','--disable-component-update']});
    try {
        console.log('Chromium',browser.version(),'player.js',sha(fs.readFileSync(path.join(root,'player.js'))));
        console.log('C = channel, S = shared, indexes zero based. Raw',raw.length,'classic',classic.length,'packed',packed.length);
        for(const channel of ['dev','test'])await run(browser,channel);
        await run(browser,'dev',true);
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
