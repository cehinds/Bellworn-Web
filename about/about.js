// Opens a gallery picture large. Without this script each picture is a plain link.
const pictures = [...document.querySelectorAll('.gallery a')];
const viewer = document.querySelector('dialog');
let shown = 0;

function show(index) {
  shown = (index + pictures.length) % pictures.length;
  const source = pictures[shown].querySelector('img');
  const large = viewer.querySelector('img');
  large.src = pictures[shown].href;
  large.alt = source.alt;
  viewer.querySelector('p').textContent = pictures[shown].textContent;
  if (!viewer.open) viewer.showModal();
}

pictures.forEach((link, index) => link.addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  show(index);
}));
viewer.querySelector('.back').onclick = () => show(shown - 1);
viewer.querySelector('.on').onclick = () => show(shown + 1);
viewer.querySelector('.shut').onclick = () => viewer.close();
viewer.querySelector('img').onclick = () => viewer.close();
viewer.addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft') show(shown - 1);
  if (event.key === 'ArrowRight') show(shown + 1);
});
