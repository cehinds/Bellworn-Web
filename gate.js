// Progressive launcher background. Only the existing public gate is approved.
const sha = 'ed7306b28a9471250ec12fa30385f61f6216931db481f94d50d2d10e5ad0a4aa';
const size = 2797461;
const path = 'objects/' + sha + '.png';
const root = new URL('/Bellworn-Assets/', location.origin);
const object = new URL(path, root);
const html = document.documentElement;

async function showGate() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const get = async (url, cache) => {
        const response = await fetch(url, {cache, mode:'same-origin', redirect:'error', signal:controller.signal});
        if (!response.ok) throw Error();
        return response;
    };
    try {
        // Legacy player pages only reuse the launcher's verified copy. They
        // never need to contact the shared catalog or load an optional bundle.
        const portal = !html.dataset.channel;
        if (portal) {
            const response = await get(new URL('catalog.json', root), 'no-store');
            const catalog = await response.json();
            const gate = catalog.schema === 1 && Array.isArray(catalog.assets) &&
                catalog.assets.find(asset => asset?.id === 'portal.gate');
            if (!gate || gate.path !== path || gate.sha256 !== sha || gate.bytes !== size || gate.type !== 'image/png')
                throw Error();
        }
        let cache, cached;
        try {
            cache = await caches.open('bellworn-portal-images');
            cached = await cache.match(object);
        } catch {} // Private browsing may prohibit persistent storage.
        if (!cached && !portal) throw Error();
        const response = cached || await get(object, 'force-cache');
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength !== size) throw Error();
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        if (Array.from(hash, n => n.toString(16).padStart(2,'0')).join('') !== sha) throw Error();
        const image = new Blob([bytes], {type:'image/png'});
        html.style.setProperty('--gate', 'url("' + URL.createObjectURL(image) + '")');
        if (!cached && cache) cache.put(object, new Response(image)).catch(() => {});
    } catch {
        // The stylesheet resolves gate.png relative to the portal on every page.
        html.style.removeProperty('--gate');
    } finally {
        clearTimeout(timeout);
    }
}

showGate();
