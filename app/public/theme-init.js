// Applies the saved theme before first paint, so a visitor who chose dark never sees a light flash. Light is the
// default. Same key and rule as src/lib/theme.ts (storedTheme, applyTheme).
(function () {
  var theme = 'light';
  try {
    var saved = JSON.parse(localStorage.getItem('veiled-theme') || '{}');
    if (saved && saved.state && saved.state.theme === 'dark') theme = 'dark';
  } catch (e) {}
  var root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
  root.style.colorScheme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#08090c' : '#f5f6f8');
})();
