// node tools/check-picker.mjs — fixture-only. Never fetch a game or contact GitHub.
import assert from 'node:assert/strict';
import {catalog, downloads, resolveBuild} from '../channels.js';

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
const next = new URL('/Bellworn-Dev2/',portal);
const requests = [];
globalThis.fetch = async (url, options) => {
    requests.push({url, options});
    const key = url.href.startsWith(next.href) ? '/Bellworn-Dev2/' + url.href.slice(next.href.length) : url.href.startsWith(dev.href)
        ? '/Bellworn-Dev/' + url.href.slice(dev.href.length) : url.href.slice(portal.href.length);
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
// A newer build on the second dev site leads. The builds of the first stay in the list and load from there.
const newer = {...latest, version:'1.2.3.5', lifetimeBuild:43, id:'c'.repeat(20)};
routes.set('/Bellworn-Dev/version.json', {...latest, ...payload});
routes.set('/Bellworn-Dev2/version.json', {...newer, ...payload});
routes.set('/Bellworn-Dev2/builds.json', {builds:[newer]});
const both = await catalog('dev');
assert.deepEqual(both.map(b=>b.id),[newer.id,latest.id,older.id]);
assert.equal(both.filter(b=>b.latest).length,1);
assert.equal((await resolveBuild(both[0])).base.pathname,next.pathname+'builds/'+newer.id+'/');
assert.equal((await resolveBuild(both[1])).base.pathname,dev.pathname+'builds/'+latest.id+'/');
assert.equal(downloads({...newer, downloadTag:'dev-1.2.3.5-43-cccccccccc', downloads:['installer']},'Bellworn-Dev2').files.length,1);
for (const {url,options} of requests) {
    assert.equal(options.cache,'no-store');
    assert([next,dev,portal].some(home => url.href.startsWith(home.href)));
}
console.log('PASS picker identity, download restrictions, payload paths, catalog filtering and same-ID fallback');
