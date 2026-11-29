const $ = selector => document.querySelector(selector);
const appShell = $('.app-shell');
const viewport = $('#card-viewport');
const canvas = $('#card-content');
let entries = [];
let activePhysical = -1;
let totalWords = 0;
let hasMore = true;
let loadingMore = null;
let fetchedCount = 0;
const LEARNING_KEY = 'sinmin:learning:v1';
const PREFERENCES_KEY = 'sinmin:preferences:v1';
const ACTIVITY_KEY = 'sinmin:activity:v1';
const savedRatings = readSavedRatings();
const preferences = readPreferences();
let dailyActivity = readActivity();
const countedItems = new WeakSet();
let pronounceTimer = null;
const scheduledReviews = new Map();
let gesture = null;
let touchStartY = null;
let wheelAnimating = false;
let wheelCooldownUntil = 0;
let wheelDelta = 0;
let horizontalWheelDelta = 0;
let horizontalCooldownUntil = 0;
const viewState = new Map();

function readSavedRatings() {
  try {
    const value = JSON.parse(localStorage.getItem(LEARNING_KEY) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    for (const id of Object.keys(value)) {
      if (value[id] === '熟识') value[id] = '熟记';
      if (!['熟记', '模糊', '不认识'].includes(value[id])) delete value[id];
    }
    return value;
  } catch {
    return {};
  }
}

function saveRatings() {
  try { localStorage.setItem(LEARNING_KEY, JSON.stringify(savedRatings)); }
  catch (error) { console.warn('学习状态暂时无法保存', error); }
}

function boundedNumber(value, fallback, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= max ? number : fallback;
}

function readPreferences() {
  const defaults = { displayMode: 'rich', readingPriority: 'spelling', autoPronounce: false,
    unknownAfter: 4, fuzzyAfter: 8, dailyNewGoal: 20, dailyReviewGoal: 30 };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults;
    return {
      displayMode: ['rich', 'simple'].includes(saved.displayMode) ? saved.displayMode : defaults.displayMode,
      readingPriority: ['spelling', 'reading'].includes(saved.readingPriority) ? saved.readingPriority : defaults.readingPriority,
      autoPronounce: saved.autoPronounce === true,
      unknownAfter: boundedNumber(saved.unknownAfter, defaults.unknownAfter, 50),
      fuzzyAfter: boundedNumber(saved.fuzzyAfter, defaults.fuzzyAfter, 50),
      dailyNewGoal: boundedNumber(saved.dailyNewGoal, defaults.dailyNewGoal, 500),
      dailyReviewGoal: boundedNumber(saved.dailyReviewGoal, defaults.dailyReviewGoal, 500)
    };
  } catch { return defaults; }
}

function savePreferences() {
  try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)); }
  catch (error) { console.warn('学习偏好暂时无法保存', error); }
}

function todayKey() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function readActivity() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVITY_KEY) || '{}');
    if (saved.date === todayKey()) return { date: saved.date,
      newCount: Math.max(0, Number(saved.newCount) || 0), reviewCount: Math.max(0, Number(saved.reviewCount) || 0) };
  } catch { /* Start a fresh daily count. */ }
  return { date: todayKey(), newCount: 0, reviewCount: 0 };
}

function updateOverview() {
  if (dailyActivity.date !== todayKey()) dailyActivity = readActivity();
  const counts = { '熟记': 0, '模糊': 0, '不认识': 0 };
  Object.values(savedRatings).forEach(rating => { if (rating in counts) counts[rating]++; });
  $('#stat-mastered').textContent = counts['熟记'];
  $('#stat-fuzzy').textContent = counts['模糊'];
  $('#stat-unknown').textContent = counts['不认识'];
  $('#overview-date').textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(new Date());
  $('#profile-summary').textContent = `今日学习 ${dailyActivity.newCount + dailyActivity.reviewCount} 词`;
  for (const [kind, count, goal] of [['new', dailyActivity.newCount, preferences.dailyNewGoal],
    ['review', dailyActivity.reviewCount, preferences.dailyReviewGoal]]) {
    $(`#${kind}-goal-label`).textContent = `${count} / ${goal}`;
    $(`#${kind}-goal-fill`).style.width = `${Math.min(100, count / goal * 100)}%`;
  }
}

function recordActivity(lexemeId) {
  const item = physicalItem(activePhysical);
  if (!item || countedItems.has(item)) return;
  if (dailyActivity.date !== todayKey()) dailyActivity = readActivity();
  countedItems.add(item);
  if (savedRatings[lexemeId]) dailyActivity.reviewCount++;
  else dailyActivity.newCount++;
  try { localStorage.setItem(ACTIVITY_KEY, JSON.stringify(dailyActivity)); }
  catch (error) { console.warn('今日学习次数暂时无法保存', error); }
  updateOverview();
}

function updateProgress() {
  if (!totalWords) return;
  const mastered = Math.min(totalWords, Object.values(savedRatings).filter(value => value === '熟记').length);
  $('#progress-track').setAttribute('aria-valuenow', String(mastered));
  $('#progress-fill').style.width = `${mastered / totalWords * 100}%`;
}

function wordPositionLabel() {
  return `学习序号 ${String(activePhysical + 1).padStart(3, '0')}`;
}

function updateFixedControls(entry) {
  const state = viewState.get(entry.id);
  const spelling = primarySpelling(entry);
  const hasSameSpelling = entries.some(other => other.id !== entry.id && primarySpelling(other) === spelling);
  $('#word-position').textContent = wordPositionLabel();
  $('#word-mark').textContent = state.rating
    ? `已标记：${state.rating}` : hasSameSpelling ? '同表记 · 独立词条' : '回忆';
  $('#word-status').hidden = false;
  $('#rating-bar').hidden = state.panel === 'story';
  for (const button of $('#rating-bar').querySelectorAll('button')) {
    const selected = state.rating === button.dataset.rating;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function primarySpelling(entry) {
  return entry.spellings.find(item => item.is_primary)?.spelling || entry.spellings[0]?.spelling || '';
}

function readings(entry) {
  return [...new Set(entry.pos_groups.flatMap(group => group.pronunciations.map(item => item.reading)))];
}

function partOfSpeechLabel(group) {
  const marker = group.grammar_note || '';
  const labels = [];
  if (marker.includes('名')) labels.push('名詞');
  if (marker.includes('ナ')) labels.push('形容詞な');
  if (marker.includes('イ')) labels.push('形容詞い');
  if (marker.includes('副')) labels.push('副詞');
  if (/Ⅲ|サ変/.test(marker)) labels.push('サ変動詞');
  else if (/Ⅱ|一段/.test(marker)) labels.push('一段動詞');
  else if (/Ⅰ|五段/.test(marker)) labels.push('五段動詞');
  else if (/Ⅳ|カ変/.test(marker)) labels.push('カ変動詞');
  if (labels.length) return labels.join('・');
  const fallback = { noun: '名詞', adverb: '副詞', verb: '動詞', adjective: '形容詞（未分類）' };
  return fallback[group.part_of_speech] || group.part_of_speech;
}

function wordHeading(entry) {
  const spelling = primarySpelling(entry);
  const title = node('h1', 'word');
  const reading = readings(entry)[0];
  if (preferences.readingPriority === 'reading' && reading) {
    title.textContent = reading;
    return title;
  }
  if (!/[\u3400-\u9fff々]/u.test(spelling) || !reading) {
    title.textContent = spelling;
    return title;
  }
  const suffix = spelling.match(/[ぁ-ゖァ-ヿー]+$/u)?.[0] || '';
  const split = suffix && reading.endsWith(suffix) && spelling.length > suffix.length;
  const base = split ? spelling.slice(0, -suffix.length) : spelling;
  const annotation = split ? reading.slice(0, -suffix.length) : reading;
  const ruby = node('ruby');
  ruby.append(document.createTextNode(base), node('rt', '', annotation));
  title.append(ruby);
  if (split) title.append(document.createTextNode(suffix));
  return title;
}

function renderWord(entry) {
  const state = viewState.get(entry.id);
  const revealed = Boolean(state.rating);
  const screen = node('article', 'word-screen learning-screen');
  const inner = node('div', `screen-inner learning-inner ${revealed ? 'is-revealed' : 'is-concealed'}`);
  const zone = node('div', 'horizontal-zone word-zone');
  const heading = node('div', 'word-heading');
  heading.append(wordHeading(entry));
  if (preferences.readingPriority === 'reading' && readings(entry)[0] && readings(entry)[0] !== primarySpelling(entry)) {
    heading.append(node('p', 'reading-list', primarySpelling(entry)));
  }
  if (revealed && readings(entry).length > 1) {
    heading.append(node('p', 'reading-list', `其他读音：${readings(entry).slice(1).join(' · ')}`));
  }
  zone.append(heading);

  const senses = entry.pos_groups.flatMap(group => group.senses.map(sense => ({ group, sense })));
  const preview = senses.flatMap(item => item.sense.examples)[0];
  const content = node('div', `word-content${revealed ? ' is-revealed' : ''}`);
  const details = node('section', `word-details${senses.length === 1 ? ' is-single' : ''}`);
  details.hidden = !revealed;
  details.append(node('p', 'section-label', '释义与用法'));
  const columns = node('div', `sense-columns${senses.length > 1 ? ' is-multicolumn' : ''}`);
  const midpoint = Math.ceil(senses.length / 2);
  for (let columnIndex = 0; columnIndex < Math.min(2, senses.length); columnIndex++) {
    const column = node('div', 'sense-column');
    const columnSenses = senses.slice(columnIndex * midpoint, (columnIndex + 1) * midpoint);
    for (const { group, sense } of columnSenses) {
      const pos = partOfSpeechLabel(group);
      const section = node('section', 'sense');
      const zh = sense.definitions.filter(def => def.language === 'zh').map(def => def.definition).join('；');
      const ja = sense.definitions.filter(def => def.language === 'ja').map(def => def.definition).join('；');
      const definition = node('p', 'sense-zh');
      definition.append(node('span', 'pos-prefix', `${pos}：`), document.createTextNode(zh || ja));
      section.append(definition);
      if (preferences.displayMode === 'rich' && zh && ja) section.append(node('p', 'sense-ja', ja));
      if (preferences.displayMode === 'rich' && sense.usage_note) section.append(node('p', 'usage-note', sense.usage_note));
      for (const example of sense.examples) {
        const quote = node('blockquote', 'example', example.sentence);
        if (example.translation_zh) quote.append(node('small', '', example.translation_zh));
        section.append(quote);
      }
      column.append(section);
    }
    columns.append(column);
  }
  details.append(columns);
  const forms = entry.pos_groups.flatMap(group => group.forms);
  if (preferences.displayMode === 'rich' && forms.length) details.append(node('p', 'detail-extra', `变形　${forms.map(form => form.form).join(' · ')}`));
  if (preferences.displayMode === 'rich' && entry.relations.length) details.append(node('p', 'detail-extra', `关联　${entry.relations.map(rel => rel.spelling).join(' · ')}`));
  if (entry.source?.review_status === 'needs_review') {
    details.append(node('p', 'source-note', `教材导入 · 待校对 · PDF 第 ${entry.source.source_page} 页`));
  }
  if (revealed) {
    content.append(details);
  } else if (preview) {
    const cue = node('div', 'prompt-cue');
    cue.append(node('p', 'context-preview', preview.sentence));
    content.append(cue);
  }

  inner.append(zone, content);
  screen.append(inner);
  return screen;
}

function renderStory(entry) {
  const screen = node('article', 'word-screen story-screen');
  const inner = node('div', 'screen-inner story-inner');
  const zone = node('div', 'horizontal-zone story-zone');
  const extension = entry.extensions?.[0];
  const body = node('div', 'story-body');
  body.append(node('p', 'section-label', `词源 · 故事 / ${primarySpelling(entry)}`));
  body.append(node('p', 'reading-list', readings(entry).join(' · ')));
  body.append(node('h2', 'side-title', extension?.title || '这条词的故事，正在整理。'));
  body.append(node('p', 'side-body', extension?.body || '后续将在这里展示词源、文化背景和记忆提示。'));
  if (extension?.source_url) {
    const link = node('a', 'source-link', '查看内容参考来源');
    link.href = extension.source_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    body.append(link);
  }
  const forms = entry.pos_groups.flatMap(group => group.forms);
  if (forms.length) {
    body.append(node('p', 'side-meta', `相关变形：${forms.map(form => `${form.form}（${form.form_type}）`).join(' · ')}`));
  } else if (entry.relations.length) {
    body.append(node('p', 'side-meta', `词条关系：${entry.relations.map(rel => `${rel.spelling}（${rel.note || rel.relation_type}）`).join(' · ')}`));
  }
  const back = node('button', 'story-back', '← 返回词条');
  back.type = 'button';
  back.addEventListener('click', () => { viewState.get(entry.id).panel = 'word'; renderLexeme(entry.id); });
  zone.append(body);
  inner.append(zone, back);
  screen.append(inner);
  return screen;
}

function renderItem(item) {
  const entry = entries[Number(item.dataset.lexemeIndex)];
  const state = viewState.get(entry.id);
  item.replaceChildren(state.panel === 'story' ? renderStory(entry) : renderWord(entry));
}

function renderLexeme(lexemeId) {
  const index = entries[activePhysical]?.id === lexemeId
    ? activePhysical : entries.findIndex(entry => entry.id === lexemeId);
  if (index >= 0) {
    renderItem(physicalItem(index));
    if (index === activePhysical) updateFixedControls(entries[index]);
  }
}

function rateWord(lexemeId, rating) {
  const state = viewState.get(lexemeId);
  recordActivity(lexemeId);
  state.rating = rating;
  savedRatings[lexemeId] = rating;
  saveRatings();
  updateOverview();
  if (rating === '熟记') cancelReview(lexemeId);
  else scheduleReview(lexemeId, rating === '不认识' ? preferences.unknownAfter : preferences.fuzzyAfter);
  updateProgress();
  if (rating === '熟记') {
    if (activePhysical + 1 < entries.length || hasMore) moveWord(1);
    else renderLexeme(lexemeId);
  } else {
    renderLexeme(lexemeId);
  }
}

function reindexItems(from) {
  for (let index = from; index < canvas.children.length; index++) {
    canvas.children[index].dataset.lexemeIndex = String(index);
  }
}

function cancelReview(lexemeId) {
  const item = scheduledReviews.get(lexemeId);
  scheduledReviews.delete(lexemeId);
  if (!item) return;
  const index = Array.prototype.indexOf.call(canvas.children, item);
  if (index <= activePhysical) return;
  entries.splice(index, 1);
  item.remove();
  reindexItems(index);
}

function scheduleReview(lexemeId, distance) {
  cancelReview(lexemeId);
  const entry = entries[activePhysical];
  if (!entry || entry.id !== lexemeId) return;
  const index = Math.min(activePhysical + distance, entries.length);
  const item = node('section', 'feed-item');
  entries.splice(index, 0, entry);
  canvas.insertBefore(item, canvas.children[index] || null);
  reindexItems(index);
  scheduledReviews.set(lexemeId, item);
  renderItem(item);
}

function physicalItem(index) {
  return canvas.children[index];
}

function updateActive(index) {
  if (index === activePhysical || !entries.length) return;
  activePhysical = index;
  const activeReview = scheduledReviews.get(entries[index].id);
  if (activeReview === physicalItem(index)) scheduledReviews.delete(entries[index].id);
  renderItem(physicalItem(index));
  updateFixedControls(entries[index]);
  history.replaceState(null, '', `#${entries[index].id}`);
  if (index > 0) queuePronunciation(entries[index]);
}

function queuePronunciation(entry) {
  clearTimeout(pronounceTimer);
  if (!preferences.autoPronounce || !('speechSynthesis' in window)) return;
  pronounceTimer = setTimeout(() => {
    if (entries[activePhysical]?.id !== entry.id || $('#settings-dialog').open) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(readings(entry)[0] || primarySpelling(entry));
    utterance.lang = 'ja-JP';
    utterance.rate = 0.88;
    const japaneseVoice = window.speechSynthesis.getVoices().find(voice => voice.lang.toLowerCase().startsWith('ja'));
    if (japaneseVoice) utterance.voice = japaneseVoice;
    window.speechSynthesis.speak(utterance);
  }, 380);
}

function onScroll() {
  if (!entries.length) return;
  if (canvas.scrollTop < 0) canvas.scrollTop = 0;
  const index = Math.max(0, Math.min(canvas.children.length - 1,
    Math.round(canvas.scrollTop / canvas.clientHeight)));
  updateActive(index);
  if (hasMore && index >= entries.length - 10) {
    loadUntilNext().catch(error => console.error('后续词条读取失败', error));
  }
}

async function moveWord(direction) {
  const current = Math.max(0, Math.round(canvas.scrollTop / canvas.clientHeight));
  if (direction < 0 && current === 0) {
    canvas.scrollTop = 0;
    nudgeBoundary(-1);
    return;
  }
  if (direction > 0 && current >= entries.length - 1 && hasMore) {
    try { await loadUntilNext(); }
    catch (error) { console.error('后续词条读取失败', error); return; }
  }
  canvas.scrollBy({ top: direction * canvas.clientHeight, behavior: 'smooth' });
}

function nudgeBoundary(direction) {
  viewport.classList.remove('edge-nudge-up', 'edge-nudge-down');
  void viewport.offsetWidth;
  viewport.classList.add(direction < 0 ? 'edge-nudge-up' : 'edge-nudge-down');
  setTimeout(() => viewport.classList.remove('edge-nudge-up', 'edge-nudge-down'), 220);
  wheelCooldownUntil = performance.now() + 220;
}

function moveWordByWheel(direction) {
  const start = canvas.scrollTop;
  const current = Math.max(0, Math.round(start / canvas.clientHeight));
  const targetIndex = Math.max(0, Math.min(canvas.children.length - 1, current + direction));
  wheelDelta = 0;
  if (current === 0 && direction < 0) {
    canvas.scrollTop = 0;
    nudgeBoundary(-1);
    return;
  }
  if (targetIndex === current && Math.abs(start - current * canvas.clientHeight) < 2) {
    if (direction > 0 && hasMore) {
      loadUntilNext().then(added => { if (added) moveWordByWheel(direction); })
        .catch(error => console.error('后续词条读取失败', error));
      return;
    }
    nudgeBoundary(direction);
    return;
  }
  wheelAnimating = true;
  const target = targetIndex * canvas.clientHeight;
  const startedAt = performance.now();
  const duration = 350;
  canvas.style.scrollSnapType = 'none';

  function frame(now) {
    const t = Math.min(1, (now - startedAt) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    canvas.scrollTop = start + (target - start) * eased;
    if (t < 1) return requestAnimationFrame(frame);
    canvas.scrollTop = target;
    canvas.style.scrollSnapType = '';
    wheelCooldownUntil = performance.now() + 130;
    setTimeout(() => {
      wheelAnimating = false;
    }, 130);
  }
  requestAnimationFrame(frame);
}

function changePanel(direction) {
  const item = physicalItem(activePhysical);
  if (!item) return;
  const entry = entries[Number(item.dataset.lexemeIndex)];
  const state = viewState.get(entry.id);
  if (direction < 0 && state.panel === 'word') state.panel = 'story';
  else if (direction > 0 && state.panel === 'story') state.panel = 'word';
  else return;
  renderLexeme(entry.id);
}

canvas.addEventListener('scroll', onScroll, { passive: true });
appShell.addEventListener('wheel', event => {
  if ($('#settings-dialog').open) return;
  if (!$('#help-dialog').hidden) return;
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    if (!event.target.closest('.horizontal-zone')) return;
    event.preventDefault();
    if (performance.now() < horizontalCooldownUntil) return;
    horizontalWheelDelta += event.deltaX;
    if (Math.abs(horizontalWheelDelta) < 70) return;
    changePanel(Math.sign(horizontalWheelDelta));
    horizontalWheelDelta = 0;
    horizontalCooldownUntil = performance.now() + 380;
    return;
  }
  const innerScroll = event.target.closest('.word-content, .story-body');
  if (innerScroll) {
    const canScroll = event.deltaY > 0
      ? innerScroll.scrollTop + innerScroll.clientHeight < innerScroll.scrollHeight - 2
      : innerScroll.scrollTop > 2;
    if (canScroll) { wheelDelta = 0; return; }
  }
  event.preventDefault();
  if (!entries.length || wheelAnimating || performance.now() < wheelCooldownUntil) return;
  wheelDelta += event.deltaY;
  if (Math.abs(wheelDelta) < 40) return;
  moveWordByWheel(Math.sign(wheelDelta));
}, { passive: false });
viewport.addEventListener('pointerdown', event => {
  if (event.target.closest('button, a')) return;
  gesture = { x: event.clientX, y: event.clientY, id: event.pointerId,
    type: event.pointerType, allowHorizontal: !!event.target.closest('.horizontal-zone') };
  if (event.pointerType === 'mouse') viewport.setPointerCapture(event.pointerId);
});
viewport.addEventListener('pointerup', event => {
  if (!gesture || gesture.id !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  const { type, allowHorizontal } = gesture;
  gesture = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 50) return;
  if (Math.abs(dx) > Math.abs(dy) * 1.2 && allowHorizontal) changePanel(dx < 0 ? -1 : 1);
  else if (type === 'mouse' && Math.abs(dy) > Math.abs(dx) * 1.2) moveWord(dy < 0 ? 1 : -1);
});
viewport.addEventListener('pointercancel', () => { gesture = null; });
canvas.addEventListener('touchstart', event => {
  touchStartY = event.touches[0]?.clientY ?? null;
}, { passive: true });
canvas.addEventListener('touchmove', event => {
  if (touchStartY === null || activePhysical !== 0 || canvas.scrollTop > 0) return;
  const currentY = event.touches[0]?.clientY;
  const innerScroll = event.target.closest('.word-content, .story-body');
  if (currentY !== undefined && currentY > touchStartY && (!innerScroll || innerScroll.scrollTop <= 0)) {
    event.preventDefault();
  }
}, { passive: false });
canvas.addEventListener('touchend', () => { touchStartY = null; }, { passive: true });

document.addEventListener('keydown', event => {
  if ($('#settings-dialog').open) return;
  if (!$('#help-dialog').hidden) {
    if (event.key === 'Escape') closeHelp();
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.preventDefault();
  if (event.key === 'ArrowUp') moveWord(-1);
  if (event.key === 'ArrowDown') moveWord(1);
  if (event.key === 'ArrowLeft') changePanel(-1);
  if (event.key === 'ArrowRight') changePanel(1);
  const activeEntry = entries[activePhysical];
  const activeState = activeEntry && viewState.get(activeEntry.id);
  if (activeState?.panel === 'word') {
    const ratings = { '1': '熟记', '2': '模糊', '3': '不认识' };
    if (ratings[event.key]) rateWord(activeEntry.id, ratings[event.key]);
  }
});

function openHelp() { $('#help-dialog').hidden = false; $('#close-help').focus(); }
function closeHelp() {
  $('#help-dialog').hidden = true;
  viewport.focus();
}
let ratingSwipe = null;
let suppressRatingClickUntil = 0;
$('#rating-bar').addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  ratingSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
window.addEventListener('pointerup', event => {
  if (!ratingSwipe || ratingSwipe.id !== event.pointerId) return;
  const dx = event.clientX - ratingSwipe.x;
  const dy = event.clientY - ratingSwipe.y;
  ratingSwipe = null;
  if (Math.abs(dy) < 50 || Math.abs(dy) < Math.abs(dx) * 1.2) return;
  suppressRatingClickUntil = performance.now() + 150;
  moveWord(dy < 0 ? 1 : -1);
});
window.addEventListener('pointercancel', () => { ratingSwipe = null; });
$('#rating-bar').addEventListener('click', event => {
  if (performance.now() < suppressRatingClickUntil) {
    event.preventDefault();
    return;
  }
  const button = event.target.closest('button[data-rating]');
  const entry = entries[activePhysical];
  if (button && entry && viewState.get(entry.id).panel === 'word') {
    rateWord(entry.id, button.dataset.rating);
  }
});
const settingsDialog = $('#settings-dialog');
const profileButton = $('#profile-button');
function openSettings() {
  updateOverview();
  settingsDialog.showModal();
  profileButton.setAttribute('aria-expanded', 'true');
}
profileButton.addEventListener('click', openSettings);
$('#close-settings').addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('close', () => { profileButton.setAttribute('aria-expanded', 'false'); profileButton.focus(); });
settingsDialog.addEventListener('click', event => {
  const bounds = settingsDialog.getBoundingClientRect();
  if (event.target === settingsDialog && event.clientX < bounds.left) settingsDialog.close();
});
for (const input of document.querySelectorAll('input[name="display-mode"], input[name="reading-priority"]')) {
  input.checked = input.value === preferences[input.name === 'display-mode' ? 'displayMode' : 'readingPriority'];
  input.addEventListener('change', () => {
    preferences[input.name === 'display-mode' ? 'displayMode' : 'readingPriority'] = input.value;
    savePreferences();
    if (activePhysical >= 0) renderLexeme(entries[activePhysical].id);
  });
}
const pronounceInput = $('#auto-pronounce');
pronounceInput.checked = preferences.autoPronounce;
if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
  pronounceInput.disabled = true;
  $('#pronounce-hint').textContent = '此浏览器不支持语音合成';
}
pronounceInput.addEventListener('change', () => {
  preferences.autoPronounce = pronounceInput.checked;
  if (!pronounceInput.checked) window.speechSynthesis.cancel();
  savePreferences();
});
for (const [id, key, max] of [['unknown-after', 'unknownAfter', 50], ['fuzzy-after', 'fuzzyAfter', 50],
  ['daily-new-goal', 'dailyNewGoal', 500], ['daily-review-goal', 'dailyReviewGoal', 500]]) {
  const input = $(`#${id}`);
  input.value = preferences[key];
  input.addEventListener('change', () => {
    preferences[key] = boundedNumber(input.value, preferences[key], max);
    input.value = preferences[key];
    savePreferences();
    updateOverview();
  });
}
updateOverview();
$('#help-button').addEventListener('click', () => { settingsDialog.close(); openHelp(); });
$('#close-help').addEventListener('click', closeHelp);
$('#start-button').addEventListener('click', closeHelp);
$('#help-dialog').addEventListener('click', event => { if (event.target.id === 'help-dialog') closeHelp(); });
async function loadMore() {
  if (loadingMore) return loadingMore;
  if (!hasMore) return false;
  loadingMore = (async () => {
    const listResponse = await fetch(`/api/search?offset=${fetchedCount}`);
    if (!listResponse.ok) throw new Error('词条列表读取失败');
    const list = await listResponse.json();
    totalWords = list.total;
    $('#progress-track').setAttribute('aria-valuemax', String(totalWords));
    updateProgress();
    const candidates = list.results.map((item, index) => ({ id: item.id, position: fetchedCount + index + 1 }))
      .filter(item => savedRatings[item.id] !== '熟记');
    fetchedCount += list.results.length;
    hasMore = list.results.length > 0 && fetchedCount < totalWords;
    const nextEntries = await Promise.all(candidates.map(async item => {
      const response = await fetch(`/api/lexemes/${item.id}`);
      if (!response.ok) throw new Error('词条内容读取失败');
      const entry = await response.json();
      entry.deckPosition = item.position;
      return entry;
    }));
    const start = entries.length;
    entries.push(...nextEntries);
    const fragment = document.createDocumentFragment();
    for (let index = start; index < entries.length; index++) {
      const rating = savedRatings[entries[index].id] || null;
      viewState.set(entries[index].id, { panel: 'word', rating });
      const item = node('section', 'feed-item');
      item.dataset.lexemeIndex = String(index);
      renderItem(item);
      fragment.append(item);
    }
    canvas.append(fragment);
    return nextEntries.length > 0;
  })();
  try {
    return await loadingMore;
  } finally {
    loadingMore = null;
  }
}

async function loadUntilNext() {
  while (hasMore) {
    if (await loadMore()) return true;
  }
  return false;
}

async function load() {
  try {
    await loadUntilNext();
    if (!entries.length) throw new Error(totalWords ? '本词库的词条都已熟记' : '数据库中没有词条');
    const hashId = Number(location.hash.slice(1));
    const initial = Math.max(0, entries.findIndex(entry => entry.id === hashId));
    canvas.scrollTop = initial * canvas.clientHeight;
    updateActive(initial);
  } catch (error) {
    canvas.replaceChildren(node('p', 'load-error', error.message));
  }
}
load();
