import {catalog, choose, label, resolveBuild, selected} from './channels.js';

// Everything under builds/<id>/ is content-addressed: stage.mjs derives the id from
// the bytes and never overwrites a payload. Unity may serve those files from its
// browser cache without revalidating. Mutable pointers (version.json, builds.json,
// build.json) and anything else stay uncached.
export function cacheFor(address, base) {
    return String(address).startsWith(String(base))?'immutable':'no-store';
}

// The Unity loader continues to its decoder after a rejected data fetch. Verify
// every split part before calling createUnityInstance so it never sees a partial file.
// The original Unity export still owns the build ID. A packed transfer
// changes only Deflate boundaries. The publisher verifies identical decoded
// bytes, and the browser verifies every fragment before the loader starts.
function transfer(config, base) {
    const t = config.transport;
    if (t === undefined) return {...config, sharing:false};
    const hash = h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);
    const devSite = base.pathname.startsWith('/Bellworn-Dev-Preview/') ? 'Bellworn-Dev-Preview' : 'Bellworn-Dev';
    const site = config.channel === 'dev' ? devSite : config.channel === 'test' ? 'Bellworn-Test' : '';
    if (!site || base.origin !== location.origin || base.pathname !== '/' + site + '/builds/' + config.id + '/' ||
        t?.format !== 'unity-gzip-v1' || t.id !== config.id || !hash(t.rawSha256) ||
        (t.archiveCommit !== undefined && (config.channel !== 'dev' ||
            typeof t.archiveCommit !== 'string' || !/^[0-9a-f]{40}$/.test(t.archiveCommit))) ||
        !Array.isArray(t.parts) || t.parts.length < 2 || t.parts.length > 256 ||
        !t.parts.every(p => hash(p?.sha256) && Number.isSafeInteger(p.bytes) &&
            p.bytes > 0 && p.bytes <= 24 * 1024 * 1024 && typeof p.shared === 'boolean') ||
        t.dataBytes !== t.parts.reduce((n, p) => n + p.bytes, 0) || t.dataBytes > 1024 ** 3)
        throw Error('Invalid game data manifest.');
    // Archive only verified data. Loader, code, StreamingAssets and saves stay on Pages.
    const objects = t.archiveCommit
        ? 'https://raw.githubusercontent.com/cehinds/' + site + '/' + t.archiveCommit + '/objects/'
        : '/' + site + '/objects/';
    return {
        dataBytes:t.dataBytes,
        parts:t.parts.map(p => objects + p.sha256 + '.bin'),
        partBytes:t.parts.map(p => p.bytes),
        partSha256:t.parts.map(p => p.sha256),
        sharedUrls:t.parts.map(p => p.shared ? '/Bellworn-Assets/objects/' + p.sha256 + '.bin' : null),
        sharing:true
    };
}

async function readBody(response, expectedBytes, onBytes) {
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) throw Error('incomplete download');
    if (!response.body?.getReader) {
        const part = await response.blob();
        if (part.size !== expectedBytes) throw Error('incomplete download');
        onBytes(part.size);
        return new Uint8Array(await part.arrayBuffer());
    }
    const reader = response.body.getReader();
    const bytes = new Uint8Array(expectedBytes);
    let loaded = 0;
    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (loaded + value.byteLength > expectedBytes) {
                await reader.cancel().catch(() => {});
                throw Error('incomplete download');
            }
            bytes.set(value, loaded);
            loaded += value.byteLength;
            onBytes(loaded);
        }
    } finally {
        reader.releaseLock();
    }
    if (loaded !== expectedBytes) throw Error('incomplete download');
    return bytes;
}

async function readPart(config, url, index, onBytes) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const controller = new AbortController();
        const shared = config.sharing === true && Array.isArray(config.sharedUrls) && config.sharedUrls[index];
        const timeout = setTimeout(() => controller.abort(), shared ? 12000 : 60000);
        try {
            onBytes(0);
            const response = await fetch(url(shared || config.parts[index]), {
                cache:attempt ? 'reload' : 'force-cache', signal:controller.signal, redirect:'error'
            });
            if (!response.ok) throw Error('HTTP ' + response.status);
            const bytes = await readBody(response, config.partBytes[index], onBytes);
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
            if (hash !== config.partSha256[index]) throw Error('checksum mismatch');
            return new Blob([bytes], {type:'application/octet-stream'});
        } catch (error) {
            // Every shared part also lives on this channel. Stop trying the
            // shared site after one failure, retaining this build and save path.
            if (shared) { config.sharing = false; continue; }
            if (attempt === 2) {
                throw Error('Game data ' + (index + 1) + ' of ' + config.parts.length + ' failed (' + error.message + ').');
            }
        } finally {
            clearTimeout(timeout);
        }
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
}

async function verifiedData(config, url, onProgress) {
    // Keep browser-backed Blobs, with only one part at a time in JS for hashing.
    // No decompression or Content-Encoding. Unity handles the original bytes.
    const parts = [];
    const total = config.dataBytes || config.partBytes.reduce((n, b) => n + b, 0) || config.parts.length;
    let doneBytes = 0;
    for (let i = 0; i < config.parts.length; i++) {
        const expected = config.partBytes[i];
        parts.push(await readPart(config, url, i, loaded => {
            onProgress(Math.min(1, (doneBytes + loaded) / total));
        }));
        doneBytes += expected;
        onProgress(Math.min(1, doneBytes / total));
    }
    const data = new Blob(parts, {type:'application/octet-stream'});
    if (config.dataBytes != null && data.size !== config.dataBytes) throw Error('Game data size mismatch.');
    return data;
}

const canvas=document.querySelector('#game'), loader=document.querySelector('#load');
const status=document.querySelector('[role=status]'), progress=document.querySelector('progress');
const retry=document.querySelector('#retry');
let failed=false, dataObjectUrl;
// Both startup signals dismiss the entire loading layer, including its build selector.
function ready() {
    if (failed || loader.hidden) return;
    loader.hidden = true;
    canvas.focus();
}
function fail(error){
    if(failed)return;
    failed=true;
    console.error(error);
    loader.hidden=false;
    status.hidden=false;
    status.textContent='Could not start the game. '+error.message;
    retry.hidden=false;
    progress.hidden=true;
}
canvas.addEventListener('contextmenu',event=>event.preventDefault());
canvas.addEventListener('pointerdown',event=>{
    canvas.focus();
    if(event.button===0)canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('dragstart',event=>event.preventDefault());
const channel = document.documentElement.dataset.channel;
const picker = document.querySelector('#build');
const shown = document.querySelector('#shown-version');
const page = new URL(location.href);
if (page.searchParams.get('silent') === '1') document.querySelector('#back').href = '../?silent=1';
shown.textContent = 'Checking version…';
picker.replaceChildren(new Option('Checking versions…'));

async function pickBuild() {
    const embedded = JSON.parse(document.querySelector('#fallback').textContent);
    const builds = await catalog(channel, {...embedded, channel});
    if (!builds.length) throw Error('The list of builds is unavailable.');
    const asked = page.searchParams.get('build');
    const chosen = asked === null ? selected(builds) : builds.find(item => item.id === asked);
    picker.replaceChildren(...builds.map(item => new Option(label(item), item.id, false, item === chosen)));
    picker.disabled = builds.length === 1 && !!chosen;
    picker.onchange = () => {
        const next = builds.find(item => item.id === picker.value);
        if (!next) return;
        choose(next, builds[0]);
        if (channel !== 'dev' && channel !== 'test' && next.latest) page.searchParams.delete('build');
        else page.searchParams.set('build', next.id);
        location.replace(page.href);
    };
    if (!chosen) {
        const missing = new Option('Unavailable build', '', false, true);
        missing.disabled = true;
        picker.prepend(missing);
        picker.value = '';
        shown.textContent = 'Unavailable build';
        throw Error('This build is not listed. Choose another version or try again.');
    }
    shown.textContent = label(chosen);
    return {chosen, latest:builds[0]};
}

function showFiles({title, files}) {
    const links = document.querySelector('.dev-links');
    links.hidden = !files.length;
    links.replaceChildren(title, ...files.map(file => {
        const link = document.createElement('a');
        link.textContent = file.label;
        link.href = file.href;
        return link;
    }));
}

function installLoader({base, config, title, files}) {
    showFiles({title, files});
    return new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.onload = resolve;
        tag.onerror = () => reject(Error('The Unity loader was unavailable.'));
        tag.src = new URL(config.loader, base).href;
        document.head.append(tag);
    });
}

async function loadSelection() {
    const {chosen, latest} = await pickBuild();
    let resolved = await resolveBuild(chosen);
    if (channel === 'dev' && resolved.stamp) {
        const line = document.createElement('small');
        line.append(Object.assign(document.createElement('time'), resolved.stamp));
        shown.parentElement.after(line);
    }
    if (resolved.archived) {
        showFiles(resolved);
        status.textContent = 'This build is available as a download. Choose another build to play here.';
        status.hidden = false;
        progress.hidden = retry.hidden = true;
        return;
    }
    if (page.searchParams.has('build')) choose(chosen, latest);
    if (!window.WebGL2RenderingContext) throw Error('WebGL 2 is unavailable in this browser.');
    try {
        await installLoader(resolved);
    } catch (error) {
        if (!resolved.remote || chosen.candidates.length < 2) throw error;
        resolved = await resolveBuild(chosen, true);
        await installLoader(resolved);
    }
    const {base, config} = resolved;
    const url = file => new URL(file, base).href;
    const dataTransfer = transfer(config, base);
    const downloadShare = dataTransfer.parts.length > 1 ? 0.65 : 0;
    let bestProgress = 0;
    const setProgress = value => {
        if (failed || !Number.isFinite(value)) return;
        bestProgress = Math.max(bestProgress, Math.min(1, value));
        progress.value = bestProgress;
    };
    if (downloadShare) {
        const data = await verifiedData(dataTransfer, url, value => setProgress(downloadShare * value));
        dataObjectUrl = URL.createObjectURL(data);
    }
    const dataUrl = dataObjectUrl || url(config.data || config.parts[0]);
    await createUnityInstance(canvas,{
        autoSyncPersistentDataPath:true,
        dataUrl,frameworkUrl:url(config.framework),codeUrl:url(config.wasm),
        streamingAssetsUrl:url('StreamingAssets'),productName:'Project Ashened Tower',
        companyName:'Bellworn',productVersion:config.version,
        cacheControl:address=>cacheFor(address,base),
        devicePixelRatio:Math.min(window.devicePixelRatio,1.5),
        showBanner:(msg,kind)=>{if(kind==='error')fail(Error(msg));else console.warn(msg);},
        print:msg=>{
            console.log(msg);
            if (String(msg).includes('Bellworn ready')) ready();
        }
    },value=>{
        setProgress(downloadShare + (1 - downloadShare) * value);
    });
    ready();
}

// While the site changes to a newer build, a page opened just before asks for game
// data that has moved. Opening the page again finds it, so do that for the player.
const reopenKey = 'bellworn-reopened', reopenWaits = [1000, 8000, 20000], reopenForgotten = 5 * 60000;
function reopen(error) {
    if (channel !== 'dev' || !/^Game data .* failed \(/.test(error.message)) return false;
    try {
        const last = JSON.parse(sessionStorage.getItem(reopenKey) || '{}');
        const tries = Date.now() - last.at < reopenForgotten ? last.tries : 0;
        if (tries >= reopenWaits.length) return false;
        sessionStorage.setItem(reopenKey, JSON.stringify({at:Date.now(), tries:tries + 1}));
        console.warn(error);
        shown.textContent = 'A newer build is arriving…';
        setTimeout(() => location.reload(), reopenWaits[tries]);
        return true;
    } catch { return false; }
}

try { await loadSelection(); }
catch(e) { if (!reopen(e)) fail(e); }
finally {
    if (dataObjectUrl) URL.revokeObjectURL(dataObjectUrl);
}
