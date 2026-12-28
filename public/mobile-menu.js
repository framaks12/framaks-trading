(() => {
  const checkbox = document.getElementById('mobile-menu-state');
  if (!checkbox) return;

  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;

    const link = event.target.closest('.sidebar .nav a');
    if (link) checkbox.checked = false;
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') checkbox.checked = false;
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 720) checkbox.checked = false;
  });
})();
