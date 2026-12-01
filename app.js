const categories = {
  dairy: 'Молочные продукты',
  meat: 'Мясо и птица',
  produce: 'Овощи и фрукты',
  grocery: 'Бакалея',
  frozen: 'Заморозка',
  packaging: 'Упаковка',
};

const categoryKeywords = {
  dairy: 'молочка молочные',
  meat: 'мясной мясные',
  produce: 'плодоовощная плодоовощные',
  grocery: 'бакалейные',
  frozen: 'замороженные замораживание',
  packaging: 'пищевая тара',
};

const termLabels = {
  minimum: 'Минимальный заказ',
  price: 'Ориентир по цене',
  documents: 'Документы и сертификаты',
  delivery: 'Условия доставки',
};

const state = {
  suppliers: [],
  byId: new Map(),
  cityRegions: new Map(),
  updatedAt: '',
  status: 'loading',
  category: 'all',
  place: '',
  query: '',
  sort: 'relevance',
  view: 'catalog',
  saved: new Set(),
  notes: new Map(),
  workspacePersisted: true,
  compare: new Set(),
};

const ui = Object.fromEntries([
  'search-form', 'query', 'location', 'category-filters', 'view-catalog', 'view-saved',
  'saved-count', 'catalog-count', 'catalog-date', 'results-title', 'results-summary',
  'sort', 'results', 'reset-filters', 'compare-bar', 'compare-items', 'compare-open',
  'compare-clear', 'detail-dialog', 'compare-dialog', 'detail-content', 'compare-content',
  'announcer',
].map((id) => [id, document.getElementById(id)]));

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const numberFormat = new Intl.NumberFormat('ru-RU');
const displayDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});
const storageKey = 'postavki-workspace-v1';
const federalCities = new Set(['москва', 'санкт петербург', 'севастополь']);
const maximumComparison = 3;
const maximumNoteLength = 1000;
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => escapes[character]);
}

function icon(name, classes = '') {
  return `<svg class="icon ${classes}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function webUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function externalLink(url, label, iconName = 'arrow-up-right') {
  return `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ${icon(iconName)}</a>`;
}

function normalize(value) {
  return String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function catalogDate(value) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  return date && !Number.isNaN(date.valueOf()) ? displayDate.format(date) : 'Дата недоступна';
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()) : [];
}

function words(value) {
  return normalize(value).split(' ').filter(Boolean);
}

function wordStem(word) {
  const stem = word.replace(/(?:ами|ями|ого|его|ому|ему|ые|ие|ая|яя|ое|ее|ий|ый|ой|ам|ям|ах|ях|ов|ев|ей|[аеиоуыяю])$/u, '');
  return stem.length >= 3 ? stem : word;
}

function matchTokens(tokens, text) {
  const stems = new Set(text.map(wordStem));
  return tokens.every((token) => stems.has(wordStem(token)) || text.includes(token));
}

function categoryList(supplier) {
  return [...new Set([supplier.category, ...strings(supplier.categories)])].filter((category) => Object.hasOwn(categories, category));
}

function categoryName(supplier) {
  return categories[categoryList(supplier)[0]] ?? 'Поставщик';
}

function locations(supplier) {
  return [...new Set([supplier.city, supplier.region].filter(Boolean))];
}

function matchPlace(supplier, location, cityRegion) {
  if (!location) return '';
  if (locations(supplier).some((item) => normalize(item) === location)) return 'local';
  const coverage = strings(supplier.coverage).map(normalize);
  if (coverage.includes(location)) return 'coverage';
  if (cityRegion && coverage.includes(cityRegion)) return 'regional-coverage';
  return supplier.nationwide === true ? 'nationwide' : false;
}

function normalizedPhone(phone) {
  if (typeof phone !== 'string' || !/^\+?[\d\s().-]+$/.test(phone)) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 5 || digits.length > 15) return '';
  return phone.trim().startsWith('+') ? `+${digits}` : digits;
}

function normalizedEmail(email) {
  return typeof email === 'string' && /^[\w.%+\-]+@[\w.\-]+\.[A-Za-z]{2,}$/.test(email) ? email : '';
}

function contactCount(supplier) {
  return Number(Boolean(normalizedPhone(supplier.phone))) + Number(Boolean(normalizedEmail(supplier.email))) + Number(Boolean(webUrl(supplier.website)));
}

function findMatches() {
  const saved = state.view === 'saved';
  const query = saved ? [] : words(state.query);
  const location = saved ? '' : normalize(state.place);
  const cityRegion = state.cityRegions.get(location);
  const category = saved ? 'all' : state.category;
  const matches = [];

  for (const supplier of state.suppliers) {
    if (saved && !state.saved.has(supplier.id)) continue;
    const supplierCategories = categoryList(supplier);
    if (category !== 'all' && !supplierCategories.includes(category)) continue;

    const place = matchPlace(supplier, location, cityRegion);
    if (place === false) continue;

    const products = words(strings(supplier.products).join(' '));
    const names = words(supplier.name);
    const categoryText = words(supplierCategories.map((item) => `${categories[item]} ${categoryKeywords[item]}`).join(' '));
    const details = words(supplier.description);

    if (query.length && !matchTokens(query, [...products, ...names, ...categoryText, ...details])) continue;

    const reasons = [];
    let score = 0;
    if (query.length) {
      if (matchTokens(query, products)) {
        score += 12;
        reasons.push('Совпал ассортимент');
      } else if (matchTokens(query, names)) {
        score += 8;
        reasons.push('Совпало название');
      } else if (matchTokens(query, categoryText)) {
        score += 4;
        reasons.push('Подходит категория');
      } else {
        score += 2;
        reasons.push('Совпали данные карточки');
      }
    } else if (category !== 'all') {
      reasons.push('Подходит категория');
    }

    if (place === 'local') {
      score += 12;
      reasons.push(normalize(supplier.city) === location ? 'Поставщик в выбранном городе' : 'Поставщик в выбранном регионе');
    }
    if (place === 'coverage') {
      score += 8;
      reasons.push('Работает в выбранном регионе');
    }
    if (place === 'regional-coverage') {
      score += 6;
      reasons.push('Доставляет в регион выбранного города');
    }
    if (place === 'nationwide') {
      score += 4;
      reasons.push('Работает по России');
    }
    matches.push({ supplier, reasons, score, contacts: contactCount(supplier) });
  }

  return matches.sort((first, second) => {
    const byName = collator.compare(first.supplier.name, second.supplier.name);
    if (state.sort === 'name') return byName;
    if (state.sort === 'contacts') return second.contacts - first.contacts || second.score - first.score || byName;
    return second.score - first.score || byName;
  });
}

function getLocalWorkspace() {
  try {
    const workspace = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    state.saved = new Set(strings(workspace?.saved));
    state.notes = new Map(Array.isArray(workspace?.notes)
      ? workspace.notes.filter((entry) => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string')
        .map(([id, note]) => [id, note.slice(0, maximumNoteLength)])
      : []);
  } catch {
    state.workspacePersisted = false;
  }
}

function saveLocalWorkspace() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ saved: [...state.saved], notes: [...state.notes] }));
    state.workspacePersisted = true;
  } catch {
    state.workspacePersisted = false;
  }
  return state.workspacePersisted;
}

function visibleSavedCount() {
  return [...state.saved].filter((id) => state.byId.has(id)).length;
}

function announce(message) {
  ui.announcer.textContent = message;
}

function contactLinks(supplier) {
  const website = webUrl(supplier.website);
  const phone = normalizedPhone(supplier.phone);
  const email = normalizedEmail(supplier.email);

  return [
    phone && `<a href="tel:${escape(phone)}">${icon('phone')} ${escape(supplier.phone)}</a>`,
    email && `<a href="mailto:${escape(email)}">${icon('mail')} ${escape(email)}</a>`,
    website && externalLink(website, 'Сайт компании', 'globe'),
  ].filter(Boolean);
}

function sourceLinks(supplier) {
  return (Array.isArray(supplier.sources) ? supplier.sources : []).flatMap((source) => {
    const url = webUrl(source?.url);
    return url ? [externalLink(url, source.label || new URL(url).hostname)] : [];
  });
}

function locationText(supplier) {
  return locations(supplier).join(', ') || 'Местоположение не указано';
}

function coverageText(supplier) {
  if (supplier.nationwide === true) return 'По России';
  return strings(supplier.coverage).join(', ');
}

function termsValue(supplier, term) {
  const value = supplier.terms?.[term];
  return typeof value === 'string' && value.trim() ? value : 'Нет данных';
}

function card({ supplier, reasons }) {
  const id = escape(supplier.id);
  const saved = state.saved.has(supplier.id);
  const comparing = state.compare.has(supplier.id);
  const category = escape(categoryList(supplier)[0] ?? 'other');
  const products = strings(supplier.products).slice(0, 5).join(' · ');
  const bookmarkLabel = saved ? 'Убрать из сохранённых' : 'Сохранить поставщика';
  const contactLabel = contactCount(supplier) ? 'Контакты и детали' : 'Подробнее';

  return `<article class="supplier-card" aria-labelledby="supplier-${id}">
    <div class="card-top">
      <span class="category-tag" data-category="${category}">${escape(categoryName(supplier))}</span>
      <button type="button" class="icon-button card-bookmark${saved ? ' is-active' : ''}" data-action="save" data-id="${id}" aria-pressed="${saved}" aria-label="${bookmarkLabel}: ${escape(supplier.name)}" title="${bookmarkLabel}">${icon('bookmark')}</button>
    </div>
    <div class="card-main">
      <h3 id="supplier-${id}" class="card-title"><button type="button" data-action="detail" data-id="${id}">${escape(supplier.name)}</button></h3>
      <p class="card-location">${icon('map-pin')} ${escape(locationText(supplier))}</p>
      ${products ? `<p class="card-products">${escape(products)}</p>` : ''}
      ${reasons.length ? `<p class="card-match">${icon('check')} ${reasons.join(' · ')}</p>` : ''}
    </div>
    <div class="card-actions">
      <button type="button" class="button button-primary" data-action="detail" data-id="${id}">${contactLabel} ${icon('arrow-up-right')}</button>
      <button type="button" class="button button-outline${comparing ? ' is-active' : ''}" data-action="compare" data-id="${id}" aria-pressed="${comparing}" aria-label="Сравнение: ${escape(supplier.name)}">${icon(comparing ? 'check' : 'compare')} ${comparing ? 'В сравнении' : 'Сравнить'}</button>
    </div>
  </article>`;
}

function emptyResults(kind, title, description, action = '') {
  const glyph = kind === 'saved' ? 'bookmark' : kind === 'error' ? 'info' : 'search';
  return `<div class="results-empty"${kind === 'error' ? ' role="alert"' : ''}>
    ${icon(glyph, 'empty-icon')}
    <h3 class="results-empty-title">${title}</h3>
    <p class="results-empty-text">${description}</p>
    ${action}
  </div>`;
}

function hasActiveFilters() {
  return state.view === 'catalog' && (state.category !== 'all' || Boolean(state.place || state.query));
}

function itemCount(count) {
  const last = count % 10;
  const lastTwo = count % 100;
  if (last === 1 && lastTwo !== 11) return `${numberFormat.format(count)} поставщик`;
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${numberFormat.format(count)} поставщика`;
  return `${numberFormat.format(count)} поставщиков`;
}

function catalogMeta() {
  const ready = state.status === 'ready';
  ui['catalog-count'].textContent = state.status === 'error'
    ? 'Каталог недоступен'
    : ready ? itemCount(state.suppliers.length) : 'Загружаем каталог…';
  ui['catalog-date'].textContent = ready ? `Обновлено ${catalogDate(state.updatedAt)}` : '';
  ui['saved-count'].textContent = numberFormat.format(visibleSavedCount());
}

function updateControls() {
  const catalog = state.view === 'catalog';
  ui['view-catalog'].setAttribute('aria-pressed', String(catalog));
  ui['view-catalog'].classList.toggle('is-active', catalog);
  ui['view-saved'].setAttribute('aria-pressed', String(!catalog));
  ui['view-saved'].classList.toggle('is-active', !catalog);
  ui['reset-filters'].hidden = !hasActiveFilters();

  for (const button of ui['category-filters'].querySelectorAll('button[data-category]')) {
    const active = catalog && (button.dataset.category || 'all') === state.category;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('is-active', active);
  }
}

function renderResults() {
  const catalog = state.view === 'catalog';
  ui['results-title'].textContent = catalog ? hasActiveFilters() ? 'Результаты поиска' : 'Все поставщики' : 'Сохранённые поставщики';
  ui.results.setAttribute('aria-busy', String(state.status === 'loading'));
  ui.sort.disabled = state.status !== 'ready';
  if (state.status === 'loading') {
    ui['results-summary'].textContent = '';
    ui.results.innerHTML = emptyResults('loading', 'Загружаем каталог', 'Собираем список поставщиков для поиска.');
    return;
  }

  if (state.status === 'error') {
    ui['results-summary'].textContent = '';
    ui.results.innerHTML = emptyResults('error', 'Каталог не загрузился', 'Повторите попытку, чтобы открыть данные поставщиков.',
      '<button class="button button-outline" data-action="retry" type="button">Повторить загрузку</button>');
    return;
  }

  const matches = findMatches();
  ui['results-summary'].textContent = itemCount(matches.length);
  if (matches.length) {
    ui.results.innerHTML = matches.map(card).join('');
  } else if (catalog) {
    ui.results.innerHTML = emptyResults('catalog', 'Поставщики не найдены', 'Попробуйте другой товар или расширьте регион поиска.',
      '<button class="button button-outline" data-action="reset" type="button">Сбросить фильтры</button>');
  } else {
    ui.results.innerHTML = emptyResults('saved', 'Здесь будут избранные поставщики', 'Нажмите на значок закладки в карточке, чтобы сохранить поставщика.',
      '<button class="button button-outline" data-action="catalog" type="button">Перейти к каталогу</button>');
  }
}

function renderCompareBar() {
  const selected = [...state.compare].map((id) => state.byId.get(id)).filter(Boolean);
  ui['compare-bar'].hidden = selected.length === 0;
  ui['compare-items'].innerHTML = selected.map((supplier) => `<button type="button" class="compare-pill" data-action="compare" data-id="${escape(supplier.id)}" aria-label="Убрать из сравнения: ${escape(supplier.name)}">${escape(supplier.name)} ${icon('x')}</button>`).join('');
  ui['compare-open'].disabled = selected.length < 2;
}

function render() {
  catalogMeta();
  updateControls();
  renderResults();
  renderCompareBar();
}

function populateLocations() {
  const options = new Map();
  const regionCandidates = new Map();
  for (const supplier of state.suppliers) {
    const city = normalize(supplier.city);
    const region = normalize(supplier.region);
    if (city && region && !federalCities.has(city)) {
      if (!regionCandidates.has(city)) regionCandidates.set(city, new Set());
      regionCandidates.get(city).add(region);
    }
    for (const place of [...locations(supplier), ...strings(supplier.coverage)]) {
      const key = normalize(place);
      if (key && !options.has(key)) options.set(key, place);
    }
  }
  state.cityRegions = new Map();
  for (const [city, regions] of regionCandidates) {
    if (regions.size === 1 && !regions.has(city)) state.cityRegions.set(city, [...regions][0]);
  }
  ui.location.replaceChildren(new Option('Все регионы', ''),
    ...[...options.values()].sort(collator.compare).map((place) => new Option(place, place)));
  ui.location.value = state.place;
}

async function loadCatalog() {
  state.status = 'loading';
  render();
  try {
    const response = await fetch('./data/suppliers.json');
    if (!response.ok) throw new Error('Supplier catalog is unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.suppliers) || !data.suppliers.length) throw new Error('Supplier catalog is empty');

    const suppliersById = new Map();
    for (const supplier of data.suppliers) {
      if (!/^[\w-]+$/.test(supplier?.id) || typeof supplier.id !== 'string' || typeof supplier.name !== 'string' || !supplier.name.trim()) continue;
      suppliersById.set(supplier.id, supplier);
    }
    if (!suppliersById.size) throw new Error('Supplier catalog has an invalid format');

    state.byId = suppliersById;
    state.suppliers = [...suppliersById.values()];
    state.updatedAt = data.updatedAt;
    state.status = 'ready';
    populateLocations();
  } catch {
    state.status = 'error';
  }
  render();
}

function missing(text = 'Нет данных') {
  return `<span class="missing-value">${text}</span>`;
}

function details(supplier) {
  const id = escape(supplier.id);
  const name = escape(supplier.name);
  const products = strings(supplier.products).join(' · ');
  const coverage = coverageText(supplier);
  const contacts = contactLinks(supplier);
  const sources = sourceLinks(supplier);
  const note = state.notes.get(supplier.id) ?? '';
  const noteStatus = state.workspacePersisted
    ? note ? 'Заметка сохранена' : 'В этом браузере'
    : 'Изменения доступны до обновления страницы';

  ui['detail-content'].innerHTML = `<div class="detail-heading">
    <span class="category-tag" data-category="${escape(categoryList(supplier)[0] ?? 'other')}">${escape(categoryName(supplier))}</span>
    <h2 id="detail-title">${name}</h2>
    <p class="card-location">${icon('map-pin')} ${escape(locationText(supplier))}</p>
  </div>
  <div class="detail-summary">
    ${supplier.description ? `<p>${escape(supplier.description)}</p>` : ''}
    ${products ? `<p><strong>Ассортимент</strong> ${escape(products)}</p>` : ''}
  </div>
  <section class="detail-section"><h3>Контакты</h3>
    ${contacts.length ? `<ul class="contact-list">${contacts.map((link) => `<li>${link}</li>`).join('')}</ul>` : missing('Контакты не указаны')}
  </section>
  <section class="detail-section"><h3>Условия закупки</h3>
    <dl class="detail-terms">
      <div><dt>Регион работы</dt><dd>${coverage ? escape(coverage) : missing()}</dd></div>
      ${Object.entries(termLabels).map(([field, label]) => `<div><dt>${label}</dt><dd>${escape(termsValue(supplier, field))}</dd></div>`).join('')}
    </dl>
  </section>
  <section class="detail-section"><h3>Источники</h3>
    ${sources.length ? `<ul class="source-list">${sources.map((link) => `<li>${link}</li>`).join('')}</ul>` : missing('Источники не указаны')}
  </section>
  <form class="note-form" data-note-id="${id}">
    <label for="supplier-note">Ваша заметка</label>
    <textarea id="supplier-note" name="note" rows="3" maxlength="${maximumNoteLength}" placeholder="Например, уточнить цену и график доставки">${escape(note)}</textarea>
    <div class="note-actions"><button class="button button-outline" type="submit">Сохранить заметку</button><span class="note-status" data-note-status role="status">${noteStatus}</span></div>
  </form>`;
  const dialog = ui['detail-dialog'];
  dialog.setAttribute('aria-labelledby', 'detail-title');
  if (!dialog.open) dialog.showModal();
}

function comparison() {
  const selected = [...state.compare].map((id) => state.byId.get(id)).filter(Boolean);
  if (selected.length < 2) return;

  const fields = [
    ['Категория', (supplier) => escape(categoryList(supplier).map((category) => categories[category]).join(', '))],
    ['Местоположение', (supplier) => escape(locationText(supplier))],
    ['Регион работы', (supplier) => escape(coverageText(supplier))],
    ['Ассортимент', (supplier) => escape(strings(supplier.products).join(' · '))],
    ...Object.entries(termLabels).map(([field, label]) => [label, (supplier) => escape(termsValue(supplier, field))]),
    ['Контакты', (supplier) => contactLinks(supplier).join('<br>')],
    ['Источники', (supplier) => sourceLinks(supplier).join('<br>')],
  ];
  ui['compare-content'].innerHTML = `<h2 id="compare-title">Сравнение поставщиков</h2>
    <div class="comparison-wrap" tabindex="0" role="region" aria-label="Таблица сравнения">
      <table class="comparison-table">
        <thead><tr><th scope="col">Критерий</th>${selected.map((supplier) => `<th scope="col">${escape(supplier.name)}</th>`).join('')}</tr></thead>
        <tbody>${fields.map(([label, content]) => `<tr><th scope="row">${label}</th>${selected.map((supplier) => `<td>${content(supplier) || missing()}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;

  const dialog = ui['compare-dialog'];
  dialog.setAttribute('aria-labelledby', 'compare-title');
  if (!dialog.open) dialog.showModal();
}

function resetFilters() {
  state.category = 'all';
  state.place = '';
  state.query = '';
  ui.query.value = '';
  ui.location.value = '';
  render();
  ui.query.focus();
}

function selectView(view) {
  state.view = view;
  render();
}

function focusResults() {
  const heading = ui['results-title'];
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'nearest' });
}

function restoreActionFocus(button) {
  const { action, id } = button.dataset;
  const container = button.closest('#compare-items') ? ui['compare-items'] : ui.results;
  const remaining = [...container.querySelectorAll('button[data-action]')];
  const target = remaining.find((item) => item.dataset.action === action && item.dataset.id === id)
    ?? remaining.find((item) => item.dataset.action === action)
    ?? (container === ui['compare-items'] ? ui['view-catalog'] : ui['view-saved']);
  target.focus();
}

function toggleSaved(supplier) {
  const wasSaved = state.saved.delete(supplier.id);
  if (!wasSaved) state.saved.add(supplier.id);
  const persisted = saveLocalWorkspace();
  render();
  const message = wasSaved ? 'Поставщик убран из сохранённых.' : 'Поставщик добавлен в сохранённые.';
  announce(persisted ? message : `${message} Изменение доступно до обновления страницы.`);
}

function toggleCompare(supplier) {
  const wasSelected = state.compare.delete(supplier.id);
  if (!wasSelected && state.compare.size >= maximumComparison) {
    announce('В сравнении уже три поставщика. Уберите одного, чтобы добавить другого.');
    const message = 'В сравнении может быть до трёх поставщиков.';
    const feedback = ui['compare-bar'].querySelector('.compare-feedback') ?? document.createElement('span');
    feedback.className = 'compare-feedback';
    feedback.textContent = message;
    if (!feedback.isConnected) ui['compare-items'].after(feedback);
    return false;
  }
  if (!wasSelected) state.compare.add(supplier.id);
  ui['compare-bar'].querySelector('.compare-feedback')?.remove();
  render();
  announce(wasSelected ? 'Поставщик убран из сравнения.' : `Добавлено к сравнению. ${state.compare.size} из ${maximumComparison}.`);
  return true;
}

function handleAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'retry') void loadCatalog();
  if (action === 'reset') resetFilters();
  if (action === 'catalog') {
    selectView('catalog');
    ui['view-catalog'].focus();
  }

  const supplier = state.byId.get(id);
  if (!supplier) return;
  if (action === 'detail') details(supplier);
  if (action === 'save') {
    const previousCard = button.closest('.supplier-card');
    const neighbor = previousCard?.nextElementSibling ?? previousCard?.previousElementSibling;
    const neighborId = neighbor?.querySelector('[data-action="save"]')?.dataset.id;
    toggleSaved(supplier);
    if (state.view === 'saved' && neighborId) {
      const next = [...ui.results.querySelectorAll('[data-action="save"]')].find((item) => item.dataset.id === neighborId);
      if (next) {
        next.focus();
        return;
      }
    }
    restoreActionFocus(button);
  }
  if (action === 'compare' && toggleCompare(supplier)) restoreActionFocus(button);
}

ui['search-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  state.query = ui.query.value.trim();
  state.place = ui.location.value;
  selectView('catalog');
  focusResults();
});

ui.location.addEventListener('change', () => {
  state.place = ui.location.value;
  state.query = ui.query.value.trim();
  selectView('catalog');
});

ui['category-filters'].addEventListener('click', (event) => {
  const button = event.target.closest('button[data-category]');
  if (!button) return;
  const category = button.dataset.category || 'all';
  if (category !== 'all' && !Object.hasOwn(categories, category)) return;
  state.category = category;
  state.query = ui.query.value.trim();
  selectView('catalog');
});

ui['view-catalog'].addEventListener('click', () => {
  selectView('catalog');
  focusResults();
});
ui['view-saved'].addEventListener('click', () => {
  selectView('saved');
  focusResults();
});
ui['reset-filters'].addEventListener('click', resetFilters);
ui.sort.addEventListener('change', () => {
  state.sort = ui.sort.value;
  renderResults();
});
ui.results.addEventListener('click', handleAction);
ui['compare-items'].addEventListener('click', handleAction);
ui['compare-open'].addEventListener('click', comparison);
ui['compare-clear'].addEventListener('click', () => {
  state.compare.clear();
  ui['compare-bar'].querySelector('.compare-feedback')?.remove();
  render();
  (ui.results.querySelector('[data-action="compare"]') ?? ui['view-catalog']).focus();
  announce('Сравнение очищено.');
});

ui['detail-content'].addEventListener('input', (event) => {
  const form = event.target.closest('[data-note-id]');
  if (form) form.querySelector('[data-note-status]').textContent = 'Есть несохранённые изменения';
});

ui['detail-content'].addEventListener('submit', (event) => {
  const form = event.target.closest('[data-note-id]');
  if (!form) return;
  event.preventDefault();
  const note = String(new FormData(form).get('note') ?? '').trim().slice(0, maximumNoteLength);
  const id = form.dataset.noteId;
  if (note) state.notes.set(id, note);
  else state.notes.delete(id);

  const saved = saveLocalWorkspace();
  form.querySelector('[data-note-status]').textContent = saved
    ? note ? 'Заметка сохранена' : 'Заметка удалена'
    : 'Изменение доступно до обновления страницы';
});

for (const dialog of [ui['detail-dialog'], ui['compare-dialog'], document.getElementById('sources-dialog')].filter(Boolean)) {
  dialog.addEventListener('click', (event) => {
    if (event.target.closest('[data-dialog-close]')) dialog.close();
  });
}

const sourcesDialog = document.getElementById('sources-dialog');
for (const button of document.querySelectorAll('[data-open-sources]')) {
  button.addEventListener('click', () => sourcesDialog?.showModal());
}

getLocalWorkspace();
void loadCatalog();
