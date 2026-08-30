document.addEventListener('DOMContentLoaded', async () => {
  const select = document.getElementById('langSelect');
  let currentLang = localStorage.getItem('mermaid_ext_lang') || 'en';
  let i18n = {};

  if (select) {
    select.value = currentLang;
  }

  async function loadPopupLocalization() {
    try {
      const url = chrome.runtime.getURL('localization.csv');
      const response = await fetch(url);
      const text = await response.text();
      const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
      if (lines.length === 0) return;

      const headers = lines[0].split(';');
      const availableLangs = headers.slice(1);

      if (select) {
        select.innerHTML = '';
        availableLangs.forEach(lang => {
          const option = document.createElement('option');
          option.value = lang;
          option.textContent = lang.toUpperCase();
          select.appendChild(option);
        });
        select.value = currentLang;
      }

      availableLangs.forEach(lang => { i18n[lang] = {}; });

      for (let i = 1; i < lines.length; i++) {
        const columns = lines[i].split(';');
        const key = columns[0];
        if (!key) continue;
        availableLangs.forEach((lang, langIdx) => {
          i18n[lang][key] = columns[langIdx + 1] || key;
        });
      }
      applyTranslations();
    } catch (e) {
      console.error(e);
    }
  }

  function applyTranslations() {
    if (!i18n[currentLang]) return;
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.getAttribute('data-i18n');
      if (i18n[currentLang][key]) {
        el.textContent = i18n[currentLang][key];
      }
    });
  }

  if (select) {
    select.addEventListener('change', async () => {
      currentLang = select.value;
      localStorage.setItem('mermaid_ext_lang', currentLang);
      applyTranslations();

      const tabs = await chrome.tabs.query({});
      tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, { action: 'changeLanguage', lang: currentLang }).catch(() => {});
      });
    });
  }

  await loadPopupLocalization();
});