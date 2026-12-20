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
async function readPart(config, url, index) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        try {
            const response = await fetch(url(config.parts[index]), {
                cache:attempt ? 'reload' : 'force-cache', signal:controller.signal
            });
            if (!response.ok) throw Error('HTTP ' + response.status);
            const part = await response.blob();
            if (part.size !== config.partBytes[index]) throw Error('incomplete download');
            const digest = await crypto.subtle.digest('SHA-256', await part.arrayBuffer());
            const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
            if (hash !== config.partSha256[index]) throw Error('checksum mismatch');
            return part;
        } catch (error) {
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
    for (let i = 0; i < config.parts.length; i++) {
        parts.push(await readPart(config, url, i));
        onProgress(parts.length / config.parts.length);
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
        if (next.latest) page.searchParams.delete('build');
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

function installLoader({base, config, title, files}) {
    const links = document.querySelector('.dev-links');
    links.hidden = !files.length;
    links.replaceChildren(title, ...files.map(file => {
        const link = document.createElement('a');
        link.textContent = file.label;
        link.href = file.href;
        return link;
    }));
    return new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.onload = resolve;
        tag.onerror = () => reject(Error('The Unity loader was unavailable.'));
        tag.src = new URL(config.loader, base).href;
        document.head.append(tag);
    });
}

try {
    const {chosen, latest} = await pickBuild();
    let resolved = await resolveBuild(chosen);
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
    const downloadShare = config.parts.length > 1 ? 0.65 : 0;
    if (downloadShare) {
        const data = await verifiedData(config, url, value => { progress.value = downloadShare * value; });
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
        if(failed)return;
        progress.value = downloadShare + (1 - downloadShare) * value;
    });
    ready();
} catch(e) {fail(e);}
finally {
    if (dataObjectUrl) URL.revokeObjectURL(dataObjectUrl);
}
