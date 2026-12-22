// Haul the sheet out of the window, put it back, or change the file type.
// The page is complete without this file; it opens with the Markdown file out.
const haul = document.querySelector('.stage .haul');
if (haul) {
	const types = [...haul.querySelectorAll('[data-type]')];
	const pull = haul.querySelector('.pull');
	const move = (back) => {
		haul.classList.toggle('in', back);
		pull.textContent = back ? 'Haul out' : 'Put it back';
	};
	pull.addEventListener('click', () => move(!haul.classList.contains('in')));
	for (const type of types) {
		type.addEventListener('click', () => {
			for (const other of types) other.setAttribute('aria-pressed', String(other === type));
			for (const file of haul.querySelectorAll('[data-file]')) file.hidden = file.dataset.file !== type.dataset.type;
			move(false);
		});
	}
}
