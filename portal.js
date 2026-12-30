import {catalog, choose, label, remember, resolveBuild, saved, selected} from './channels.js';

const branch = document.querySelector('#branch');
const panels = [...document.querySelectorAll('.channel[data-channel]')];
const file = document.querySelector('.download');
const download = document.querySelector('.downloads-card .go');
const note = document.querySelector('#download-note');
const silent = new URLSearchParams(location.search).get('silent') === '1';
let revision = 0;

// Local notes are tied to full content IDs. Several previews can share a version.
const devNotes = new Map([
    ['4e889b994a2ee0257515', 'Start a new journey in Bellhaven. Meet the guild steward, then explore your room upstairs.']
]);

const plain = text => typeof text === 'string' && text.trim() && text.length <= 140 &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(text);

function showPreview(preview, config, stamp) {
    const points = Array.isArray(config.whatsNew) ? config.whatsNew.filter(plain).slice(0, 6) : [];
    const note = [config.whereToLook, config.changelog, devNotes.get(config.id)].find(plain);
    const list = document.createElement('ul');
    list.replaceChildren(...points.map(text => {
        const item = document.createElement('li');
        item.textContent = text.trim();
        return item;
    }));
    preview.querySelector('ul')?.remove();
    if (points.length) preview.append(list);
    preview.querySelector('strong').textContent = points.length ? 'New in this build' : note ? 'Where to look' : 'Dev preview';
    preview.querySelector('code').textContent = config.id.slice(0, 10);
    preview.querySelector('small')?.remove();
    if (stamp) {
        const line = document.createElement('small');
        line.append(Object.assign(document.createElement('time'), stamp));
        preview.querySelector('div').after(line);
    }
    const line = preview.querySelector('p');
    line.textContent = note?.trim() || 'Development build. Expect rough edges.';
    line.hidden = points.length > 0;
    preview.hidden = false;
}

function playUrl(build) {
    const params = new URLSearchParams();
    if (build.channel === 'dev' || build.channel === 'test' || !build.latest) params.set('build', build.id);
    if (silent) params.set('silent', '1');
    return './' + build.channel + '/' + (params.size ? '?' + params : '');
}

function showDownloads(message, files = []) {
    note.textContent = message;
    file.replaceChildren(...files.map(item => new Option(item.label, item.href)));
    file.closest('label').hidden = download.hidden = !files.length;
    if (files.length) download.href = file.value;
    else download.removeAttribute('href');
}
file.onchange = () => { download.href = file.value; };

async function showBranch() {
    const channel = branch.value;
    const ticket = ++revision;
    for (const panel of panels) panel.hidden = panel.dataset.channel !== channel;
    const panel = panels.find(item => !item.hidden);
    const select = panel.querySelector('.version');
    const play = panel.querySelector('.go');
    const preview = panel.querySelector('.dev-preview');
    const clear = () => {
        if (preview) preview.hidden = true;
        play.hidden = true;
        play.removeAttribute('href');
        showDownloads('Checking available files…');
    };
    clear();
    select.disabled = true;
    select.replaceChildren(new Option('Checking versions…'));
    const builds = await catalog(channel);
    if (ticket !== revision) return;
    if (!builds.length) {
        select.replaceChildren(new Option('Versions unavailable'));
        showDownloads('Could not load this branch. Select another branch or reload to try again.');
        return;
    }
    const pick = selected(builds);
    select.replaceChildren(...builds.map(build => {
        // Keep the native picker legible on narrow screens, including same-version history.
        const number = build.lifetimeBuild ? ' #' + build.lifetimeBuild : '';
        const suffix = build.latest ? 'latest' : (build.archive ? 'download · ' : '') + build.id.slice(0, 10);
        const title = preview ? 'v' + build.version + number + ' · ' + suffix : label(build);
        const option = new Option(title, playUrl(build), false, build.id === pick.id);
        if (preview) option.title = label(build);
        option.dataset.build = build.id;
        return option;
    }));
    select.disabled = builds.length < 2;
    async function sync(build) {
        const pending = ++revision;
        clear();
        try {
            const {config, stamp, title, files, archived} = await resolveBuild(build);
            if (pending !== revision) return;
            if (preview) showPreview(preview, config, stamp);
            if (!archived) {
                play.href = playUrl(build);
                play.hidden = false;
            }
            showDownloads(title + (archived ? ' · Download only' :
                files.length ? '' : ' · No installer or local Web ZIP available.'), files);
        } catch (error) {
            if (pending === revision) showDownloads(error.message);
        }
    }
    select.onchange = () => {
        const build = builds[select.selectedIndex];
        choose(build, builds[0]);
        sync(build);
    };
    await sync(pick);
}

const previous = saved('branch');
if (panels.some(panel => panel.dataset.channel === previous)) branch.value = previous;
branch.onchange = () => {
    remember('branch', branch.value);
    showBranch();
};
showBranch();
