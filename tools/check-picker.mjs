// node tools/check-picker.mjs — fixture-only. Never fetch a game or contact GitHub.
import assert from 'node:assert/strict';
import {catalog, devBuildTime, downloads, resolveBuild} from '../channels.js';

const latest = {channel:'dev', version:'1.2.3.4', lifetimeBuild:42, id:'a'.repeat(20)};
const older = {...latest, version:'1.2.3.3', lifetimeBuild:41, id:'b'.repeat(20)};
const payload = {loader:'Web.loader.js', wasm:'Web.wasm', framework:'Web.framework.js', parts:['Web.data']};
const release = {...latest, downloadTag:'dev-1.2.3.4-42', downloadVersion:'1.2.3.4 #42'};
const links = extra => downloads({...release,...extra}, 'Bellworn-Dev').files.map(file=>file.href);
assert.deepEqual(links({downloads:['zip']}), [
    'https://github.com/cehinds/Bellworn-Dev/releases/download/dev-1.2.3.4-42/Project-Ashened-Tower-Web.zip'
]);
assert.match(links({downloadRepo:'Bellworn-Web', downloads:['installer']})[0], /cehinds\/Bellworn-Web\/.*Setup.exe$/);
for (const bad of [
    {downloadTag:'test-0.1.9.1-428'}, {downloadTag:'playtest-0.1.2'}, {downloadTag:'dev-1.2.3.4-41'},
    {downloadTag:'dev-1.2.3.3-42'}, {downloadTag:'../other'}, {downloadTag:'https://example.org/'},
    {downloadVersion:'1.2.3.4 #41'}, {downloadRepo:'Bellworn-Release'}, {downloadRepo:'../../other'},
    {downloadRepo:'Bellworn-Assets'}, {downloads:[]}, {downloads:'installer'}
]) assert.deepEqual(links(bad), [], JSON.stringify(bad));
const legacy = {channel:'release', version:'0.1.2.5', id:'c8f148d2fde538711de9'};
assert.equal(downloads(legacy,'Bellworn-Web').title, '0.1.2 · original playtest');
assert.equal(downloads(legacy,'Bellworn-Web').files.length,2);
assert.deepEqual(downloads({...legacy,id:latest.id},'Bellworn-Web').files,[]);

const copiedTest = {channel:'test', id:'e8d85116aa51b31ce6cc', version:'0.1.9.1', lifetimeBuild:428,
    downloadTag:'test-0.1.9.1-428', downloadVersion:'0.1.9.1 #428'};
assert.match(downloads(copiedTest,'Bellworn-Test').files[0].href, /cehinds\/Bellworn-Web\//);
assert.deepEqual(downloads({...copiedTest,id:older.id},'Bellworn-Test').files,[]);

const routes = new Map([
    ['/Bellworn-Dev/version.json', {...latest, ...payload}],
    ['/Bellworn-Dev/builds.json', {builds:[latest, older, {...latest,id:'../bad'}, {...older,channel:'test',id:'e'.repeat(20)}]}],
    ['dev/version.json', {...older, ...payload}],
    ['builds.json', {builds:[older]}]
]);
const portal = new URL('../',import.meta.url);
const dev = new URL('/Bellworn-Dev/',portal);
const preview = new URL('/Bellworn-Dev-Preview/',portal);
const requests = [];
globalThis.fetch = async (url, options) => {
    requests.push({url, options});
    const key = url.href.startsWith(preview.href) ? '/Bellworn-Dev-Preview/' + url.href.slice(preview.href.length)
        : url.href.startsWith(dev.href) ? '/Bellworn-Dev/' + url.href.slice(dev.href.length) : url.href.slice(portal.href.length);
    return {ok:routes.has(key), json:async () => routes.get(key)};
};
await assert.rejects(catalog('../other'), /Unknown channel/);
const builds = await catalog('dev');
assert.deepEqual(builds.map(b=>b.id),[latest.id,older.id]);
assert.equal((await resolveBuild(builds[0])).remote, true);
const key = '/Bellworn-Dev/builds/' + older.id + '/build.json';
for (const malformed of [
    {...older, loader:'//elsewhere/'}, {...older, framework:'../file'}, {...older, wasm:'other.js?q'},
    {...older, parts:['../file']}, {...older, lifetimeBuild:40}, {...older,channel:'test'}, latest
]) {
    routes.set(key,{...payload,...malformed});
    const result = await resolveBuild(builds[1]);
    assert.equal(result.remote,false);
    assert.equal(result.config.id,older.id);
    assert.deepEqual(result.files,[]);
}
routes.set(key,{...payload,...older});
assert.equal((await resolveBuild(builds[1])).remote, true);
// A distribution manifest can withdraw an installer still present in immutable build.json.
routes.set('/Bellworn-Dev/builds.json',{builds:[{...older, downloads:['zip']}]});
routes.set(key,{...payload,...older, downloads:['installer','zip'], downloadTag:'dev-1.2.3.3-41'});
const history = await resolveBuild((await catalog('dev'))[1]);
assert.equal(history.files.length,1);
assert.match(history.files[0].href,/Web.zip$/);
routes.set('/Bellworn-Dev/version.json', latest);
await assert.rejects(resolveBuild((await catalog('dev'))[0]),/unavailable/);
const temporary = {...latest, id:'f'.repeat(20), version:'1.2.3.5', lifetimeBuild:43, staged:'2026-12-30T17:10:33.720Z'};
const previewPointer = '/Bellworn-Dev-Preview/version.json';
routes.set(previewPointer,temporary);
routes.set('/Bellworn-Dev-Preview/builds.json',{builds:[temporary]});
routes.set('/Bellworn-Dev-Preview/builds/'+temporary.id+'/build.json',{...temporary,...payload});
routes.set('/Bellworn-Dev/version.json',{...latest,...payload});
const active = await catalog('dev');
assert.deepEqual(active.map(b=>b.id),[temporary.id,latest.id,older.id]);
assert.equal((await resolveBuild(active[0])).base.href,preview.href+'builds/'+temporary.id+'/');
const stamp = (await resolveBuild(active[0])).stamp;
assert.equal(stamp.dateTime,temporary.staged);
assert.equal(stamp.title,'2026-12-30 17:10:33 UTC');
assert.match(stamp.textContent,/^Build time · .*\d:\d\d.+/);
assert.equal((await resolveBuild(active[1])).stamp,null);
for (const staged of [null, undefined, '', 'today', '2026-02-30T00:00:00Z', '2026-05-05', '2026-12-30T17:10:33'])
    assert.equal(devBuildTime({...temporary, staged}),null);
for (const channel of ['test','release','main'])
    assert.equal(devBuildTime({...temporary, channel}),null);
assert.equal((await resolveBuild(active[1])).base.href,dev.href+'builds/'+latest.id+'/');
assert.deepEqual(downloads({...release,downloads:['zip'],downloadRepo:'Bellworn-Dev'},'Bellworn-Dev-Preview').files,[]);
routes.set('/Bellworn-Dev/version.json',{...temporary,...payload});
assert.equal((await resolveBuild((await catalog('dev'))[0])).base.href,dev.href+'builds/'+temporary.id+'/');
routes.set('/Bellworn-Dev/version.json',{...latest,...payload});
routes.delete(previewPointer);
assert.equal((await catalog('dev'))[0].id,latest.id);
routes.set(previewPointer,{...temporary,channel:'test'});
assert.equal((await catalog('dev'))[0].id,latest.id);
for (const {url,options} of requests) {
    assert.equal(options.cache,'no-store');
    assert(url.href.startsWith(dev.href) || url.href.startsWith(preview.href) || url.href.startsWith(portal.href));
}
for (const channel of ['test','release','main']) {
    requests.length = 0;
    routes.set(channel+'/version.json',{...older,channel});
    await catalog(channel);
    assert(!requests.some(({url})=>url.href.startsWith(preview.href)));
}
console.log('PASS picker identity, download restrictions, payload paths, catalog filtering and same-ID fallback');
