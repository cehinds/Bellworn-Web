// The page stays in Bellworn-Web for existing saves. Only payload URLs move.
const portal = new URL('./', import.meta.url);
const repos = new Map([['dev','Bellworn-Dev'], ['test','Bellworn-Test'], ['release','Bellworn-Release']]);
const original = 'c8f148d2fde538711de9';
const test428 = 'e8d85116aa51b31ce6cc';
const webRepo = 'Bellworn-Web';
// Keep Dev saves on this page while the normal distribution is read-only.
// The original repo still owns its downloads and all older build links.
const devPreview = 'Bellworn-Dev-Preview';

async function json(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const response = await fetch(url, {cache:'no-store', redirect:'error', signal:controller.signal});
        if (response.ok) return await response.json();
    } catch {} finally { clearTimeout(timer); }
    return null;
}

function entry(value, channel) {
    if (value?.channel !== channel || typeof value.id !== 'string' || !/^[a-f0-9]{20}$/.test(value.id)) return;
    if (typeof value.version !== 'string' || !/^\d+\.\d+\.\d+(\.\d+)?$/.test(value.version)) return;
    if (value.lifetimeBuild != null && !Number.isSafeInteger(value.lifetimeBuild)) return;
    // The original playtest predates four-part version labels.
    return value.id === original && value.version === '0.1.2' ? {...value, version:'0.1.2.5'} : value;
}

function matches(a, b) {
    return a && b && a.id === b.id && a.version === b.version &&
        (a.lifetimeBuild == null || b.lifetimeBuild == null || a.lifetimeBuild === b.lifetimeBuild);
}

// A retired distribution is a release download only. It never supplies a
// loader or a remote base. Version strings alone cannot identify playtests.
function archived(value, channel, repo) {
    if (!['dev','test'].includes(channel) || repo !== repos.get(channel)) return;
    const row = entry(value, channel);
    if (!row || !row.lifetimeBuild || row.lifetimeBuild < 1 ||
        row.downloadRepo !== repo || row.downloadVersion !== row.version + ' #' + row.lifetimeBuild ||
        row.downloadTag !== [channel,row.version,row.lifetimeBuild,row.id.slice(0,10)].join('-') ||
        !Array.isArray(row.downloads) || row.downloads.length !== 2 ||
        row.downloads[0] !== 'installer' || row.downloads[1] !== 'zip' ||
        !['installer','zip'].every(kind => Number.isSafeInteger(row[kind+'Bytes']) &&
            row[kind+'Bytes'] > 0 && /^[0-9a-f]{64}$/.test(row[kind+'Sha256']))) return;
    return {id:row.id, channel, version:row.version, lifetimeBuild:row.lifetimeBuild,
        milestone:row.milestone, staged:row.staged, whereToLook:row.whereToLook,
        downloadRepo:repo, downloadTag:row.downloadTag, downloadVersion:row.downloadVersion,
        downloads:['installer','zip']};
}

async function source(channel, repo, embedded) {
    const root = repo === webRepo ? portal : new URL('/' + repo + '/', portal);
    const [pointer, manifest] = await Promise.all([
        json(new URL((repo === webRepo ? channel + '/' : '') + 'version.json', root)),
        json(new URL('builds.json', root))
    ]);
    const current = entry(pointer, channel) || entry(embedded, channel);
    const rows = Array.isArray(manifest?.builds) ? manifest.builds.map(v => entry(v, channel)).filter(Boolean) : [];
    const known = rows.find(row => matches(current, row));
    if (current) rows.unshift({...known, ...current});
    const history = Array.isArray(manifest?.downloadHistory)
        ? manifest.downloadHistory.map(v => archived(v,channel,repo)).filter(Boolean) : [];
    // If the pointer and listing came from different caches, a known retired
    // pointer cannot start a player whose bytes have already left this site.
    if (current && history.some(row => row.id === current.id)) {
        const active = rows.filter(item => !history.some(row => row.id === item.id));
        return {root, repo, current:active[0], rows:active, history};
    }
    return {root, repo, current, rows, history};
}

export async function catalog(channel, embedded) {
    if (channel !== 'main' && !repos.has(channel)) throw Error('Unknown channel.');
    const [remote, local, preview] = await Promise.all([
        repos.has(channel) && source(channel, repos.get(channel)),
        source(channel, webRepo, embedded),
        channel === 'dev' && source(channel, devPreview)
    ]);
    // Each candidate owns its files and download metadata. A fallback can only
    // serve the exact same build, even if the other channel pointer has moved.
    const byId = new Map();
    const sources = remote ? [remote, local] : [local];
    // This site can carry a dev or test build the channel's own site does not have yet: the higher build number leads.
    const ahead = (channel === 'dev' || channel === 'test') && local.current?.lifetimeBuild > (remote?.current?.lifetimeBuild ?? 0);
    let newest = (ahead && local.current) || remote?.current || local.current || remote?.rows[0] || local.rows[0];
    if (preview) {
        // A recovered primary takes precedence on ties. Never float a manifest-only row above its pointer.
        if (preview.current?.lifetimeBuild > (newest?.lifetimeBuild ?? 0)) {
            newest = preview.current;
            sources.unshift(preview);
        } else if (newest) sources.push(preview);
    }
    for (const {root, repo, rows} of sources) {
        for (const row of rows) {
            if (!byId.has(row.id)) byId.set(row.id, {...row, archive:null, latest:row.id === newest.id, candidates:[]});
            const build = byId.get(row.id);
            if (matches(row, build) && !build.candidates.some(item => item.repo === repo)) {
                build.candidates.push({row, repo, base:new URL('builds/' + row.id + '/', root)});
            }
        }
    }
    // Retain existing Bellworn-Web playables, even when the distribution appends
    // a download entry for the same exact content ID. No cross-ID fallback.
    for (const row of remote?.history || []) {
        if (!byId.has(row.id)) byId.set(row.id, {...row, latest:false, archive:row, candidates:[]});
    }
    return [...byId.values()].sort((a,b) => Number(b.latest) - Number(a.latest));
}

function payload(config) {
    const file = name => typeof name === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(name);
    if (!file(config?.loader) || !file(config.framework) || !file(config.wasm) ||
        !Array.isArray(config.parts) || !config.parts.length || !config.parts.every(file)) return false;
    if (config.parts.length === 1) return !config.data || file(config.data);
    return file(config.data) && config.parts.every((_, i) =>
        Number.isSafeInteger(config.partBytes?.[i]) && /^[a-f0-9]{64}$/.test(config.partSha256?.[i]));
}

// Use the publisher's UTC stamp for the selected build. Never date a build by when the page opened.
export function devBuildTime(config) {
    const value = config.staged;
    if (config.channel !== 'dev' || typeof value !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,19) !== value.slice(0,19)) return null;
    const local = new Intl.DateTimeFormat('en-US', {
        month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'
    }).format(date);
    return {dateTime:value, textContent:'Build time · ' + local, title:date.toISOString().slice(0,19).replace('T',' ') + ' UTC'};
}

export async function resolveBuild(build, localOnly = false) {
    if (build.archive && !localOnly) {
        const config = build.archive;
        return {config, stamp:devBuildTime(config), archived:true, remote:true, ...downloads(config, config.downloadRepo)};
    }
    for (const {row, repo, base} of build.candidates) {
        if (localOnly && repo !== webRepo) continue;
        let config = row, listing = row;
        if (!payload(config)) {
            const data = await json(new URL('build.json', base));
            const detail = entry({channel:row.channel, ...data}, row.channel);
            if (!matches(row, detail) || !payload(detail)) continue;
            config = {...row, ...detail};
            // Mutable listings may withdraw a file or change its release after staging.
            listing = {...detail, ...row};
        }
        return {config, stamp:devBuildTime(config), base, remote:repo !== webRepo, ...downloads(listing, repo)};
    }
    throw Error('This build is unavailable. Try again or choose another version.');
}

export function label(build) {
    return 'v' + build.version + (build.lifetimeBuild ? ' · #' + build.lifetimeBuild : '') +
        (build.milestone ? ' · ' + build.milestone : '') +
        (build.latest ? ' · latest' : build.staged ? ' · ' + String(build.staged).slice(0,10) : '') +
        (build.archive ? ' · download · ' + build.id.slice(0,10) : '');
}

export function saved(key) {
    try { return localStorage.getItem('ashened.' + key); } catch { return null; }
}

export function remember(key, value) {
    try {
        if (value) localStorage.setItem('ashened.' + key, value);
        else localStorage.removeItem('ashened.' + key);
    } catch {}
}

export function selected(builds) {
    // Older preferences expire when a newer pointer is published.
    const latest = builds[0];
    const pick = saved('build.' + latest.channel);
    return builds.find(item => !item.archive && item.id + '@' + latest.id === pick) || latest;
}

export function choose(build, latest) {
    if (build.archive) return;
    remember('build.' + build.channel, build.latest ? null : build.id + '@' + latest.id);
}

export function downloads(config, sourceRepo) {
    let {downloadRepo:repo = sourceRepo, downloadTag:tag, downloadVersion:version, downloads:types} = config;
    const legacy = config.id === original && config.version === '0.1.2.5';
    const title = legacy ? '0.1.2 · original playtest' : label({...config, staged:null, latest:false});
    const files = [];
    if (sourceRepo === devPreview) return {title, files};
    if (legacy) {
        repo = webRepo;
        tag = 'playtest-0.1.2';
    } else {
        if ((!tag || (tag === 'test-0.1.9.1-428' && !config.downloadRepo)) &&
            config.id === test428 && config.version === '0.1.9.1' && config.lifetimeBuild === 428) {
            repo = webRepo;
            tag = 'test-0.1.9.1-428';
        }
        const expected = config.version + (config.lifetimeBuild ? ' #' + config.lifetimeBuild : '');
        // Development playtests can share a public version and build number.
        // A download for a different snapshot must never inherit this selection.
        if ((config.channel === 'dev' || config.channel === 'test') &&
            sourceRepo === repos.get(config.channel) && config.lifetimeBuild >= 529 &&
            (repo !== sourceRepo || tag !== [config.channel, config.version, config.lifetimeBuild,
                config.id.slice(0,10)].join('-'))) return {title, files};
        const tagged = typeof tag === 'string' && tag.match(/(\d+\.\d+\.\d+(?:\.\d+)?)(?:-(\d+))?/);
        if ((repo !== webRepo && repo !== repos.get(config.channel)) ||
            typeof tag !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(tag) ||
            tag === 'playtest-0.1.2' || (tag === 'test-0.1.9.1-428' && config.id !== test428) ||
            (version != null && version !== expected && version !== config.version) ||
            (tagged && (tagged[1] !== config.version || (tagged[2] && +tagged[2] !== config.lifetimeBuild)))) {
            return {title, files};
        }
    }
    const base = 'https://github.com/cehinds/' + repo + '/releases/download/' + tag + '/Project-Ashened-Tower-';
    const has = type => types === undefined || (Array.isArray(types) && types.includes(type));
    if (has('installer')) files.push({label:'Windows installer · x64 EXE', href:base + 'Setup.exe'});
    if (has('zip')) files.push({label:'Local Web ZIP · Launcher included', href:base + 'Web.zip'});
    return {title, files};
}
