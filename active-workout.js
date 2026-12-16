(() => {
  'use strict';

  const SESSION_KEY = 'form-active-workout-v1';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function number(value, fallback = null) {
    if (value === '' || value === null || value === undefined) return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function nutritionTargets({ weight, unit = 'kg', goal = 'maintain', proteinAfter = true }) {
    const inputWeight = number(weight);
    const weightKg = inputWeight > 0 ? Math.min(500, unit === 'lbs' ? inputWeight * 0.45359237 : inputWeight) : null;
    const settings = {
      cut: { proteinMin: 2.0, proteinMax: 2.2, caloriesPerKg: 25, label: 'Cut' },
      maintain: { proteinMin: 1.6, proteinMax: 1.8, caloriesPerKg: 30, label: 'Maintain' },
      'lean-bulk': { proteinMin: 1.6, proteinMax: 2.0, caloriesPerKg: 33, label: 'Lean Bulk' }
    }[goal] || { proteinMin: 1.6, proteinMax: 1.8, caloriesPerKg: 30, label: 'Maintain' };
    const proteinMin = weightKg === null ? null : Math.round(weightKg * settings.proteinMin);
    const proteinMax = weightKg === null ? null : Math.round(weightKg * settings.proteinMax);
    return {
      weightKg, goal, goalLabel: settings.label, proteinAfter: Boolean(proteinAfter),
      proteinMinPerKg: settings.proteinMin, proteinMaxPerKg: settings.proteinMax,
      proteinMin, proteinMax, proteinTarget: proteinMin === null ? null : Math.round((proteinMin + proteinMax) / 2),
      calories: weightKg === null ? null : Math.max(1200, Math.round(weightKg * settings.caloriesPerKg / 50) * 50),
      postWorkoutMin: proteinAfter ? 25 : 0, postWorkoutMax: proteinAfter ? 40 : 0
    };
  }

  function validSession(session) {
    return session && /^(\d{4})-(\d{2})-(\d{2})$/.test(session.date)
      && Number.isFinite(session.startedAt) && session.startedAt > 0 && session.startedAt <= Date.now() + 60000
      && Date.now() - session.startedAt < 24 * 60 * 60 * 1000;
  }

  function restoreSession() {
    try {
      const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!validSession(session)) return null;
      return {
        version: 1, date: session.date, startedAt: session.startedAt,
        intake: session.intake && typeof session.intake === 'object' ? session.intake : {},
        completed: session.completed && typeof session.completed === 'object' ? session.completed : {},
        performance: session.performance && typeof session.performance === 'object' ? session.performance : {}
      };
    } catch { return null; }
  }

  function persistSession(session) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); }
    catch { /* A live session still works when browser storage is unavailable. */ }
  }

  function clearPersistedSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* Nothing else to clear. */ }
  }

  function formatElapsed(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return hours ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
  }

  function setCount(value) {
    const match = String(value || '').match(/\d+/);
    return match ? Math.max(1, Math.min(100, Number(match[0]))) : 1;
  }

  function targetReps(value) {
    const matches = String(value || '').match(/\d+(?:\.\d+)?/g);
    return matches?.length ? Number(matches[matches.length - 1]) : null;
  }

  function create(adapter) {
    const dialog = $('#workoutLaunch');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let active = restoreSession();
    let timer = null;
    let launchPlayer = null;
    let launchDismissTimer = null;
    let completionTimer = null;
    let finishing = false;
    let currentTargets = null;
    let totalSets = 0;

    function stopLaunch() {
      launchPlayer?.stop();
      launchPlayer = null;
    }

    function showInterface(phase, transition = false) {
      stopLaunch();
      clearTimeout(launchDismissTimer);
      const launch = $('#launchSequence');
      const capsule = $('#capsuleInterface');
      $('#exitToManualLog').hidden = false;
      capsule.hidden = false;
      $('#intakePanel').hidden = phase !== 'intake';
      $('#activeSessionPanel').hidden = phase !== 'active';
      $('#capsulePhaseLabel').textContent = phase === 'active' ? 'Workout in progress' : 'Pre-workout check';
      dialog.setAttribute('aria-labelledby', phase === 'active' ? 'activeSessionTitle' : 'intakeTitle');
      document.body.classList.add('workout-open');
      capsule.classList.remove('is-arriving');
      launch.classList.remove('is-dissolving');
      if (transition && !reducedMotion.matches) {
        launch.hidden = false;
        void launch.offsetWidth;
        launch.classList.add('is-dissolving');
        void capsule.offsetWidth;
        capsule.classList.add('is-arriving');
        launchDismissTimer = setTimeout(() => {
          launch.hidden = true;
          launch.classList.remove('is-dissolving', 'is-launching', 'webgl-ready');
          capsule.classList.remove('is-arriving');
        }, 650);
      } else launch.hidden = true;
    }

    function openDialog() {
      if (!dialog.open) dialog.showModal();
    }

    function closeDialog() {
      stopLaunch();
      clearTimeout(launchDismissTimer);
      clearTimeout(completionTimer);
      clearInterval(timer);
      timer = null;
      document.body.classList.remove('workout-open');
      if (dialog.open) dialog.close();
    }

    function dismissWorkoutOverlay() {
      closeDialog();
      updateStartButton();
    }

    function intakeValues() {
      return {
        weight: $('#intakeBodyWeight').value,
        unit: $('#intakeWeightUnit').value,
        goal: $('#intakeGoal').value,
        proteinAfter: $('input[name="proteinAfter"]:checked')?.value !== 'no'
      };
    }

    function displayTargets(targets, refined = null) {
      currentTargets = targets;
      const protein = refined || targets;
      if (targets.weightKg === null) {
        $('#dailyProteinTarget').innerHTML = `${targets.proteinMinPerKg.toFixed(1)}–${targets.proteinMaxPerKg.toFixed(1)} <small>g/kg</small>`;
        $('#dailyProteinDetail').textContent = 'Add body weight for grams per day';
        $('#calorieGoalTarget').textContent = targets.goalLabel;
        $('#calorieGoalDetail').textContent = 'Add body weight for a planning estimate';
      } else {
        $('#dailyProteinTarget').innerHTML = `${Math.round(protein.proteinTarget)} <small>g/day</small>`;
        $('#dailyProteinDetail').textContent = `${Math.round(protein.proteinMin)}–${Math.round(protein.proteinMax)} g · ${targets.proteinMinPerKg.toFixed(1)}–${targets.proteinMaxPerKg.toFixed(1)} g/kg`;
        $('#calorieGoalTarget').textContent = `~${Math.round(protein.calories).toLocaleString()} kcal`;
        $('#calorieGoalDetail').textContent = `${targets.goalLabel} · broad planning estimate`;
      }
      if (targets.proteinAfter) {
        $('#postWorkoutProteinTarget').innerHTML = '25–40 <small>g</small>';
        $('#postWorkoutProteinDetail').textContent = 'Leucine-rich protein within a practical 0–2 h window';
      } else {
        $('#postWorkoutProteinTarget').textContent = 'Not planned';
        $('#postWorkoutProteinDetail').textContent = 'Prioritize total daily protein at later meals';
      }
    }

    function calculateLocal(showMessage = false) {
      const targets = nutritionTargets(intakeValues());
      displayTargets(targets);
      if (showMessage) {
        $('#nutritionStatus').className = 'form-status success';
        $('#nutritionStatus').textContent = targets.weightKg === null ? 'General targets calculated. Add body weight anytime for personalized grams and calories.' : 'Evidence-based starting targets calculated locally.';
      }
      return targets;
    }

    function validRefinement(raw, local) {
      if (!raw || local.weightKg === null) return null;
      const min = number(raw.proteinMin);
      const max = number(raw.proteinMax);
      const target = number(raw.proteinTarget);
      const calories = number(raw.calories);
      if (![min, max, target, calories].every(Number.isFinite)) return null;
      if (min < 50 || max > 1000 || min > max || target < min || target > max || calories < 1000 || calories > 10000) return null;
      return { proteinMin: min, proteinMax: max, proteinTarget: target, calories, rationale: String(raw.rationale || '').slice(0, 700) };
    }

    async function calculateWithOptionalAI() {
      const local = calculateLocal(true);
      if (!$('#refineNutritionWithAI').checked || !adapter.hasAIKey()) return;
      const button = $('#calculateTargetsButton');
      button.disabled = true;
      button.textContent = 'Refining…';
      $('#nutritionStatus').className = 'form-status info';
      $('#nutritionStatus').textContent = 'Local targets are ready. Requesting optional AI refinement…';
      try {
        const refined = validRefinement(await adapter.refineNutrition(local), local);
        if (!refined) throw new Error('The AI response was outside safe display bounds.');
        displayTargets(local, refined);
        $('#nutritionStatus').className = 'form-status success';
        $('#nutritionStatus').textContent = `AI refinement applied. ${refined.rationale}`;
      } catch (error) {
        $('#nutritionStatus').className = 'form-status error';
        $('#nutritionStatus').textContent = `AI refinement was unavailable; the local evidence-based targets remain active. ${error.message || ''}`;
      } finally {
        button.disabled = false;
        button.textContent = 'Calculate targets';
      }
    }

    function updateTimer() {
      if (!active) return;
      $('#activeWorkoutTimer').textContent = formatElapsed((Date.now() - active.startedAt) / 1000);
    }

    function startTimer() {
      clearInterval(timer);
      updateTimer();
      timer = setInterval(updateTimer, 1000);
    }

    function updateStartButton() {
      $('#startWorkoutButton span').textContent = active ? 'Resume Workout' : 'Start Working Out';
    }

    function startSession(event) {
      event.preventDefault();
      if (!$('#preWorkoutForm').reportValidity()) return;
      const targets = calculateLocal();
      active = {
        version: 1, date: adapter.today(), startedAt: Date.now(), intake: { ...intakeValues(), targets },
        completed: {}, performance: {}
      };
      persistSession(active);
      updateStartButton();
      renderActiveSession();
      showInterface('active');
      startTimer();
      $('#activeSessionTitle').focus?.();
    }

    function buildSetRow(exercise, exerciseIndex, setIndex, timed) {
      const key = `${exerciseIndex}:${setIndex}`;
      const saved = active.performance[key] || {};
      const row = element('div', `session-set-row${active.completed[key] ? ' is-complete' : ''}`);
      row.dataset.setKey = key;
      const checkLabel = element('label', 'set-check-label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'session-set-check';
      checkbox.dataset.setKey = key;
      checkbox.checked = Boolean(active.completed[key]);
      checkbox.setAttribute('aria-label', `Mark ${exercise.name}, set ${setIndex + 1}, complete`);
      const customCheck = element('span', 'set-check-box', '✓');
      checkLabel.append(checkbox, customCheck, element('span', 'set-label', `Set ${setIndex + 1}`));
      row.append(checkLabel);
      if (timed) {
        row.append(element('span', 'timed-target', exercise.reps || 'Timed hold'));
      } else {
        const repsLabel = element('label', 'session-set-input');
        repsLabel.append(element('span', '', 'REPS'));
        const reps = document.createElement('input');
        reps.type = 'number'; reps.min = '0'; reps.max = '10000'; reps.step = '1'; reps.inputMode = 'numeric';
        reps.dataset.performanceReps = key;
        reps.setAttribute('aria-label', `${exercise.name}, set ${setIndex + 1}, actual reps`);
        reps.value = saved.reps ?? targetReps(exercise.reps) ?? '';
        repsLabel.append(reps);
        row.append(repsLabel);
        const weightLabel = element('label', 'session-set-input');
        const unit = adapter.weightUnit();
        weightLabel.append(element('span', '', unit.toUpperCase()));
        const weight = document.createElement('input');
        weight.type = 'number'; weight.min = '0'; weight.max = '10000'; weight.step = unit === 'kg' ? '0.25' : '0.5'; weight.inputMode = 'decimal';
        weight.dataset.performanceWeight = key;
        weight.setAttribute('aria-label', `${exercise.name}, set ${setIndex + 1}, working weight in ${unit}`);
        const workingWeight = adapter.workingWeight(exercise.name);
        weight.value = saved.weight ?? (workingWeight === null ? '' : workingWeight);
        weight.placeholder = '0';
        weightLabel.append(weight);
        row.append(weightLabel);
        savePerformanceInput(reps);
        savePerformanceInput(weight);
      }
      return row;
    }

    function savePerformanceInput(input) {
      const repsKey = input.dataset.performanceReps;
      const weightKey = input.dataset.performanceWeight;
      const key = repsKey || weightKey;
      if (!key || !active) return;
      const record = active.performance[key] || { reps: null, weight: null, unit: adapter.weightUnit() };
      if (repsKey) record.reps = number(input.value);
      if (weightKey) record.weight = number(input.value);
      record.unit = adapter.weightUnit();
      active.performance[key] = record;
    }

    function renderActiveSession() {
      if (!active) return;
      const workout = adapter.workoutForDate(active.date);
      $('#activeSessionTitle').textContent = workout?.title || 'Open workout';
      $('#activeSessionDate').textContent = new Date(`${active.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      const list = $('#activeExerciseList');
      list.replaceChildren();
      totalSets = 0;
      (workout?.exercises || []).forEach((exercise, exerciseIndex) => {
        const card = element('article', 'active-exercise-card');
        const header = element('header', 'active-exercise-header');
        const identity = element('div');
        identity.append(element('span', 'exercise-number-label', `EXERCISE ${String(exerciseIndex + 1).padStart(2, '0')}`), element('h3', '', exercise.name));
        const prescription = element('span', 'active-prescription', `${exercise.sets || '1'} sets · ${exercise.reps || '—'} reps`);
        header.append(identity, prescription);
        card.append(header);
        if (exercise.details) card.append(element('p', 'active-exercise-note', exercise.details));
        const sets = element('div', 'session-set-list');
        const count = setCount(exercise.sets);
        const timed = /\b(?:sec(?:ond)?s?|min(?:ute)?s?)\b/i.test(exercise.reps);
        for (let setIndex = 0; setIndex < count; setIndex += 1) {
          sets.append(buildSetRow(exercise, exerciseIndex, setIndex, timed));
          totalSets += 1;
        }
        card.append(sets);
        list.append(card);
      });
      $('#activeEmptyState').hidden = totalSets > 0;
      $('.session-complete-bar').hidden = totalSets === 0;
      persistSession(active);
      updateProgress();
    }



    function completedCount() {
      return $$('.session-set-check', $('#activeExerciseList')).filter((input) => input.checked).length;
    }

    function updateProgress() {
      if (!active) return;
      const complete = completedCount();
      const percent = totalSets ? Math.round(complete / totalSets * 100) : 0;
      $('#sessionProgressLabel').textContent = `${complete} / ${totalSets} sets complete`;
      $('#sessionProgressPercent').textContent = `${percent}%`;
      $('#sessionProgressBar').style.width = `${percent}%`;
      $('#completeSessionButton').disabled = !totalSets || complete !== totalSets || finishing;
      $('#sessionCompletionHint').textContent = complete === totalSets && totalSets ? 'All sets complete. Logging your session…' : `${totalSets - complete} ${totalSets - complete === 1 ? 'set' : 'sets'} remaining. Stay controlled.`;
    }

    function sessionPayload() {
      const workout = adapter.workoutForDate(active.date);
      const exercises = (workout?.exercises || []).map((exercise, exerciseIndex) => {
        const count = setCount(exercise.sets);
        const sets = Array.from({ length: count }, (_, setIndex) => {
          const record = active.performance[`${exerciseIndex}:${setIndex}`] || {};
          return { reps: number(record.reps), weight: number(record.weight), unit: record.unit === 'kg' ? 'kg' : 'lbs' };
        });
        return { name: exercise.name, sets };
      });
      return {
        date: active.date,
        duration: Math.max(1, Math.min(1440, Math.round((Date.now() - active.startedAt) / 60000))),
        intake: active.intake,
        exercises
      };
    }

    function completeSession() {
      if (!active || finishing || (totalSets > 0 && completedCount() !== totalSets)) return;
      finishing = true;
      clearTimeout(completionTimer);
      const payload = sessionPayload();
      const saved = adapter.completeSession(payload);
      if (!saved) {
        finishing = false;
        updateProgress();
        return;
      }
      active = null;
      clearPersistedSession();
      closeDialog();
      updateStartButton();
      finishing = false;
    }

    function scheduleCompletion() {
      clearTimeout(completionTimer);
      if (totalSets && completedCount() === totalSets) {
        completionTimer = setTimeout(completeSession, reducedMotion.matches ? 0 : 450);
      }
    }

    function exitToManualLog() {
      const date = active?.date || adapter.today();
      const minutes = active ? Math.max(1, Math.min(1440, Math.round((Date.now() - active.startedAt) / 60000))) : null;
      active = null;
      clearPersistedSession();
      closeDialog();
      updateStartButton();
      adapter.openManualLog(date, minutes);
    }

    function openActive() {
      openDialog();
      renderActiveSession();
      showInterface('active');
      startTimer();
    }

    function start() {
      if (active) {
        openActive();
        return;
      }
      finishing = false;
      $('#preWorkoutForm').reset();
      $('#intakeGoal').value = 'maintain';
      $('#intakeWeightUnit').value = adapter.weightUnit();
      $('#nutritionStatus').textContent = '';
      $('#nutritionAiOption').hidden = !adapter.hasAIKey();
      $('#refineNutritionWithAI').checked = false;
      calculateLocal();
      openDialog();
      document.body.classList.add('workout-open');
      if (reducedMotion.matches) {
        showInterface('intake');
        return;
      }
      $('#capsuleInterface').hidden = true;
      $('#capsuleInterface').classList.remove('is-arriving');
      $('#exitToManualLog').hidden = true;
      const workout = adapter.workoutForDate(adapter.today());
      $('#launchWorkoutName').textContent = (workout?.title || 'Your workout starts here').toUpperCase();
      $('#launchExitFlash').style.opacity = '0';
      $('#launchSequence').hidden = false;
      $('#launchSequence').classList.remove('is-launching', 'webgl-ready', 'is-dissolving');
      void $('#launchSequence').offsetWidth;
      $('#launchSequence').classList.add('is-launching');
      launchPlayer = window.FormWorkoutTunnel.play({
        canvas: $('#workoutTunnelCanvas'),
        onComplete: () => showInterface('intake', true),
        onProgress: (progress) => {
          const flash = Math.max(0, (progress - 0.82) / 0.18);
          $('#launchExitFlash').style.opacity = String(flash * flash);
        }
      });
    }

    function bindEvents() {
      $('#preWorkoutForm').addEventListener('submit', startSession);
      $('#calculateTargetsButton').addEventListener('click', calculateWithOptionalAI);
      ['#intakeBodyWeight', '#intakeWeightUnit', '#intakeGoal'].forEach((selector) => $(selector).addEventListener('input', () => calculateLocal()));
      $$('input[name="proteinAfter"]').forEach((input) => input.addEventListener('change', () => calculateLocal()));
      $('#exitToManualLog').addEventListener('click', exitToManualLog);
      $('#closeWorkoutOverlay').addEventListener('click', dismissWorkoutOverlay);
      $('#skipWorkoutLaunch').addEventListener('click', () => showInterface('intake', true));
      $('#completeSessionButton').addEventListener('click', completeSession);
      $('#finishOpenWorkout').addEventListener('click', completeSession);
      dialog.addEventListener('cancel', (event) => { event.preventDefault(); exitToManualLog(); });
      $('#activeExerciseList').addEventListener('change', (event) => {
        const checkbox = event.target.closest('.session-set-check');
        if (!checkbox || !active) return;
        const key = checkbox.dataset.setKey;
        active.completed[key] = checkbox.checked;
        checkbox.closest('.session-set-row').classList.toggle('is-complete', checkbox.checked);
        persistSession(active);
        updateProgress();
        scheduleCompletion();
      });
      $('#activeExerciseList').addEventListener('input', (event) => {
        if (!event.target.matches('[data-performance-reps], [data-performance-weight]')) return;
        savePerformanceInput(event.target);
        persistSession(active);
      });
      updateStartButton();
    }

    bindEvents();
    return { start };
  }

  window.FormActiveWorkout = { create, nutritionTargets };
})();
