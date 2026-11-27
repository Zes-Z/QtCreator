const $ = selector => document.querySelector(selector);
const viewport = $('#card-viewport');
const canvas = $('#card-content');
let entries = [];
let activePhysical = -1;
let gesture = null;
let wheelAnimating = false;
let wheelCooldownUntil = 0;
let wheelDelta = 0;
const viewState = new Map();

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

function wordHeading(entry) {
  const spelling = primarySpelling(entry);
  const title = node('h1', 'word');
  const reading = readings(entry)[0];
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
  const card = node('div', 'card');
  const top = node('div', 'card-top');
  const spelling = primarySpelling(entry);
  const hasSameSpelling = entries.some(other => other.id !== entry.id && primarySpelling(other) === spelling);
  top.append(node('span', '', 'SINMIN / WORD CARD'));
  top.append(node('span', 'card-tag', hasSameSpelling ? '同表记 · 独立词条' : '日语词条'));
  card.append(top);

  const center = node('div', 'word-center');
  center.append(wordHeading(entry));
  card.append(center);

  const bottom = node('div', 'meaning-area');
  if (!viewState.get(entry.id)?.revealed) {
    const preview = entry.pos_groups.flatMap(group => group.senses)
      .flatMap(sense => sense.examples)[0];
    if (preview) {
      bottom.append(node('div', 'info-caption', '先从语境猜一猜'));
      bottom.append(node('p', 'context-preview', preview.sentence));
    }
    const reveal = node('button', 'reveal-button', '揭晓释义');
    reveal.type = 'button';
    reveal.addEventListener('click', () => {
      viewState.get(entry.id).revealed = true;
      renderLexeme(entry.id);
    });
    bottom.append(reveal, node('p', 'reveal-prompt', '先在心里说出意思，再点击揭晓'));
  } else {
    const senses = node('div', 'senses');
    for (const group of entry.pos_groups) {
      const pos = { noun: 'N', verb: 'V', adjective: 'ADJ', adverb: 'ADV' }[group.part_of_speech]
        || group.part_of_speech.toUpperCase();
      for (const sense of group.senses) {
        const section = node('section', 'sense');
        const zh = sense.definitions.filter(def => def.language === 'zh').map(def => def.definition).join('；');
        const ja = sense.definitions.filter(def => def.language === 'ja').map(def => def.definition).join('；');
        const definition = node('p', 'sense-zh');
        definition.append(node('span', 'pos-prefix', `${pos}：`), document.createTextNode(zh || ja));
        section.append(definition);
        if (zh && ja) section.append(node('p', 'sense-ja', ja));
        if (sense.examples.length) {
          const example = sense.examples[0];
          const quote = node('blockquote', 'example', example.sentence);
          if (example.translation_zh) quote.append(node('small', '', example.translation_zh));
          section.append(quote);
        }
        senses.append(section);
      }
    }
    bottom.append(senses);
    const forms = entry.pos_groups.flatMap(group => group.forms);
    if (forms.length) {
      bottom.append(node('p', 'forms-line', `词形：${forms.map(form => form.form).join(' · ')}`));
    }
  }
  card.append(bottom);
  return card;
}

function renderStory(entry) {
  const card = node('div', 'card side-card');
  const top = node('div', 'card-top');
  top.append(node('span', '', 'LEFT / 词源 · 故事'), node('span', 'card-tag', readings(entry).join(' · ')));
  card.append(top);
  const extension = entry.extensions?.[0];
  card.append(node('h2', 'side-title', extension?.title || '这条词的故事，正在整理。'));
  card.append(node('p', 'side-body', extension?.body || '后续将在这里展示词源、文化背景和记忆提示。'));
  if (extension?.source_url) {
    const link = node('a', 'source-link', '查看内容参考来源');
    link.href = extension.source_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    card.append(link);
  }
  const forms = entry.pos_groups.flatMap(group => group.forms);
  if (forms.length) {
    card.append(node('p', 'side-meta', `相关变形：${forms.map(form => `${form.form}（${form.form_type}）`).join(' · ')}`));
  } else if (entry.relations.length) {
    card.append(node('p', 'side-meta', `词条关系：${entry.relations.map(rel => `${rel.spelling}（${rel.note || rel.relation_type}）`).join(' · ')}`));
  }
  return card;
}

function renderItem(item) {
  const entry = entries[Number(item.dataset.lexemeIndex)];
  item.replaceChildren(viewState.get(entry.id)?.panel === 'story' ? renderStory(entry) : renderWord(entry));
}

function renderLexeme(lexemeId) {
  const index = entries.findIndex(entry => entry.id === lexemeId);
  if (index >= 0) renderItem(physicalItem(index));
}

function physicalItem(index) {
  return canvas.children[index];
}

function updateActive(index) {
  if (index === activePhysical || !entries.length) return;
  activePhysical = index;
  const logical = index % entries.length;
  $('#progress-fill').style.width = `${(logical + 1) / entries.length * 100}%`;
  history.replaceState(null, '', `#${entries[logical].id}`);

}

function onScroll() {
  if (!entries.length) return;
  const index = Math.max(0, Math.min(canvas.children.length - 1,
    Math.round(canvas.scrollTop / canvas.clientHeight)));
  updateActive(index);
}

function moveWord(direction) {
  canvas.scrollBy({ top: direction * canvas.clientHeight, behavior: 'smooth' });
}

function moveWordByWheel(direction) {
  const start = canvas.scrollTop;
  const current = Math.round(start / canvas.clientHeight);
  const targetIndex = Math.max(0, Math.min(canvas.children.length - 1, current + direction));
  wheelDelta = 0;
  if (targetIndex === current && Math.abs(start - current * canvas.clientHeight) < 2) {
    viewport.classList.remove('edge-nudge-up', 'edge-nudge-down');
    void viewport.offsetWidth;
    viewport.classList.add(direction < 0 ? 'edge-nudge-up' : 'edge-nudge-down');
    setTimeout(() => viewport.classList.remove('edge-nudge-up', 'edge-nudge-down'), 220);
    wheelCooldownUntil = performance.now() + 220;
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
canvas.addEventListener('wheel', event => {
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  event.preventDefault();
  if (!entries.length || wheelAnimating || performance.now() < wheelCooldownUntil) return;
  wheelDelta += event.deltaY;
  if (Math.abs(wheelDelta) < 40) return;
  moveWordByWheel(Math.sign(wheelDelta));
}, { passive: false });
viewport.addEventListener('pointerdown', event => {
  if (event.target.closest('button, a')) return;
  gesture = { x: event.clientX, y: event.clientY, id: event.pointerId, type: event.pointerType };
  if (event.pointerType === 'mouse') viewport.setPointerCapture(event.pointerId);
});
viewport.addEventListener('pointerup', event => {
  if (!gesture || gesture.id !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  const type = gesture.type;
  gesture = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 50) return;
  if (Math.abs(dx) > Math.abs(dy) * 1.2) changePanel(dx < 0 ? -1 : 1);
  else if (type === 'mouse' && Math.abs(dy) > Math.abs(dx) * 1.2) moveWord(dy < 0 ? 1 : -1);
});
viewport.addEventListener('pointercancel', () => { gesture = null; });

document.addEventListener('keydown', event => {
  if (!$('#help-dialog').hidden) {
    if (event.key === 'Escape') closeHelp();
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.preventDefault();
  if (event.key === 'ArrowUp') moveWord(-1);
  if (event.key === 'ArrowDown') moveWord(1);
  if (event.key === 'ArrowLeft') changePanel(-1);
  if (event.key === 'ArrowRight') changePanel(1);
  if ((event.key === 'Enter' || event.key === ' ') && document.activeElement === viewport) {
    const item = physicalItem(activePhysical);
    const entry = item && entries[Number(item.dataset.lexemeIndex)];
    const state = entry && viewState.get(entry.id);
    if (state?.panel === 'word' && !state.revealed) {
      state.revealed = true;
      renderLexeme(entry.id);
    }
  }
});

function openHelp() { $('#help-dialog').hidden = false; $('#close-help').focus(); }
function closeHelp() { $('#help-dialog').hidden = true; viewport.focus(); }
$('#help-button').addEventListener('click', openHelp);
$('#close-help').addEventListener('click', closeHelp);
$('#start-button').addEventListener('click', closeHelp);
$('#help-dialog').addEventListener('click', event => { if (event.target.id === 'help-dialog') closeHelp(); });

async function load() {
  try {
    const listResponse = await fetch('/api/search');
    if (!listResponse.ok) throw new Error('词条列表读取失败');
    const list = await listResponse.json();
    entries = await Promise.all(list.results.map(async item => {
      const response = await fetch(`/api/lexemes/${item.id}`);
      if (!response.ok) throw new Error('词条内容读取失败');
      return response.json();
    }));
    if (!entries.length) throw new Error('数据库中没有词条');
    for (const entry of entries) viewState.set(entry.id, { panel: 'word', revealed: false });

    const fragment = document.createDocumentFragment();
    for (let index = 0; index < entries.length; index++) {
      const item = node('section', 'feed-item');
      item.dataset.lexemeIndex = String(index);
      renderItem(item);
      fragment.append(item);
    }
    canvas.replaceChildren(fragment);
    const hashId = Number(location.hash.slice(1));
    const logical = Math.max(0, entries.findIndex(entry => entry.id === hashId));
    canvas.scrollTop = logical * canvas.clientHeight;
    updateActive(logical);
  } catch (error) {
    canvas.replaceChildren(node('p', 'load-error', error.message));
  }
}
load();
