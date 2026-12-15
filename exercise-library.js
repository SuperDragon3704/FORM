(() => {
  'use strict';

  const DATA_URL = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json';
  const CACHE_KEY = 'form-exercise-library-v1';
  const DB_NAME = 'form-exercise-library';
  const DB_STORE = 'datasets';
  const CACHE_AGE = 7 * 24 * 60 * 60 * 1000;
  const PAGE_SIZE = 48;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function text(value, max = 300) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
  }

  function title(value) {
    return String(value || '').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function normalize(value) {
    return String(value || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function sanitizeExercise(raw) {
    if (!raw || !text(raw.name, 160) || !text(raw.id, 180)) return null;
    const strings = (values, max) => (Array.isArray(values) ? values.slice(0, max).map((value) => text(value, 1200)).filter(Boolean) : []);
    return {
      id: text(raw.id, 180), name: text(raw.name, 160), level: text(raw.level, 30),
      equipment: text(raw.equipment, 50) || 'other', category: text(raw.category, 50),
      mechanic: text(raw.mechanic, 30), primaryMuscles: strings(raw.primaryMuscles, 12),
      secondaryMuscles: strings(raw.secondaryMuscles, 20), instructions: strings(raw.instructions, 30)
    };
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Cache database blocked'));
    });
  }

  async function readIndexedCache() {
    const db = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(CACHE_KEY);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }

  async function writeIndexedCache(value) {
    const db = await openDatabase();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(DB_STORE, 'readwrite');
        transaction.objectStore(DB_STORE).put(value, CACHE_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  }

  function validCache(cache) {
    return cache && Number.isFinite(cache.savedAt) && Array.isArray(cache.exercises) && cache.exercises.length > 0;
  }

  async function readCache() {
    try {
      const cached = await readIndexedCache();
      if (validCache(cached)) return cached;
    } catch { /* Fall back to localStorage below. */ }
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      return validCache(cached) ? cached : null;
    } catch { return null; }
  }

  async function writeCache(exercises) {
    const cache = { savedAt: Date.now(), source: DATA_URL, exercises };
    try {
      await writeIndexedCache(cache);
      return 'IndexedDB';
    } catch {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
        return 'localStorage';
      } catch { return ''; }
    }
  }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function anatomyMarkup(view) {
    const front = view === 'front';
    const base = `<circle cx="110" cy="35" r="25"/><path d="M91 61 82 88 70 104 55 167 45 236 55 290 67 349 72 441 83 493 99 493 104 402 110 324 116 402 121 493 137 493 148 441 153 349 165 290 175 236 165 167 150 104 138 88 129 61Z"/><path d="M78 102 52 112 34 176 19 244 29 250 51 190 67 156M142 102l26 10 18 64 15 68-10 6-22-60-16 34"/>`;
    const regions = front ? `
      <g class="muscle-region" data-muscle="neck" tabindex="0" role="button"><path d="M96 58h28l5 29-19 12-19-12Z"/></g>
      <g class="muscle-region" data-muscle="shoulders" tabindex="0" role="button"><path d="M84 91Q64 88 57 113l12 25 17-29Z"/><path d="M136 91q20-3 27 22l-12 25-17-29Z"/></g>
      <g class="muscle-region" data-muscle="chest" tabindex="0" role="button"><path d="M87 96q22-9 22 4v38q-25 2-35-18Z"/><path d="M133 96q-22-9-22 4v38q25 2 35-18Z"/></g>
      <g class="muscle-region" data-muscle="biceps" tabindex="0" role="button"><path d="M57 132q-13 7-17 46l17 5 16-43Z"/><path d="M163 132q13 7 17 46l-17 5-16-43Z"/></g>
      <g class="muscle-region" data-muscle="forearms" tabindex="0" role="button"><path d="m39 181-15 59 12 7 20-61Z"/><path d="m181 181 15 59-12 7-20-61Z"/></g>
      <g class="muscle-region" data-muscle="abdominals" tabindex="0" role="button"><path d="M91 143h38l8 79-27 23-27-23Z"/><path d="M110 146v88M88 169h44M86 195h48" class="muscle-detail"/></g>
      <g class="muscle-region" data-muscle="abductors" tabindex="0" role="button"><path d="m82 226-16 52 18 19 19-56Z"/><path d="m138 226 16 52-18 19-19-56Z"/></g>
      <g class="muscle-region" data-muscle="adductors" tabindex="0" role="button"><path d="m103 239-13 67 17 20 3-75Z"/><path d="m117 239 13 67-17 20-3-75Z"/></g>
      <g class="muscle-region" data-muscle="quadriceps" tabindex="0" role="button"><path d="M82 250q-15 39-9 100l27 21 7-106Z"/><path d="M138 250q15 39 9 100l-27 21-7-106Z"/></g>
      <g class="muscle-region" data-muscle="calves" tabindex="0" role="button"><path d="m76 362-5 70 13 45 14-8-2-100Z"/><path d="m144 362 5 70-13 45-14-8 2-100Z"/></g>` : `
      <g class="muscle-region" data-muscle="neck" tabindex="0" role="button"><path d="M96 58h28l5 29-19 12-19-12Z"/></g>
      <g class="muscle-region" data-muscle="traps" tabindex="0" role="button"><path d="m91 83-27 18 35 51 11-45 11 45 35-51-27-18-19 24Z"/></g>
      <g class="muscle-region" data-muscle="shoulders" tabindex="0" role="button"><path d="M84 91Q64 88 57 113l12 25 17-29Z"/><path d="M136 91q20-3 27 22l-12 25-17-29Z"/></g>
      <g class="muscle-region" data-muscle="triceps" tabindex="0" role="button"><path d="M57 132q-13 7-17 46l17 5 16-43Z"/><path d="M163 132q13 7 17 46l-17 5-16-43Z"/></g>
      <g class="muscle-region" data-muscle="forearms" tabindex="0" role="button"><path d="m39 181-15 59 12 7 20-61Z"/><path d="m181 181 15 59-12 7-20-61Z"/></g>
      <g class="muscle-region" data-muscle="lats" tabindex="0" role="button"><path d="m77 126-10 64 33 43 8-72Z"/><path d="m143 126 10 64-33 43-8-72Z"/></g>
      <g class="muscle-region" data-muscle="middle back" tabindex="0" role="button"><path d="m99 112-17 48 28 24 28-24-17-48-11 25Z"/></g>
      <g class="muscle-region" data-muscle="lower back" tabindex="0" role="button"><path d="m91 185-12 52 31 16 31-16-12-52-19 35Z"/></g>
      <g class="muscle-region" data-muscle="glutes" tabindex="0" role="button"><path d="M80 239q-11 25 4 57l25-12-1-43Z"/><path d="M140 239q11 25-4 57l-25-12 1-43Z"/></g>
      <g class="muscle-region" data-muscle="abductors" tabindex="0" role="button"><path d="m78 244-13 55 16 16 10-55Z"/><path d="m142 244 13 55-16 16-10-55Z"/></g>
      <g class="muscle-region" data-muscle="hamstrings" tabindex="0" role="button"><path d="M82 291q-12 35-5 81l24-4 7-79Z"/><path d="M138 291q12 35 5 81l-24-4-7-79Z"/></g>
      <g class="muscle-region" data-muscle="calves" tabindex="0" role="button"><path d="m77 367-7 65 14 45 14-8-2-99Z"/><path d="m143 367 7 65-14 45-14-8 2-99Z"/></g>`;
    return `<svg viewBox="0 0 220 510" role="group" aria-label="${front ? 'Front' : 'Back'} anatomical muscle diagram"><g class="body-base">${base}</g>${regions}</svg>`;
  }

  const CURATED_DEMOS = [
    { pattern: /bench press/i, label: 'Barbell bench press', url: 'https://www.youtube.com/watch?v=SCVCLChPQFY' },
    { pattern: /deadlift/i, label: 'Deadlift', url: 'https://www.youtube.com/watch?v=op9kVnSso6Q' },
    { pattern: /squat/i, label: 'Squat', url: 'https://www.youtube.com/watch?v=Dy28eq2PjcM' },
    { pattern: /military press|overhead press|shoulder press/i, label: 'Overhead press', url: 'https://www.youtube.com/watch?v=2yjwXTZQDDI' },
    { pattern: /bent over.*row|barbell row/i, label: 'Barbell row', url: 'https://www.youtube.com/watch?v=FWJR5Ve8bnQ' },
    { pattern: /^pull ?ups?$/i, label: 'Pull-up', url: 'https://www.youtube.com/watch?v=eGo4IYlbE5g' }
  ];

  function commonMistakes(exercise) {
    const name = exercise.name;
    if (/bench press/i.test(name)) return ['Bouncing the bar off the chest or losing upper-back tightness.', 'Flaring the elbows aggressively or letting the wrists fold back.', 'Lifting the hips instead of keeping a stable, controlled setup.'];
    if (/deadlift/i.test(name)) return ['Yanking the bar before building tension through the legs and lats.', 'Rounding the lower back or letting the bar drift away from the body.', 'Overextending the lower back instead of finishing tall with the glutes.'];
    if (/squat/i.test(name)) return ['Letting the knees collapse inward or the heels lift off the floor.', 'Rushing the descent and losing a braced, neutral trunk.', 'Changing depth dramatically as the load gets heavier.'];
    if (/military press|overhead press|shoulder press/i.test(name)) return ['Leaning back excessively to turn the press into an incline press.', 'Flaring the elbows and ribs instead of keeping a braced torso.', 'Pressing the weight around the head rather than clearing a safe path.'];
    if (/row/i.test(name)) return ['Using hip momentum to move a load that cannot be controlled.', 'Pulling toward the neck instead of the torso with stable shoulders.', 'Losing the brace or changing torso angle on every repetition.'];
    if (/curl/i.test(name)) return ['Swinging the torso or driving the elbows far forward for momentum.', 'Dropping the weight quickly instead of controlling the lowering phase.', 'Bending the wrists instead of keeping them stacked and comfortable.'];
    if (/lunge|split squat/i.test(name)) return ['Taking a stance so narrow that balance becomes the limiting factor.', 'Letting the front knee collapse inward relative to the toes.', 'Bouncing out of the bottom instead of controlling the transition.'];
    if (/plank/i.test(name)) return ['Letting the hips sag or raising them to make the hold easier.', 'Holding the breath instead of breathing while maintaining a brace.', 'Continuing after losing position rather than ending the set cleanly.'];
    if (exercise.category === 'stretching') return ['Forcing a painful range or bouncing aggressively into the stretch.', 'Holding the breath instead of relaxing into a controlled position.', 'Chasing intensity rather than a mild, sustainable stretching sensation.'];
    return ['Using momentum or shortening the range just to complete more reps.', 'Rushing the lowering phase instead of maintaining control.', 'Ignoring sharp pain, dizziness, or technique breakdown—stop and reassess.'];
  }

  function create(adapter) {
    let exercises = [];
    let filtered = [];
    let visibleCount = PAGE_SIZE;
    let selectedExercise = null;
    let loadingPromise = null;
    let searchTimer = null;
    let cacheSource = '';

    function setStatus(message, error = false) {
      const status = $('#exerciseLibraryStatus');
      status.textContent = message;
      status.classList.toggle('error', error);
    }

    function prepare(list) {
      exercises = list.map(sanitizeExercise).filter(Boolean).map((exercise) => ({
        ...exercise,
        searchText: normalize([exercise.name, exercise.equipment, exercise.level, ...exercise.primaryMuscles, ...exercise.secondaryMuscles].join(' '))
      }));
      $('#exerciseDatasetCount').textContent = exercises.length.toLocaleString();
      populateFilters();
      applyFilters();
    }

    function populateFilters() {
      const muscle = $('#muscleFilter');
      const equipment = $('#equipmentFilter');
      const previousMuscle = muscle.value;
      const previousEquipment = equipment.value;
      const muscles = [...new Set(exercises.flatMap((exercise) => exercise.primaryMuscles))].sort();
      const equipmentValues = [...new Set(exercises.map((exercise) => exercise.equipment))].sort();
      muscle.replaceChildren(new Option('All muscles', ''));
      equipment.replaceChildren(new Option('All equipment', ''));
      muscles.forEach((value) => muscle.add(new Option(title(value), value)));
      equipmentValues.forEach((value) => equipment.add(new Option(title(value), value)));
      muscle.value = muscles.includes(previousMuscle) ? previousMuscle : '';
      equipment.value = equipmentValues.includes(previousEquipment) ? previousEquipment : '';
    }

    function applyFilters() {
      const tokens = normalize($('#exerciseSearch').value).split(' ').filter(Boolean);
      const muscle = $('#muscleFilter').value;
      const equipment = $('#equipmentFilter').value;
      const level = $('#difficultyFilter').value;
      filtered = exercises.filter((exercise) => (!muscle || exercise.primaryMuscles.includes(muscle) || exercise.secondaryMuscles.includes(muscle))
        && (!equipment || exercise.equipment === equipment) && (!level || exercise.level === level)
        && tokens.every((token) => exercise.searchText.includes(token)));
      visibleCount = PAGE_SIZE;
      renderCards();
    }

    function renderCards() {
      const grid = $('#exerciseGrid');
      grid.setAttribute('aria-busy', 'false');
      grid.replaceChildren();
      if (!filtered.length) {
        const empty = element('div', 'library-empty');
        empty.append(element('strong', '', 'No exercises match those filters.'), element('p', '', 'Try a broader search or clear one of the filters.'));
        grid.append(empty);
      }
      filtered.slice(0, visibleCount).forEach((exercise, index) => {
        const card = element('button', 'exercise-card');
        card.type = 'button';
        card.dataset.exerciseId = exercise.id;
        card.setAttribute('aria-label', `View ${exercise.name} form and anatomy`);
        const top = element('span', 'exercise-card-top');
        top.append(element('span', 'exercise-card-number', String(index + 1).padStart(2, '0')), element('span', `level-badge ${exercise.level}`, title(exercise.level || 'All levels')));
        const heading = element('span', 'exercise-card-title', exercise.name);
        const muscles = element('span', 'exercise-card-muscles', exercise.primaryMuscles.map(title).join(' · ') || 'Full body');
        const footer = element('span', 'exercise-card-footer');
        footer.append(element('span', '', title(exercise.equipment)), element('span', 'exercise-card-arrow', '↗'));
        card.append(top, heading, muscles, footer);
        grid.append(card);
      });
      $('#exerciseResultCount').textContent = filtered.length ? `Showing ${Math.min(visibleCount, filtered.length)} of ${filtered.length} exercises` : '';
      $('#loadMoreExercises').hidden = visibleCount >= filtered.length;
    }

    async function fetchDataset() {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      try {
        setStatus('Fetching the open-source exercise dataset…');
        $('#exerciseGrid').setAttribute('aria-busy', 'true');
        const response = await fetch(DATA_URL, { signal: controller.signal, cache: 'no-cache' });
        if (!response.ok) throw new Error(`Dataset request failed (${response.status})`);
        const data = await response.json();
        if (!Array.isArray(data) || !data.length) throw new Error('The dataset did not contain exercises.');
        prepare(data);
        cacheSource = await writeCache(exercises.map(({ searchText, ...exercise }) => exercise));
        setStatus(`${exercises.length} exercises ready${cacheSource ? ` · cached in ${cacheSource}` : ''}.`);
      } catch (error) {
        const message = error.name === 'AbortError' ? 'The dataset request timed out.' : 'Could not fetch the exercise dataset.';
        setStatus(`${message} ${exercises.length ? 'Showing the saved offline cache.' : 'Check your connection and use Refresh data.'}`, true);
        if (!exercises.length) {
          const grid = $('#exerciseGrid');
          grid.setAttribute('aria-busy', 'false');
          grid.replaceChildren();
          const empty = element('div', 'library-empty library-load-error');
          empty.append(element('strong', '', 'The library could not be loaded.'), element('p', '', 'Your plan is unaffected. Reconnect, then select Refresh data.'));
          const retry = element('button', 'button button-secondary button-small', 'Retry loading');
          retry.type = 'button';
          retry.addEventListener('click', () => loadLibrary(true));
          empty.append(retry);
          grid.append(empty);
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    async function loadLibrary(force = false) {
      if (loadingPromise) return loadingPromise;
      loadingPromise = (async () => {
        if (!exercises.length) {
          setStatus('Checking the offline exercise cache…');
          const cached = await readCache();
          if (cached) {
            prepare(cached.exercises);
            cacheSource = 'offline cache';
            setStatus(`${exercises.length} exercises loaded from the offline cache.`);
            if (!force && Date.now() - cached.savedAt < CACHE_AGE) return;
          }
        } else if (!force) return;
        await fetchDataset();
      })();
      try { return await loadingPromise; }
      finally { loadingPromise = null; }
    }

    function highlightMuscles() {
      if (!selectedExercise) return;
      const primary = new Set(selectedExercise.primaryMuscles);
      const secondary = new Set(selectedExercise.secondaryMuscles.filter((muscle) => !primary.has(muscle)));
      $$('.muscle-region', $('#exerciseDetailDialog')).forEach((region) => {
        const muscle = region.dataset.muscle;
        const role = primary.has(muscle) ? 'primary' : secondary.has(muscle) ? 'secondary' : '';
        region.classList.toggle('is-primary', role === 'primary');
        region.classList.toggle('is-secondary', role === 'secondary');
        region.classList.toggle('is-muted', !role);
        region.setAttribute('aria-label', `${title(muscle)}${role ? `, ${role === 'primary' ? 'primary target' : 'secondary stabilizer'}` : ''}`);
      });
    }

    function populateRoutineDays() {
      const select = $('#routineDaySelect');
      const routines = adapter.getRoutines();
      select.replaceChildren();
      routines.forEach((routine) => select.add(new Option(`${routine.label} — ${routine.title}`, routine.key)));
      select.disabled = !routines.length;
      $('#addExerciseToRoutine').disabled = !routines.length;
      if (!routines.length) select.add(new Option('Add a workout day to your plan first', ''));
    }

    function openExercise(id) {
      selectedExercise = exercises.find((exercise) => exercise.id === id);
      if (!selectedExercise) return;
      $('#exerciseDetailTitle').textContent = selectedExercise.name;
      $('#exerciseDetailKicker').textContent = `${selectedExercise.category || 'exercise'} / ${selectedExercise.mechanic || 'movement'}`.toUpperCase();
      const tags = $('#exerciseDetailTags');
      tags.replaceChildren();
      [title(selectedExercise.level), title(selectedExercise.equipment), ...selectedExercise.primaryMuscles.map(title)].filter(Boolean).forEach((value) => tags.append(element('span', '', value)));
      const cues = $('#exerciseFormCues');
      cues.replaceChildren();
      selectedExercise.instructions.forEach((instruction) => cues.append(element('li', '', instruction)));
      if (!selectedExercise.instructions.length) cues.append(element('li', '', 'Set up with a stable position, move through a comfortable controlled range, and stop if technique or symptoms change.'));
      const mistakes = $('#exerciseMistakes');
      mistakes.replaceChildren();
      commonMistakes(selectedExercise).forEach((mistake) => mistakes.append(element('li', '', mistake)));
      const query = encodeURIComponent(`${selectedExercise.name} proper form tutorial`).replace(/%20/g, '+');
      $('#watchFormDemo').href = `https://www.youtube.com/results?search_query=${query}`;
      $('#watchFormDemo').setAttribute('aria-label', `Watch ${selectedExercise.name} proper form demonstrations on YouTube`);
      const curated = CURATED_DEMOS.find((demo) => demo.pattern.test(selectedExercise.name));
      const curatedLink = $('#curatedFormDemo');
      curatedLink.hidden = !curated;
      if (curated) {
        curatedLink.href = curated.url;
        curatedLink.textContent = `Curated ${curated.label} tutorial ↗`;
      }
      $('#routineAddStatus').textContent = '';
      populateRoutineDays();
      highlightMuscles();
      showAnatomy('front');
      const dialog = $('#exerciseDetailDialog');
      if (!dialog.open) dialog.showModal();
    }

    function showAnatomy(view) {
      $('#frontMuscleDiagram').hidden = view !== 'front';
      $('#backMuscleDiagram').hidden = view !== 'back';
      $$('[data-anatomy-view]').forEach((button) => {
        const active = button.dataset.anatomyView === view;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      });
      $('#muscleSelection').textContent = 'Select a highlighted muscle to inspect its role.';
    }



    function inspectMuscle(region) {
      if (!selectedExercise) return;
      const muscle = region.dataset.muscle;
      const role = selectedExercise.primaryMuscles.includes(muscle) ? 'Primary target' : selectedExercise.secondaryMuscles.includes(muscle) ? 'Secondary stabilizer' : 'Not a listed target for this exercise';
      $('#muscleSelection').textContent = `${title(muscle)} — ${role}`;
      $$('.muscle-region.is-selected', $('#exerciseDetailDialog')).forEach((item) => item.classList.remove('is-selected'));
      region.classList.add('is-selected');
    }

    function addSelectedExercise() {
      if (!selectedExercise) return;
      const routineKey = $('#routineDaySelect').value;
      const sets = Math.max(1, Math.min(20, Math.floor(Number($('#libraryExerciseSets').value) || 3)));
      const reps = text($('#libraryExerciseReps').value, 30) || '8-12';
      const added = adapter.addExercise({ name: selectedExercise.name, sets: String(sets), reps, details: `${title(selectedExercise.equipment)} · ${title(selectedExercise.level)}` }, routineKey);
      if (!added) {
        $('#routineAddStatus').textContent = 'Choose a valid workout day first.';
        return;
      }
      $('#routineAddStatus').textContent = `${selectedExercise.name} was added to your plan.`;
      adapter.showToast(`${selectedExercise.name} added to your routine.`);
    }

    function bindEvents() {
      let activated = false;
      $('#exerciseSearch').addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(applyFilters, 90);
      });
      ['#muscleFilter', '#equipmentFilter', '#difficultyFilter'].forEach((selector) => $(selector).addEventListener('change', applyFilters));
      $('#clearExerciseFilters').addEventListener('click', () => {
        $('#exerciseSearch').value = '';
        $('#muscleFilter').value = '';
        $('#equipmentFilter').value = '';
        $('#difficultyFilter').value = '';
        applyFilters();
        $('#exerciseSearch').focus();
      });
      $('#refreshExerciseLibrary').addEventListener('click', () => loadLibrary(true));
      $('#loadMoreExercises').addEventListener('click', () => { visibleCount += PAGE_SIZE; renderCards(); });
      $('#exerciseGrid').addEventListener('click', (event) => {
        const card = event.target.closest('[data-exercise-id]');
        if (card) openExercise(card.dataset.exerciseId);
      });
      $('#frontMuscleDiagram').innerHTML = anatomyMarkup('front');
      $('#backMuscleDiagram').innerHTML = anatomyMarkup('back');
      $$('[data-anatomy-view]').forEach((button) => button.addEventListener('click', () => showAnatomy(button.dataset.anatomyView)));
      $('#exerciseDetailDialog').addEventListener('click', (event) => {
        const region = event.target.closest('.muscle-region');
        if (region) inspectMuscle(region);
      });
      $('#exerciseDetailDialog').addEventListener('keydown', (event) => {
        const region = event.target.closest('.muscle-region');
        if (region && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          inspectMuscle(region);
        }
      });
      $('#addExerciseToRoutine').addEventListener('click', addSelectedExercise);
      return () => { if (!activated) { activated = true; loadLibrary(); } };
    }

    const activate = bindEvents();
    return { activate, refresh: () => loadLibrary(true) };
  }

  window.FormExerciseLibrary = { create };
})();
