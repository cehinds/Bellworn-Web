import {catalog, choose, label, remember, resolveBuild, saved, selected} from './channels.js';

const branch = document.querySelector('#branch');
const panels = [...document.querySelectorAll('.channel[data-channel]')];
const file = document.querySelector('.download');
const download = document.querySelector('.downloads-card .go');
const note = document.querySelector('#download-note');
const silent = new URLSearchParams(location.search).get('silent') === '1';
let revision = 0;

function playUrl(build) {
    const params = new URLSearchParams();
    if (!build.latest) params.set('build', build.id);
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
    const clear = () => {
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
        const option = new Option(label(build), playUrl(build), false, build.id === pick.id);
        option.dataset.build = build.id;
        return option;
    }));
    select.disabled = builds.length < 2;
    async function sync(build) {
        const pending = ++revision;
        clear();
        try {
            const {title, files} = await resolveBuild(build);
            if (pending !== revision) return;
            play.href = playUrl(build);
            play.hidden = false;
            showDownloads(title + (files.length ? '' : ' · No installer or local Web ZIP available.'), files);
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
