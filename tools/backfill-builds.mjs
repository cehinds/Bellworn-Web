// One-time backfill of builds.json from this repo's git history.
// Shape matches Authoring/Web/stage.mjs appendBuild in cehinds/Bellworn:
//   {"builds":[{channel, branch, source, milestone?, version, id, staged}]}, newest first, one entry per id+channel.
// Also writes builds/<id>/build.json (loader config). Only builds whose folder is still hosted under builds/ are listed. Never deletes anything.
// Usage: node tools/backfill-builds.mjs   (from the repo root)
import {execFileSync} from 'node:child_process';
import {existsSync, writeFileSync} from 'node:fs';

const CHANNELS = ['dev', 'test', 'release', 'main'];
// Source branch per Bellworn commit, checked with `git merge-base --is-ancestor` in cehinds/Bellworn.
const BRANCH = {
  '003dbaa687a30eaaac058a46e716ff2a25a365e9': 'main',
  '158936f79bdc9d8a42f0724e367d4ae55d30012c': 'swarm/base',
  '3950ad69b0f1988fb88a031b79ea3e5744732a09': 'swarm/base',
};
const git = (...a) => execFileSync('git', a, {encoding: 'utf8', maxBuffer: 1 << 26}).trim();
const show = (rev, path) => { try { return JSON.parse(execFileSync('git', ['show', `${rev}:${path}`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26})); } catch { return null; } };

// Publish order gives each build a sequence number, used as BUILD when the stored version has only three parts.
const order = new Map();
const configs = new Map(); // id -> loader config as first staged
const staged = new Map(); // `${id}|${channel}` -> entry (latest staging wins)
for (const rev of git('rev-list', '--reverse', '--first-parent', 'HEAD').split('\n')) {
  const time = new Date(git('log', '-1', '--format=%cI', rev)).toISOString();
  for (const channel of CHANNELS) {
    const v = show(rev, `${channel}/version.json`);
    if (!v?.id) continue;
    if (!order.has(v.id)) order.set(v.id, order.size + 1);
    if (!configs.has(v.id)) {
      const {channel: _c, branch: _b, source: _s, milestone: _m, ...config} = v;
      configs.set(v.id, {source: v.source, ...config});
    }
    const key = `${v.id}|${channel}`;
    const prev = show(`${rev}^`, `${channel}/version.json`);
    if (prev?.id === v.id && staged.has(key)) continue;
    staged.set(key, {channel, branch: v.branch ?? BRANCH[v.source] ?? null, source: v.source,
      ...(v.milestone ? {milestone: v.milestone} : {}), version: v.version, id: v.id, staged: time});
  }
}
const four = (version, id) => {
  const p = String(version).split('.');
  return p.length === 4 ? version : [...p, 0, 0].slice(0, 3).concat(order.get(id)).join('.');
};
const builds = [...staged.values()]
  .filter(b => existsSync(`builds/${b.id}`))
  .map(b => ({...b, version: four(b.version, b.id)}))
  .sort((a, b) => b.staged.localeCompare(a.staged) || CHANNELS.indexOf(b.channel) - CHANNELS.indexOf(a.channel));
// builds/<id>/build.json keeps each hosted build's loader config, so it stays playable after its channel moves on.
for (const id of new Set(builds.map(b => b.id))) {
  const c = configs.get(id);
  writeFileSync(`builds/${id}/build.json`, JSON.stringify({...c, version: four(c.version, id)}, null, 2) + '\n');
}
writeFileSync('builds.json', JSON.stringify({builds}, null, 2) + '\n');
console.log(`builds.json: ${builds.length} entries`);
