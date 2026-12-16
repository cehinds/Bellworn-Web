// Validates builds.json against hosted build folders and channel version.json files.
// Usage: node tools/check-builds.mjs   (exit 1 on any problem)
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync} from 'node:fs';

const CHANNELS = ['dev', 'test', 'release', 'main'];
const errors = [];
const fail = m => errors.push(m);
const read = p => JSON.parse(readFileSync(p, 'utf8'));

// Use git's index when available so a sparse CI checkout (no payloads on disk) still sees every file.
let tracked = null;
try { tracked = new Set(execFileSync('git', ['ls-files', 'builds'], {encoding: 'utf8', maxBuffer: 1 << 26}).split('\n').filter(Boolean)); } catch {}
const has = p => tracked ? tracked.has(p) : existsSync(p);
const folders = tracked ? new Set([...tracked].map(p => p.split('/')).filter(p => p.length > 2).map(p => p[1]))
  : new Set(readdirSync('builds', {withFileTypes: true}).filter(d => d.isDirectory()).map(d => d.name));

const {builds} = read('builds.json');
if (!Array.isArray(builds)) fail('builds.json must be {"builds":[...]}');
const seen = new Set(), versionOf = new Map();
(builds ?? []).forEach((b, i) => {
  const at = `builds[${i}] ${b.id}/${b.channel}`;
  if (!CHANNELS.includes(b.channel)) fail(`${at}: unknown channel`);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(b.version ?? '')) fail(`${at}: version ${b.version} is not MAJOR.MINOR.PATCH.BUILD`);
  if (!/^[0-9a-f]{40}$/.test(b.source ?? '')) fail(`${at}: source must be a full commit sha`);
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(b.staged ?? '')) fail(`${at}: staged must be an ISO UTC time`);
  if (i && b.staged > builds[i - 1].staged) fail(`${at}: not newest first`);
  if (seen.has(`${b.id}|${b.channel}`)) fail(`${at}: duplicate id+channel`);
  seen.add(`${b.id}|${b.channel}`);
  if (versionOf.has(b.id) && versionOf.get(b.id) !== b.version) fail(`${at}: same id listed with versions ${versionOf.get(b.id)} and ${b.version}`);
  versionOf.set(b.id, b.version);
  if (!folders.has(b.id)) fail(`${at}: builds/${b.id}/ is not hosted`);
});
for (const id of versionOf.keys()) {
  if (!existsSync(`builds/${id}/build.json`)) { fail(`builds/${id}/build.json is missing`); continue; }
  const c = read(`builds/${id}/build.json`);
  if (c.id !== id || c.version !== versionOf.get(id)) fail(`builds/${id}/build.json disagrees with builds.json`);
  for (const f of [c.loader, c.framework, c.wasm, ...(c.parts ?? [])])
    if (!f || !has(`builds/${id}/${f}`)) fail(`builds/${id}/: missing ${f}`);
}
for (const d of folders) if (!versionOf.has(d)) fail(`builds/${d}/ is hosted but not in builds.json`);
for (const c of CHANNELS) {
  const v = read(`${c}/version.json`);
  const latest = builds.find(b => b.channel === c);
  if (latest?.id !== v.id) fail(`${c}/version.json is ${v.id} but newest ${c} entry is ${latest?.id}`);
}

if (errors.length) { console.error(errors.map(e => `✗ ${e}`).join('\n')); process.exit(1); }
console.log(`✓ builds.json: ${builds.length} entries, ${versionOf.size} hosted builds`);
