// Run with playwright-core available and CHROME_PATH set to a local Chromium executable.
// This muted test serves only local launcher files, small fixtures and a stub loader.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {gzipSync} = require('node:zlib');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const id = 'c'.repeat(20);
const site = 'https://localhost';
const pageUrl = site + '/Bellworn-Web/dev/?build=' + id + '&silent=1';
const remote = '/Bellworn-Dev/builds/' + id + '/';
const compressed = gzipSync('A small multipart fixture, including binary bytes \0');
const bytes = [compressed.subarray(0,9), compressed.subarray(9,22), compressed.subarray(22)];
const config = {
    id, channel:'dev', version:'1.2.3.4', lifetimeBuild:2000,
    loader:'Web.loader.js', wasm:'Web.wasm', framework:'Web.framework.js',
    data:'Web.data.unityweb', dataBytes:compressed.length,
    parts:bytes.map((_,i) => 'Web.data.unityweb.00'+i+'.bin'),
    partBytes:bytes.map(b => b.length),
    partSha256:bytes.map(b => createHash('sha256').update(b).digest('hex'))
};

function stub() {
    window.createUnityInstance = async (canvas, options, progress) => {
        window.starts = (window.starts || 0) + 1;
        const response = await fetch(options.dataUrl);
        const first = await response.arrayBuffer();
        const copy = await fetch(new Request(options.dataUrl));
        window.result = {
            url:options.dataUrl, encoding:response.headers.get('Content-Encoding'),
            size:response.headers.get('Content-Length'), control:options.cacheControl(options.dataUrl),
            bytes:[...new Uint8Array(first)],
            copy:[...new Uint8Array(await copy.arrayBuffer())],
            sameFetch:window.fetch===window.initialFetch
        };
        if (window.loaderFault) throw Error('Unrelated startup failure');
        progress(1);
    };
}

async function run(browser) {
    const context = await browser.newContext({viewport:{width:1280,height:720}, serviceWorkers:'block'});
    const page = await context.newPage();
    await page.addInitScript(() => {
        window.initialFetch = window.fetch;
        const revoke = URL.revokeObjectURL;
        window.revoked = [];
        URL.revokeObjectURL = function (value) {
            window.revoked.push(value);
            return revoke.call(URL,value);
        };
    });
    page.setDefaultTimeout(12000);
    let fault = 'offline', raw = 0;
    const attempts = [0,0,0], unexpected = [], errors = [], alerts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.type()==='error' && message.text().includes('Game data ')) alerts.push(message.text());
    });
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        const file = url.pathname;
        if (url.origin !== site) { unexpected.push(url.href); return route.abort(); }
        if (file==='/Bellworn-Dev/version.json') return route.fulfill({json:config});
        if (file==='/Bellworn-Dev-Preview/version.json'||file==='/Bellworn-Dev-Preview/builds.json')
            return route.fulfill({status:404,body:''});
        if (file==='/Bellworn-Dev/builds.json') return route.fulfill({json:{builds:[]}});
        if (file===remote+config.loader)
            return route.fulfill({contentType:'text/javascript', body:'('+stub.toString()+')()'});
        if (file===remote+config.data) {
            raw++;
            return route.fulfill({status:404, contentType:'text/html', body:'<html>404</html>'});
        }
        const i = config.parts.findIndex(name => file===remote+name);
        if (i!==-1) {
            attempts[i]++;
            if (i===1 && fault==='offline') return route.abort('connectionreset');
            const body = Buffer.from(bytes[i]);
            if (i===1 && fault==='corrupt') body[0] ^= 1;
            return route.fulfill({body});
        }
        if (/^\/Bellworn-Web\/(dev\/|dev\/version\.json|builds\.json|channels\.js|gate\.js|player\.js|theme\.css|gate\.png|Cinzel\.ttf)$/.test(file))
            return route.fulfill({path:path.join(root,file.slice('/Bellworn-Web/'.length),file.endsWith('/')?'index.html':'')});
        unexpected.push(url.href);
        return route.abort();
    });
    await page.goto(pageUrl);
    for (const failure of ['offline','corrupt']) {
        // Dev reopens up to three times during a deployment before it offers a manual retry.
        await page.locator('#retry').waitFor({timeout:60000});
        const starts = await page.evaluate(() => window.starts || 0);
        console.log(failure, {attempts, raw, starts});
        assert.equal(starts,0);
        assert.deepEqual(attempts,failure==='offline'?[4,12,0]:[1,3,0]);
        assert.equal(raw,0);
        assert.equal(alerts.length,1);
        assert.deepEqual(errors,[]);
        assert.equal(await page.locator('[role=status]:visible').count(),1);
        const message = await page.locator('[role=status]').textContent();
        assert.match(message,/Game data 2 of 3 failed/);
        if (failure==='corrupt') assert.match(message,/checksum mismatch/);
        assert(await page.evaluate(() => window.fetch===window.initialFetch));
        fault = failure==='offline' ? 'corrupt' : null;
        attempts.fill(0);
        alerts.length = 0;
        await Promise.all([page.waitForEvent('framenavigated'), page.locator('#retry').click()]);
    }
    await page.locator('#load').waitFor({state:'hidden'});
    const result = await page.evaluate(() => window.result);
    assert.equal(await page.evaluate(() => window.starts),1);
    assert.equal(page.url(),pageUrl);
    assert.deepEqual(attempts,[1,1,1]);
    assert.equal(raw,0);
    assert.equal(alerts.length,0);
    assert.deepEqual(result.bytes,[...compressed]);
    assert.deepEqual(result.copy,[...compressed]);
    assert.equal(result.encoding,null);
    assert.equal(result.size,String(compressed.length));
    assert.equal(result.control,'no-store');
    assert.equal(result.sameFetch,true);
    assert.match(result.url,/^blob:/);
    assert(await page.evaluate(() => window.revoked.includes(window.result.url)));
    assert(await page.evaluate(() => document.activeElement.id==='game' && document.elementFromPoint(1215,698).id==='game'));
    assert(!await page.locator('#build-pick').isVisible());
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS failed and corrupt part 2 each stopped before startup, one error and no raw GET. Retry preserved compressed bytes twice, silent pin, native fetch, focus and Items hit point.');
    await page.addInitScript(() => { window.loaderFault = true; });
    await page.reload();
    await page.locator('#retry').waitFor();
    assert.match(await page.locator('[role=status]').textContent(),/Unrelated startup failure/);
    assert(await page.evaluate(() => window.revoked.includes(window.result.url)));
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
    console.log('PASS unrelated startup failure remained visible, Blob URL revoked after success and failure.');
    await context.close();
}

(async () => {
    const browser = await chromium.launch({executablePath:process.env.CHROME_PATH, headless:true, args:['--mute-audio','--disable-background-networking']});
    try { await run(browser); } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode=1;});
