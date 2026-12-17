(() => {
  'use strict';

  // Supabase cloud sync is optional. Paste your project URL and public anon key below,
  // run supabase-schema.sql in the Supabase SQL Editor, then reload. Blank = guest mode.
  const SUPABASE_URL = 'https://djzgmqqbceapflldhfyu.supabase.co'.trim();
  const SUPABASE_ANON_KEY = 'sb_publishable_cx8ClBjsAuSN6Mfu3J1IGA_yDeB38eM'.trim();
  const AUTH_REDIRECT_URL = 'https://superdragon3704.github.io/FORM/';

  const STORAGE_KEY = 'form-workout-tracker-v1';
  const API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
  const AI_MODEL = 'moonshotai/kimi-k3.1-pro';
  const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const Progression = window.FormProgression;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  let state = loadState();
  let selectedDate = toISO(new Date());
  let viewDate = startOfMonth(fromISO(selectedDate));
  let activeView = 'calendar';
  let toastTimer;
  let supabaseClient = null;
  let supabaseInitError = '';
  let currentUser = null;
  let syncTimer = null;
  let syncInFlight = false;
  let syncQueued = false;
  let exerciseLibrary = null;
  let workoutLauncher = null;
  let progressionChartMode = 'volume';
  let progressionChartExercise = '';
  let progressionChartData = { points: [], unit: 'lbs' };
  let progressionChartPoints = [];
  let progressionChartHover = -1;
  let restTimerInterval = null;
  let restTimerEndsAt = 0;
  let restTimerRemaining = 90;
  let restTimerDuration = 90;
  let restTimerRunning = false;
  let restAudioContext = null;
  const notifiedPRs = new Map();

  function emptySchedule() {
    return { weekdays: {}, dates: {}, cycle: null };
  }

  function defaultState() {
    return {
      version: 2,
      updatedAt: null,
      schedule: emptySchedule(),
      logs: {},
      weights: {},
      weightHistory: [],
      settings: { useAI: false, apiKey: '', provider: 'nvidia', geminiApiKey: '', geminiModel: DEFAULT_GEMINI_MODEL, weightUnit: 'lbs', restDuration: 90 }
    };
  }

  function cleanText(value, maxLength = 5000) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
  }

  function isISO(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const date = fromISO(value);
    return !Number.isNaN(date.getTime()) && toISO(date) === value;
  }

  function fromISO(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(year, month - 1, day, 12);
  }

  function toISO(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function addDays(date, amount) {
    const result = new Date(date);
    result.setDate(result.getDate() + amount);
    return result;
  }

  function startOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1, 12);
  }

  function normalizeWorkout(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const title = cleanText(raw.title || raw.name || raw.workout || 'Workout', 100) || 'Workout';
    const sourceExercises = Array.isArray(raw.exercises) ? raw.exercises : [];
    const exercises = sourceExercises.map((exercise) => {
      if (typeof exercise === 'string') return parseExerciseLine(exercise);
      if (!exercise || typeof exercise !== 'object') return null;
      const name = cleanText(exercise.name || exercise.exercise, 160);
      if (!name) return null;
      return {
        name,
        sets: cleanText(String(exercise.sets ?? ''), 30),
        reps: cleanText(String(exercise.reps ?? ''), 60),
        details: cleanText(exercise.details || exercise.notes || exercise.note, 300)
      };
    }).filter(Boolean).slice(0, 100);
    if (!exercises.length && /^(rest|recovery|day off|off day)\b/i.test(title)) return null;
    return {
      title,
      focus: cleanText(raw.focus || raw.target || raw.category, 140),
      exercises,
      notes: cleanText(raw.notes || raw.description, 3000)
    };
  }

  function normalizeSchedule(raw) {
    const schedule = emptySchedule();
    if (!raw || typeof raw !== 'object') return schedule;
    Object.entries(raw.weekdays || {}).forEach(([day, workout]) => {
      const key = String(Number(day));
      if (Number(day) >= 0 && Number(day) <= 6) schedule.weekdays[key] = normalizeWorkout(workout);
    });
    Object.entries(raw.dates || {}).forEach(([date, workout]) => {
      if (isISO(date)) schedule.dates[date] = workout === null ? null : normalizeWorkout(workout);
    });
    if (raw.cycle && isISO(raw.cycle.anchorDate) && Array.isArray(raw.cycle.days)) {
      const days = raw.cycle.days.slice(0, 366).map((workout) => workout === null ? null : normalizeWorkout(workout));
      if (days.length) schedule.cycle = { anchorDate: raw.cycle.anchorDate, days };
    }
    return schedule;
  }

  function sanitizePerformance(rawExercises) {
    if (!Array.isArray(rawExercises)) return [];
    return rawExercises.slice(0, 100).map((exercise) => {
      const name = cleanText(exercise?.name, 160);
      if (!name) return null;
      return {
        name,
        sets: (Array.isArray(exercise.sets) ? exercise.sets : []).slice(0, 100).map((set) => {
          const reps = set?.reps === null || set?.reps === '' || !Number.isFinite(Number(set?.reps)) ? null : Math.max(0, Math.min(10000, Number(set.reps)));
          const weight = set?.weight === null || set?.weight === '' || !Number.isFinite(Number(set?.weight)) ? null : Math.max(0, Math.min(10000, Number(set.weight)));
          return { reps, weight, unit: set?.unit === 'kg' ? 'kg' : 'lbs' };
        })
      };
    }).filter(Boolean);
  }

  function sanitizeState(raw) {
    const clean = defaultState();
    if (!raw || typeof raw !== 'object') return clean;
    clean.updatedAt = cleanText(raw.updatedAt, 50) || null;
    clean.schedule = normalizeSchedule(raw.schedule);
    Object.entries(raw.logs || {}).forEach(([date, log]) => {
      const duration = Number(log?.duration);
      if (isISO(date) && log && Number.isFinite(duration) && duration > 0 && duration <= 1440) {
        clean.logs[date] = {
          duration: Math.round(duration),
          notes: cleanText(log.notes, 3000),
          completedAt: cleanText(log.completedAt, 50) || new Date().toISOString(),
          routineKey: cleanText(log.routineKey, 180),
          routineTitle: cleanText(log.routineTitle, 100),
          exercises: sanitizePerformance(log.exercises)
        };
      }
    });
    Object.entries(raw.weights || {}).forEach(([key, record]) => {
      const value = Number(record?.value);
      const cleanKey = Progression.exerciseKey(key);
      if (cleanKey && record?.value !== null && record?.value !== '' && Number.isFinite(value) && value >= 0 && value <= 10000) {
        clean.weights[cleanKey] = { name: cleanText(record.name, 160), value, unit: record.unit === 'kg' ? 'kg' : 'lbs', updatedAt: cleanText(record.updatedAt, 50) };
      }
    });
    clean.weightHistory = (Array.isArray(raw.weightHistory) ? raw.weightHistory : []).slice(-5000).map((record) => {
      const weight = Number(record?.weight);
      const key = Progression.exerciseKey(record?.exerciseKey || record?.name);
      if (!key || record?.weight === null || record?.weight === '' || !Number.isFinite(weight) || weight < 0 || weight > 10000) return null;
      return { exerciseKey: key, name: cleanText(record.name, 160), date: cleanText(record.date, 50), weight, unit: record.unit === 'kg' ? 'kg' : 'lbs', source: record.source === 'working' ? 'working' : 'session' };
    }).filter(Boolean);
    clean.settings.useAI = Boolean(raw.settings?.useAI);
    clean.settings.apiKey = cleanText(raw.settings?.apiKey, 500);
    clean.settings.provider = raw.settings?.provider === 'gemini' ? 'gemini' : 'nvidia';
    clean.settings.geminiApiKey = cleanText(raw.settings?.geminiApiKey, 500);
    clean.settings.geminiModel = cleanText(raw.settings?.geminiModel, 120) || DEFAULT_GEMINI_MODEL;
    clean.settings.weightUnit = raw.settings?.weightUnit === 'kg' ? 'kg' : 'lbs';
    const restDuration = Number(raw.settings?.restDuration);
    clean.settings.restDuration = Number.isFinite(restDuration) ? Math.max(15, Math.min(3600, Math.round(restDuration))) : 90;
    return clean;
  }

  function loadState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? sanitizeState(JSON.parse(saved)) : defaultState();
    } catch (error) {
      console.warn('Could not restore saved tracker data:', error);
      return defaultState();
    }
  }

  function saveState({ cloud = true, touch = true } = {}) {
    try {
      if (touch) state.updatedAt = new Date().toISOString();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (cloud) queueCloudSync();
      return true;
    } catch (error) {
      showToast('Storage is full or unavailable. Export your data and try again.', true);
      return false;
    }
  }

  function hasSchedule() {
    const { weekdays, dates, cycle } = state.schedule;
    return Object.values(weekdays).some(Boolean) || Object.values(dates).some(Boolean) || Boolean(cycle?.days.some(Boolean));
  }

  function workoutForDate(iso, schedule = state.schedule) {
    if (Object.prototype.hasOwnProperty.call(schedule.dates, iso)) return schedule.dates[iso];
    if (schedule.cycle?.days.length) {
      const elapsed = Math.round((fromISO(iso) - fromISO(schedule.cycle.anchorDate)) / 86400000);
      const index = ((elapsed % schedule.cycle.days.length) + schedule.cycle.days.length) % schedule.cycle.days.length;
      return schedule.cycle.days[index] || null;
    }
    return schedule.weekdays[String(fromISO(iso).getDay())] || null;
  }

  function statusForDate(iso) {
    if (state.logs[iso]) return 'complete';
    return workoutForDate(iso) ? 'planned' : 'rest';
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#icon-${name}`);
    svg.append(use);
    return svg;
  }

  function render() {
    renderCalendar();
    renderDayPanel();
    renderStats();
    renderProgression();
    $('#planBanner').classList.toggle('hidden', hasSchedule());
  }

  function renderCalendar() {
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const first = new Date(year, month, 1, 12);
    const mondayOffset = (first.getDay() + 6) % 7;
    const gridStart = addDays(first, -mondayOffset);
    const today = toISO(new Date());
    $('#monthLabel').textContent = viewDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const grid = $('#calendarGrid');
    grid.replaceChildren();

    for (let index = 0; index < 42; index += 1) {
      const date = addDays(gridStart, index);
      const iso = toISO(date);
      const status = statusForDate(iso);
      const workout = workoutForDate(iso);
      const button = makeElement('button', 'calendar-day');
      button.type = 'button';
      button.dataset.date = iso;
      button.setAttribute('role', 'gridcell');
      button.setAttribute('aria-selected', String(iso === selectedDate));
      if (date.getMonth() !== month) button.classList.add('outside');
      if (iso === selectedDate) button.classList.add('selected');
      if (iso === today) button.classList.add('today');
      const statusLabel = status === 'complete' ? `completed, ${state.logs[iso].duration} minutes` : status === 'planned' ? `planned: ${workout.title}` : 'rest or no workout planned';
      button.setAttribute('aria-label', `${date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}, ${statusLabel}`);
      button.append(makeElement('span', 'day-number', String(date.getDate())));
      button.append(makeElement('span', `status-circle ${status}`, status === 'complete' ? '✓' : ''));
      grid.append(button);
    }
  }

  function renderDayPanel() {
    const date = fromISO(selectedDate);
    const today = toISO(new Date());
    const workout = workoutForDate(selectedDate);
    const log = state.logs[selectedDate];
    const status = log ? 'complete' : workout ? 'planned' : 'rest';
    const relative = selectedDate === today ? 'Today' : selectedDate === toISO(addDays(new Date(), 1)) ? 'Tomorrow' : date.toLocaleDateString(undefined, { weekday: 'long' });
    $('#selectedDateTitle').textContent = relative;
    $('#selectedFullDate').textContent = date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
    const badge = $('#dayStatusBadge');
    badge.className = `status-badge ${status}`;
    badge.textContent = log ? 'Completed' : workout ? 'Planned' : 'Rest day';
    $('#logSelectedButton span').textContent = log ? 'Edit workout log' : 'Log workout';

    const content = $('#dayContent');
    content.replaceChildren();
    if (log) {
      const summary = makeElement('div', 'completion-summary');
      const top = makeElement('div', 'completion-summary-top');
      top.append(icon('check'), makeElement('span', '', 'Workout completed'));
      summary.append(top, makeElement('p', 'completion-duration', `${log.duration} minutes of focused work`));
      if (log.notes) summary.append(makeElement('p', 'log-note', log.notes));
      content.append(summary);
    }

    if (!workout) {
      const rest = makeElement('div', 'rest-state');
      const restIcon = makeElement('div', 'rest-state-icon');
      restIcon.append(icon(log ? 'check' : 'calendar'));
      rest.append(restIcon, makeElement('h3', '', log ? 'Extra session logged' : 'A day to recover'), makeElement('p', '', log ? 'No workout was assigned, but you showed up anyway.' : 'No workout is assigned. Rest up, or use the button below to add one.'));
      content.append(rest);
      return;
    }

    const heading = makeElement('div', 'workout-heading');
    heading.append(makeElement('h3', '', workout.title));
    content.append(heading);
    if (workout.focus) content.append(makeElement('p', 'workout-focus', workout.focus));
    if (workout.exercises.length) {
      const list = makeElement('ol', 'exercise-list');
      workout.exercises.forEach((exercise, index) => {
        const item = makeElement('li', 'exercise-item');
        const info = makeElement('div', 'exercise-info');
        info.append(makeElement('span', 'exercise-name', exercise.name));
        const prescription = [exercise.sets ? `${exercise.sets} sets` : '', exercise.reps].filter(Boolean).join(' × ');
        if (prescription) info.append(makeElement('span', 'exercise-detail', prescription));
        if (exercise.details) info.append(makeElement('span', 'exercise-notes', exercise.details));
        item.append(makeElement('span', 'exercise-index', String(index + 1).padStart(2, '0')), info);
        list.append(item);
      });
      content.append(list);
    } else {
      content.append(makeElement('p', 'workout-focus', 'No exercises listed. Edit this day to add your session details.'));
    }
    if (workout.notes) content.append(makeElement('p', 'workout-notes', workout.notes));
  }

  function renderStats() {
    const prefix = `${viewDate.getFullYear()}-${String(viewDate.getMonth() + 1).padStart(2, '0')}-`;
    const monthlyLogs = Object.entries(state.logs).filter(([date]) => date.startsWith(prefix));
    const minutes = monthlyLogs.reduce((total, [, log]) => total + log.duration, 0);
    const daysInMonth = new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 0).getDate();
    let assigned = 0;
    let completedAssigned = 0;
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${prefix}${String(day).padStart(2, '0')}`;
      if (workoutForDate(iso)) {
        assigned += 1;
        if (state.logs[iso]) completedAssigned += 1;
      }
    }
    const rate = assigned ? Math.round((completedAssigned / assigned) * 100) : 0;
    $('#totalMinutes').textContent = minutes.toLocaleString();
    $('#sessionCount').textContent = String(monthlyLogs.length);
    $('#completionRate').textContent = String(rate);
    $('#completionFraction').textContent = `${completedAssigned} / ${assigned}`;
    $('#completionBar').style.width = `${rate}%`;
    $('#minutesCaption').textContent = viewDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    $('#completionCaption').textContent = assigned ? `${assigned - completedAssigned} planned ${assigned - completedAssigned === 1 ? 'session' : 'sessions'} remaining` : 'No assigned workouts this month';
  }

  function createProgressionBadge(recommendation) {
    if (!recommendation) return null;
    const badge = makeElement('div', 'overload-badge');
    badge.append(icon('spark'));
    const copy = makeElement('span');
    const amount = `+${formatWeight(recommendation.increase.min)}–${formatWeight(recommendation.increase.max)} ${recommendation.unit}`;
    copy.append(makeElement('strong', '', `Increase load ${amount}`));
    const target = recommendation.baseWeight === null ? 'Two sessions at the top of your rep range' : `Try ${formatWeight(recommendation.suggestedMin)}–${formatWeight(recommendation.suggestedMax)} ${recommendation.unit} next session`;
    copy.append(makeElement('small', '', target));
    const rationale = 'ACSM/NSCA-style double progression (the 2-for-2 approach): when every working set reaches the top of the planned rep range in two consecutive sessions, a small load increase can provide a new stimulus while keeping technique and recovery in view. General education, not medical advice; use the lower increase if form or recovery is uncertain.';
    const info = makeElement('button', 'tooltip-button');
    info.type = 'button';
    info.dataset.tooltip = rationale;
    info.setAttribute('aria-label', rationale);
    info.append(icon('info'));
    badge.append(copy, info);
    return badge;
  }

  function progressionChartExercises() {
    const exercises = new Map();
    Object.values(state.logs).forEach((log) => (log.exercises || []).forEach((exercise) => {
      const key = Progression.exerciseKey(exercise.name);
      if (key && !exercises.has(key)) exercises.set(key, cleanText(exercise.name, 160));
    }));
    return [...exercises].sort((a, b) => a[1].localeCompare(b[1]));
  }

  function progressionChartSeries() {
    const unit = state.settings.weightUnit;
    const logs = Object.entries(state.logs).sort(([a], [b]) => a.localeCompare(b));
    if (progressionChartMode === 'volume') {
      const points = logs.map(([date, log]) => ({ date, value: Progression.sessionVolume(log, unit) })).filter((point) => point.value > 0);
      return { points, unit, exercises: [] };
    }
    const exercises = progressionChartExercises();
    if (!exercises.some(([key]) => key === progressionChartExercise)) progressionChartExercise = exercises[0]?.[0] || '';
    const points = logs.map(([date, log]) => {
      const exercise = (log.exercises || []).find((entry) => Progression.exerciseKey(entry.name) === progressionChartExercise);
      if (!exercise) return null;
      const values = (exercise.sets || []).map(setPerformanceMetrics).filter(Boolean).map((metrics) => (
        progressionChartMode === 'weight'
          ? Progression.convertWeight(metrics.weightKg, 'kg', unit)
          : Progression.convertWeight(metrics.oneRMKg, 'kg', unit)
      ));
      return values.length ? { date, value: Math.max(...values) } : null;
    }).filter(Boolean);
    return { points, unit, exercises };
  }

  function formatProgressionChartValue(value, compact = false) {
    if (progressionChartMode === 'volume') {
      if (compact && value >= 1000) return Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
      return formatVolume(value);
    }
    return formatWeight(value);
  }

  function renderProgressionChart() {
    const canvas = $('#progressionChart');
    if (!canvas) return;
    $$('[data-chart-mode]').forEach((button) => {
      const selected = button.dataset.chartMode === progressionChartMode;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    $('#chartExerciseField').hidden = progressionChartMode === 'volume';
    progressionChartData = progressionChartSeries();
    if (progressionChartMode !== 'volume') {
      const select = $('#progressionChartExercise');
      select.replaceChildren();
      progressionChartData.exercises.forEach(([key, name]) => {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = name;
        select.append(option);
      });
      select.value = progressionChartExercise;
      select.disabled = !progressionChartData.exercises.length;
    }
    const { points, unit } = progressionChartData;
    const empty = points.length < 2;
    canvas.hidden = empty;
    $('#progressionChartEmpty').hidden = !empty;
    $('#progressionChartTooltip').hidden = true;
    progressionChartHover = -1;
    const trend = $('#progressionChartTrend');
    trend.className = 'chart-trend';
    canvas.setAttribute('aria-label', `${progressionChartMode === 'volume' ? 'Total session volume' : progressionChartMode === 'weight' ? 'Top working weight' : 'Estimated one-rep max'} across ${points.length} logged sessions`);
    if (empty) {
      trend.textContent = points.length ? 'One more session needed' : '';
      progressionChartPoints = [];
      return;
    }
    const latest = points.at(-1).value;
    const previous = points.at(-2).value;
    const delta = latest - previous;
    const direction = delta > 0.001 ? 'up' : delta < -0.001 ? 'down' : 'flat';
    trend.classList.add(direction);
    const arrow = direction === 'up' ? '↑' : direction === 'down' ? '↓' : '→';
    trend.textContent = `${arrow} ${formatProgressionChartValue(Math.abs(delta))} ${unit} vs previous`;
    drawProgressionChart();
  }

  function drawProgressionChart() {
    const canvas = $('#progressionChart');
    const stage = $('#progressionChartStage');
    const { points, unit } = progressionChartData;
    if (!canvas || canvas.hidden || points.length < 2 || !stage.clientWidth) return;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const pad = { left: 58, right: 18, top: 17, bottom: 32 };
    const plotWidth = width - pad.left - pad.right;
    const plotHeight = height - pad.top - pad.bottom;
    const values = points.map((point) => point.value);
    const lowValue = Math.min(...values);
    const highValue = Math.max(...values);
    const margin = Math.max((highValue - lowValue) * .18, highValue * .04, progressionChartMode === 'volume' ? 50 : 1);
    const low = Math.max(0, lowValue - margin);
    const high = highValue + margin || 1;
    const xAt = (index) => pad.left + index / (points.length - 1) * plotWidth;
    const yAt = (value) => pad.top + (1 - (value - low) / (high - low)) * plotHeight;
    ctx.font = '9px Inter, sans-serif';
    ctx.textBaseline = 'middle';
    for (let row = 0; row <= 4; row += 1) {
      const value = low + (high - low) * row / 4;
      const y = yAt(value);
      ctx.strokeStyle = 'rgba(154,164,178,.10)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(width - pad.right, y); ctx.stroke();
      ctx.fillStyle = '#697380';
      ctx.textAlign = 'right';
      ctx.fillText(formatProgressionChartValue(value, true), pad.left - 9, y);
    }
    progressionChartPoints = points.map((point, index) => ({ x: xAt(index), y: yAt(point.value), index }));
    const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
    gradient.addColorStop(0, 'rgba(225,29,72,.14)');
    gradient.addColorStop(1, 'rgba(225,29,72,0)');
    ctx.beginPath();
    progressionChartPoints.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.lineTo(progressionChartPoints.at(-1).x, height - pad.bottom);
    ctx.lineTo(progressionChartPoints[0].x, height - pad.bottom);
    ctx.closePath(); ctx.fillStyle = gradient; ctx.fill();
    ctx.beginPath();
    progressionChartPoints.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    const labelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
    ctx.font = '9px Inter, sans-serif'; ctx.fillStyle = '#697380'; ctx.textBaseline = 'alphabetic';
    labelIndexes.forEach((index) => {
      ctx.textAlign = index === 0 ? 'left' : index === points.length - 1 ? 'right' : 'center';
      ctx.fillText(fromISO(points[index].date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), xAt(index), height - 9);
    });
    progressionChartPoints.forEach((point) => {
      ctx.beginPath(); ctx.arc(point.x, point.y, point.index === progressionChartHover ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#161a20'; ctx.fill(); ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 2; ctx.stroke();
    });
    if (progressionChartHover >= 0) {
      const point = progressionChartPoints[progressionChartHover];
      if (point) {
        ctx.beginPath(); ctx.moveTo(point.x, pad.top); ctx.lineTo(point.x, height - pad.bottom);
        ctx.strokeStyle = 'rgba(225,29,72,.28)'; ctx.lineWidth = 1; ctx.stroke();
      }
    }
  }

  function renderProgression() {
    const unit = state.settings.weightUnit;
    const allLogs = Object.values(state.logs);
    const average = Progression.averageDuration(allLogs);
    const volume = allLogs.reduce((total, log) => total + Progression.sessionVolume(log, unit), 0);
    const performanceCount = allLogs.filter((log) => (log.exercises || []).some((exercise) => (exercise.sets || []).some((set) => set.reps !== null))).length;
    $('#averageDuration').textContent = average ? String(Math.round(average)) : '0';
    $('#totalVolume').textContent = formatVolume(volume);
    $('#volumeUnit').textContent = unit;
    $('#progressionSessionCount').textContent = String(allLogs.length);
    $('#progressionDataCaption').textContent = performanceCount ? `${performanceCount} ${performanceCount === 1 ? 'session includes' : 'sessions include'} set results` : 'Add set results when logging workouts';
    $$('[data-unit]').forEach((button) => {
      const selected = button.dataset.unit === unit;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    const routines = routineEntries();
    const list = $('#routineList');
    list.replaceChildren();
    $('#progressionEmpty').hidden = routines.length > 0;
    routines.forEach((routine) => {
      const logs = logsForRoutine(routine.key);
      const routineAverage = Progression.averageDuration(logs);
      const routineVolume = logs.reduce((total, log) => total + Progression.sessionVolume(log, unit), 0);
      const card = makeElement('article', 'routine-card panel');
      const header = makeElement('header', 'routine-card-header');
      const heading = makeElement('div', 'routine-heading');
      heading.append(makeElement('p', 'section-kicker', routine.label), makeElement('h2', '', routine.title));
      if (routine.focus) heading.append(makeElement('p', 'routine-focus', routine.focus));
      const metrics = makeElement('div', 'routine-metrics');
      const durationMetric = makeElement('div', 'routine-metric');
      durationMetric.append(makeElement('span', '', 'Avg. duration'), makeElement('strong', '', logs.length ? `${Math.round(routineAverage)} min` : '—'), makeElement('small', '', `${logs.length} completed`));
      const volumeMetric = makeElement('div', 'routine-metric');
      volumeMetric.append(makeElement('span', '', 'Total volume'), makeElement('strong', '', `${formatVolume(routineVolume)} ${unit}`), makeElement('small', '', 'Logged working sets'));
      metrics.append(durationMetric, volumeMetric);
      header.append(heading, metrics);
      card.append(header);
      const exercises = makeElement('div', 'progression-exercises');
      if (routine.exercises.length) routine.exercises.forEach((exercise) => exercises.append(createProgressionExercise(exercise)));
      else exercises.append(makeElement('p', 'history-empty', 'No exercises listed for this routine. Edit the day in Calendar to add them.'));
      card.append(exercises);
      if (routine.notes) card.append(makeElement('p', 'routine-notes', routine.notes));
      list.append(card);
    });
    renderProgressionChart();
  }

  function initializeProgressionChart() {
    $$('[data-chart-mode]').forEach((button) => button.addEventListener('click', () => {
      progressionChartMode = button.dataset.chartMode;
      renderProgressionChart();
    }));
    $('#progressionChartExercise').addEventListener('change', (event) => {
      progressionChartExercise = event.target.value;
      renderProgressionChart();
    });
    const canvas = $('#progressionChart');
    canvas.addEventListener('mousemove', (event) => {
      if (!progressionChartPoints.length) return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const nearest = progressionChartPoints.reduce((best, point) => Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best);
      progressionChartHover = nearest.index;
      drawProgressionChart();
      const source = progressionChartData.points[nearest.index];
      const tooltip = $('#progressionChartTooltip');
      tooltip.replaceChildren(
        makeElement('strong', '', `${formatProgressionChartValue(source.value)} ${progressionChartData.unit}`),
        makeElement('span', '', fromISO(source.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))
      );
      tooltip.style.left = `${Math.max(75, Math.min(rect.width - 75, nearest.x))}px`;
      tooltip.style.top = `${Math.max(60, nearest.y)}px`;
      tooltip.hidden = false;
    });
    canvas.addEventListener('mouseleave', () => {
      progressionChartHover = -1;
      $('#progressionChartTooltip').hidden = true;
      drawProgressionChart();
    });
    if ('ResizeObserver' in window) new ResizeObserver(drawProgressionChart).observe($('#progressionChartStage'));
    else window.addEventListener('resize', drawProgressionChart);
  }

  function saveWorkingWeight(input) {
    const key = input.dataset.weightKey;
    if (!key) return;
    const raw = input.value.trim();
    if (raw === '') {
      delete state.weights[key];
    } else {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || value > 10000) {
        showToast('Enter a working weight from 0 to 10,000.', true);
        renderProgression();
        return;
      }
      const unit = state.settings.weightUnit;
      const previous = currentWeight(key, unit);
      state.weights[key] = { name: cleanText(input.dataset.exerciseName, 160), value, unit, updatedAt: new Date().toISOString() };
      if (previous === null || Math.abs(previous - value) > 0.0001) {
        state.weightHistory.push({ exerciseKey: key, name: cleanText(input.dataset.exerciseName, 160), date: new Date().toISOString(), weight: value, unit, source: 'working' });
        state.weightHistory = state.weightHistory.slice(-5000);
      }
    }
    if (!saveState()) return;
    renderProgression();
    showToast(raw === '' ? 'Working weight cleared. History was kept.' : 'Working weight saved.');
  }

  function createWeightHistory(exercise, key) {
    const unit = state.settings.weightUnit;
    const history = weightHistoryFor(key);
    const details = makeElement('details', 'weight-history');
    details.append(makeElement('summary', '', `Weight history${history.length ? ` · ${history.length}` : ''}`));
    if (!history.length) {
      details.append(makeElement('p', 'history-empty', 'Save a working weight or log this exercise to begin its history.'));
      return details;
    }
    if (history.length > 1) details.append(createWeightChart(history, unit));
    const list = makeElement('ol', 'weight-history-list');
    history.slice(-6).reverse().forEach((record) => {
      const item = makeElement('li');
      const parsedDate = new Date(record.date);
      const dateLabel = Number.isNaN(parsedDate.getTime()) ? 'Saved entry' : parsedDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      item.append(makeElement('span', '', dateLabel), makeElement('strong', '', `${formatWeight(Progression.convertWeight(record.weight, record.unit, unit))} ${unit}`), makeElement('small', '', record.source === 'working' ? 'Working weight' : 'Logged session'));
      list.append(item);
    });
    details.append(list);
    return details;
  }

  function createProgressionExercise(exercise) {
    const key = Progression.exerciseKey(exercise.name);
    const unit = state.settings.weightUnit;
    const container = makeElement('article', 'progression-exercise');
    const main = makeElement('div', 'progression-exercise-main');
    const index = makeElement('span', 'exercise-number');
    index.append(icon('dumbbell'));
    const identity = makeElement('div', 'progression-exercise-name');
    identity.append(makeElement('h4', '', exercise.name));
    const prescription = `${exercise.sets || '—'} sets · ${exercise.reps || '—'} reps`;
    identity.append(makeElement('p', '', prescription));
    if (exercise.details) identity.append(makeElement('small', '', exercise.details));
    const weightLabel = makeElement('label', 'working-weight');
    weightLabel.append(makeElement('span', '', 'Working weight'));
    const inputWrap = makeElement('div', 'working-weight-input');
    const input = makeElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = '10000';
    input.step = unit === 'kg' ? '0.25' : '0.5';
    input.inputMode = 'decimal';
    input.dataset.weightKey = key;
    input.dataset.exerciseName = exercise.name;
    input.setAttribute('aria-label', `${exercise.name} working weight in ${unit}`);
    const weight = currentWeight(key, unit);
    input.value = weight === null ? '' : formatWeight(weight);
    input.placeholder = '—';
    inputWrap.append(input, makeElement('span', '', unit));
    weightLabel.append(inputWrap);
    main.append(index, identity, weightLabel);
    container.append(main);
    const recommendation = Progression.doubleProgression(state.logs, exercise, unit, weight);
    const badge = createProgressionBadge(recommendation);
    if (badge) container.append(badge);
    container.append(createWeightHistory(exercise, key));
    return container;
  }

  function createWeightChart(records, displayUnit) {
    const values = records.map((record) => Progression.convertWeight(record.weight, record.unit, displayUnit));
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('class', 'weight-chart');
    svg.setAttribute('viewBox', '0 0 320 84');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Weight history from ${formatWeight(Math.min(...values))} to ${formatWeight(Math.max(...values))} ${displayUnit}`);
    if (values.length < 2) return svg;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const padding = Math.max((max - min) * 0.15, 1);
    const low = min - padding;
    const high = max + padding;
    const points = values.map((value, index) => ({
      x: 16 + (index / (values.length - 1)) * 288,
      y: 12 + (1 - (value - low) / (high - low)) * 56,
      value
    }));
    const line = document.createElementNS(namespace, 'polyline');
    line.setAttribute('points', points.map((point) => `${point.x},${point.y}`).join(' '));
    line.setAttribute('class', 'weight-chart-line');
    svg.append(line);
    points.forEach((point) => {
      const circle = document.createElementNS(namespace, 'circle');
      circle.setAttribute('cx', point.x);
      circle.setAttribute('cy', point.y);
      circle.setAttribute('r', '3');
      circle.setAttribute('class', 'weight-chart-point');
      const title = document.createElementNS(namespace, 'title');
      title.textContent = `${formatWeight(point.value)} ${displayUnit}`;
      circle.append(title);
      svg.append(circle);
    });
    return svg;
  }

  function routineDescriptor(iso, workout = workoutForDate(iso)) {
    if (!workout) return { key: `extra:${fromISO(iso).getDay()}`, label: `${WEEKDAYS[fromISO(iso).getDay()][0].toUpperCase()}${WEEKDAYS[fromISO(iso).getDay()].slice(1)} · Extra session`, title: 'Extra session', exercises: [] };
    if (Object.prototype.hasOwnProperty.call(state.schedule.dates, iso)) {
      return { key: `date:${iso}`, label: fromISO(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }), title: workout.title, exercises: workout.exercises, focus: workout.focus, notes: workout.notes };
    }
    if (state.schedule.cycle?.days.length) {
      const elapsed = Math.round((fromISO(iso) - fromISO(state.schedule.cycle.anchorDate)) / 86400000);
      const index = ((elapsed % state.schedule.cycle.days.length) + state.schedule.cycle.days.length) % state.schedule.cycle.days.length;
      return { key: `cycle:${index}`, label: `Cycle day ${index + 1}`, title: workout.title, exercises: workout.exercises, focus: workout.focus, notes: workout.notes };
    }
    const day = fromISO(iso).getDay();
    return { key: `weekday:${day}`, label: `Every ${WEEKDAYS[day][0].toUpperCase()}${WEEKDAYS[day].slice(1)}`, title: workout.title, exercises: workout.exercises, focus: workout.focus, notes: workout.notes };
  }

  function routineEntries() {
    const routines = [];
    [1, 2, 3, 4, 5, 6, 0].forEach((day) => {
      const workout = state.schedule.weekdays[String(day)];
      if (workout) routines.push({ key: `weekday:${day}`, label: `Every ${WEEKDAYS[day][0].toUpperCase()}${WEEKDAYS[day].slice(1)}`, title: workout.title, exercises: workout.exercises, focus: workout.focus, notes: workout.notes });
    });
    state.schedule.cycle?.days.forEach((workout, index) => {
      if (workout) routines.push({ key: `cycle:${index}`, label: `Cycle day ${index + 1}`, title: workout.title, exercises: workout.exercises, focus: workout.focus, notes: workout.notes });
    });
    Object.keys(state.schedule.dates).sort().forEach((iso) => {
      const workout = state.schedule.dates[iso];
      if (workout) routines.push(routineDescriptor(iso, workout));
    });
    return routines;
  }

  function logsForRoutine(key) {
    return Object.entries(state.logs).filter(([iso, log]) => (log.routineKey || routineDescriptor(iso).key) === key).map(([, log]) => log);
  }

  function currentWeight(key, displayUnit = state.settings.weightUnit) {
    const record = state.weights[key];
    return record ? Progression.convertWeight(record.value, record.unit, displayUnit) : null;
  }

  function weightHistoryFor(key) {
    const records = state.weightHistory.filter((record) => record.exerciseKey === key).map((record) => ({ ...record }));
    Object.entries(state.logs).forEach(([date, log]) => {
      (log.exercises || []).filter((exercise) => Progression.exerciseKey(exercise.name) === key).forEach((exercise) => {
        const weights = (exercise.sets || []).filter((set) => set.weight !== null && set.weight !== '' && Number.isFinite(Number(set.weight))).map((set) => ({ weight: Number(set.weight), unit: set.unit }));
        if (weights.length) {
          const heaviest = weights.reduce((max, record) => Progression.convertWeight(record.weight, record.unit, 'kg') > Progression.convertWeight(max.weight, max.unit, 'kg') ? record : max, weights[0]);
          records.push({ exerciseKey: key, name: exercise.name, date: `${date}T12:00:00.000Z`, weight: heaviest.weight, unit: heaviest.unit, source: 'session' });
        }
      });
    });
    return records.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }

  function formatWeight(value) {
    return Number.isFinite(value) ? String(Math.round((value + Number.EPSILON) * 100) / 100) : '—';
  }

  function formatVolume(value) {
    return Math.round(value).toLocaleString(undefined, { maximumFractionDigits: 0 });
  }

  function switchView(view) {
    if (!['calendar', 'progression', 'library'].includes(view)) return;
    activeView = view;
    $$('[data-view-panel]').forEach((panel) => { panel.hidden = panel.dataset.viewPanel !== view; });
    $$('.nav-tab[data-view]').forEach((button) => {
      const selected = button.dataset.view === view;
      button.classList.toggle('active', selected);
      if (selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (view === 'progression') renderProgression();
    if (view === 'library') exerciseLibrary?.activate();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function selectDate(iso) {
    if (!isISO(iso)) return;
    selectedDate = iso;
    const date = fromISO(iso);
    if (date.getFullYear() !== viewDate.getFullYear() || date.getMonth() !== viewDate.getMonth()) viewDate = startOfMonth(date);
    render();
  }

  function changeMonth(amount) {
    viewDate = new Date(viewDate.getFullYear(), viewDate.getMonth() + amount, 1, 12);
    render();
  }

  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
  }

  function updateDurationPresets() {
    const duration = Number($('#durationInput').value);
    $$('.duration-presets button').forEach((button) => button.classList.toggle('active', Number(button.dataset.minutes) === duration));
  }

  function renderLogExerciseInputs(workout, log) {
    const container = $('#logExercises');
    container.replaceChildren();
    if (!workout?.exercises.length) return;
    const heading = makeElement('div', 'log-exercises-heading');
    const headingCopy = makeElement('div');
    headingCopy.append(makeElement('h3', '', 'Set results'), makeElement('p', '', 'Optional, but required for load recommendations and volume.'));
    heading.append(headingCopy, makeElement('span', 'unit-pill', state.settings.weightUnit));
    container.append(heading);
    workout.exercises.forEach((exercise, exerciseIndex) => {
      const section = makeElement('section', 'log-exercise-performance');
      section.dataset.exerciseIndex = String(exerciseIndex);
      const title = makeElement('div', 'log-exercise-title');
      title.append(makeElement('strong', '', exercise.name), makeElement('span', '', `${exercise.sets || '—'} × ${exercise.reps || '—'}`));
      section.append(title);
      if (/\b(?:sec(?:ond)?s?|min(?:ute)?s?)\b/i.test(exercise.reps)) {
        section.append(makeElement('p', 'timed-exercise-note', 'Timed exercise — no rep-based progression or volume calculated.'));
        container.append(section);
        return;
      }
      const existing = (log?.exercises || []).find((entry) => Progression.exerciseKey(entry.name) === Progression.exerciseKey(exercise.name));
      const setCount = Progression.parseSetCount(exercise.sets) || existing?.sets.length || 1;
      const labels = makeElement('div', 'set-input-labels');
      labels.append(makeElement('span'), makeElement('span', '', 'Actual reps'), makeElement('span', '', `Weight (${state.settings.weightUnit})`));
      section.append(labels);
      for (let setIndex = 0; setIndex < setCount; setIndex += 1) {
        const savedSet = existing?.sets[setIndex];
        const row = makeElement('div', 'set-input-row');
        row.append(makeElement('span', 'set-number', `Set ${setIndex + 1}`));
        const reps = makeElement('input');
        reps.type = 'number';
        reps.min = '0';
        reps.max = '10000';
        reps.step = '1';
        reps.inputMode = 'numeric';
        reps.className = 'log-reps-input';
        reps.placeholder = '—';
        reps.setAttribute('aria-label', `${exercise.name}, set ${setIndex + 1}, actual reps`);
        reps.value = savedSet?.reps ?? '';
        const weight = makeElement('input');
        weight.type = 'number';
        weight.min = '0';
        weight.max = '10000';
        weight.step = state.settings.weightUnit === 'kg' ? '0.25' : '0.5';
        weight.inputMode = 'decimal';
        weight.className = 'log-weight-input';
        weight.placeholder = '0';
        weight.setAttribute('aria-label', `${exercise.name}, set ${setIndex + 1}, weight in ${state.settings.weightUnit}`);
        const defaultWeight = currentWeight(Progression.exerciseKey(exercise.name));
        weight.value = savedSet?.weight !== null && savedSet?.weight !== undefined ? formatWeight(Progression.convertWeight(savedSet.weight, savedSet.unit, state.settings.weightUnit)) : defaultWeight === null ? '' : formatWeight(defaultWeight);
        row.append(reps, weight);
        section.append(row);
      }
      container.append(section);
    });
  }

  function collectLogExercises(workout) {
    if (!workout) return [];
    return $$('.log-exercise-performance', $('#logExercises')).map((section) => {
      const exercise = workout.exercises[Number(section.dataset.exerciseIndex)];
      const rows = $$('.set-input-row', section);
      const hasActualReps = rows.some((row) => $('.log-reps-input', row).value.trim() !== '');
      return {
        name: exercise.name,
        sets: rows.map((row) => {
          const repsValue = $('.log-reps-input', row).value.trim();
          const weightValue = $('.log-weight-input', row).value.trim();
          const reps = repsValue === '' || !Number.isFinite(Number(repsValue)) ? null : Math.max(0, Math.min(10000, Number(repsValue)));
          const weight = !hasActualReps || weightValue === '' || !Number.isFinite(Number(weightValue)) ? null : Math.max(0, Math.min(10000, Number(weightValue)));
          return { reps, weight, unit: state.settings.weightUnit };
        })
      };
    });
  }

  function fillLogForm(iso) {
    const log = state.logs[iso];
    $('#logDate').value = iso;
    $('#durationInput').value = String(log?.duration || 45);
    $('#logNotes').value = log?.notes || '';
    $('#deleteLogButton').classList.toggle('hidden', !log);
    $('#logTitle').textContent = log ? 'Edit your workout log' : 'Log your workout';
    const workout = workoutForDate(iso);
    $('#logSubtitle').textContent = workout ? workout.title : 'Small wins become lasting momentum.';
    renderLogExerciseInputs(workout, log);
    updateDurationPresets();
  }

  function openLog(iso) {
    fillLogForm(iso);
    openDialog($('#logDialog'));
    setTimeout(() => $('#durationInput').focus(), 50);
  }

  function openEditor(iso) {
    const workout = workoutForDate(iso);
    $('#editorDate').value = iso;
    $('#workoutTitle').value = workout?.title || '';
    $('#workoutFocus').value = workout?.focus || '';
    $('#workoutNotes').value = workout?.notes || '';
    $('#exerciseInput').value = (workout?.exercises || []).map((exercise) => [exercise.name, exercise.sets, exercise.reps, exercise.details].filter(Boolean).join(' | ')).join('\n');
    $('#clearDayButton').classList.toggle('hidden', !workout);
    openDialog($('#editDayDialog'));
    setTimeout(() => $('#workoutTitle').focus(), 50);
  }

  function updateAIProviderFields() {
    const isGemini = $('#aiProvider').value === 'gemini';
    $('#nvidiaSettings').hidden = isGemini;
    $('#geminiSettings').hidden = !isGemini;
    $('#geminiModelField').hidden = !isGemini;
    $('#customGeminiModelField').hidden = !isGemini || $('#geminiModelSelect').value !== 'custom';
  }

  function saveAISettingsFromForm() {
    const geminiModel = $('#geminiModelSelect').value === 'custom' ? $('#customGeminiModelInput').value.trim() : $('#geminiModelSelect').value;
    state.settings = {
      ...state.settings,
      useAI: $('#useAiParser').checked,
      provider: $('#aiProvider').value === 'gemini' ? 'gemini' : 'nvidia',
      apiKey: $('#apiKeyInput').value.trim(),
      geminiApiKey: $('#geminiApiKeyInput').value.trim(),
      geminiModel: geminiModel || DEFAULT_GEMINI_MODEL
    };
    saveState();
  }

  function openPlanImporter() {
    $('#useAiParser').checked = state.settings.useAI;
    $('#aiProvider').value = state.settings.provider;
    $('#apiKeyInput').value = state.settings.apiKey;
    $('#geminiApiKeyInput').value = state.settings.geminiApiKey;
    const isPreset = $$('#geminiModelSelect option').some((option) => option.value === state.settings.geminiModel);
    $('#geminiModelSelect').value = isPreset ? state.settings.geminiModel : 'custom';
    $('#customGeminiModelInput').value = state.settings.geminiModel;
    updateAIProviderFields();
    $('#aiSettings').open = state.settings.useAI;
    $('#cycleStartDate').value ||= toISO(new Date());
    setImportStatus('');
    openDialog($('#planImportDialog'));
  }

  function showToast(message, isError = false) {
    clearTimeout(toastTimer);
    const region = $('#toastRegion');
    region.replaceChildren();
    const toast = makeElement('div', `toast${isError ? ' error' : ''}`, message);
    region.append(toast);
    toastTimer = setTimeout(() => {
      toast.classList.add('leaving');
      setTimeout(() => toast.remove(), 220);
    }, 4200);
  }

  function setImportStatus(message, type = 'info') {
    const status = $('#importStatus');
    status.textContent = message;
    status.className = `form-status ${type}`;
  }

  function saveLog(event) {
    event.preventDefault();
    const iso = $('#logDate').value;
    const duration = Number($('#durationInput').value);
    if (!isISO(iso) || !Number.isInteger(duration) || duration < 1 || duration > 1440) {
      showToast('Enter a valid date and a whole-number duration from 1 to 1440.', true);
      return;
    }
    const workout = workoutForDate(iso);
    const routine = routineDescriptor(iso, workout);
    const exercises = collectLogExercises(workout);
    state.logs[iso] = {
      duration,
      notes: cleanText($('#logNotes').value, 3000),
      completedAt: state.logs[iso]?.completedAt || new Date().toISOString(),
      routineKey: routine.key,
      routineTitle: routine.title,
      exercises
    };
    exercises.forEach((exercise) => {
      const completedWeights = exercise.sets.filter((set) => set.reps !== null && set.weight !== null);
      if (!completedWeights.length) return;
      const latest = completedWeights[completedWeights.length - 1];
      state.weights[Progression.exerciseKey(exercise.name)] = { name: exercise.name, value: latest.weight, unit: latest.unit, updatedAt: new Date().toISOString() };
    });
    if (!saveState()) return;
    $('#logDialog').close();
    selectDate(iso);
    announcePRs(exercises, iso);
    showToast(`Workout saved — ${duration} minutes. Nice work.`);
  }

  function deleteLog() {
    const iso = $('#logDate').value;
    if (!state.logs[iso]) return;
    if (!window.confirm('Remove this completed workout and its duration?')) return;
    delete state.logs[iso];
    saveState();
    $('#logDialog').close();
    selectDate(iso);
    showToast('Workout log removed.');
  }

  function saveEditedDay(event) {
    event.preventDefault();
    const iso = $('#editorDate').value;
    if (!isISO(iso)) return;
    const exercises = $('#exerciseInput').value.split(/\r?\n/).map(parseExerciseLine).filter(Boolean);
    if (!exercises.length) {
      showToast('Add at least one exercise, or clear the plan instead.', true);
      return;
    }
    state.schedule.dates[iso] = normalizeWorkout({
      title: $('#workoutTitle').value,
      focus: $('#workoutFocus').value,
      notes: $('#workoutNotes').value,
      exercises
    });
    if (!saveState()) return;
    $('#editDayDialog').close();
    selectDate(iso);
    showToast('Day’s workout plan saved.');
  }

  function clearDayPlan() {
    const iso = $('#editorDate').value;
    if (!isISO(iso)) return;
    if (!window.confirm('Clear the workout plan for this date? Completed logs will be kept.')) return;
    state.schedule.dates[iso] = null;
    saveState();
    $('#editDayDialog').close();
    selectDate(iso);
    showToast('This date is now a rest day.');
  }

  function parseExerciseLine(source) {
    if (typeof source !== 'string') return null;
    let line = source.replace(/^\s*(?:[-*•▪◦]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim();
    if (!line || /^(notes?|focus|coach'?s notes?)\s*:/i.test(line)) return null;
    if (line.includes('|')) {
      const [name, sets = '', reps = '', ...details] = line.split('|').map((part) => part.trim());
      return name ? { name: cleanText(name, 160), sets: cleanText(sets, 30), reps: cleanText(reps, 60), details: cleanText(details.join(' | '), 300) } : null;
    }
    const pattern = /(\d+(?:\.\d+)?)\s*(?:sets?\s*)?(?:of\s*)?[x×]\s*(\d+(?:\s*[-–]\s*\d+)?(?:\s*(?:reps?|sec(?:onds?)?|min(?:utes?)?))?)/i;
    const setsOfPattern = /(\d+(?:\.\d+)?)\s*sets?\s*(?:of\s*)?(\d+(?:\s*[-–]\s*\d+)?(?:\s*(?:reps?))?)/i;
    const match = line.match(pattern) || line.match(setsOfPattern);
    if (match && match.index > 0) {
      const name = line.slice(0, match.index).replace(/[-–—:,\s]+$/, '').trim();
      const details = line.slice(match.index + match[0].length).replace(/^[-–—:,\s]+/, '').trim();
      if (name) return { name: cleanText(name, 160), sets: match[1], reps: match[2].replace(/\s*reps?/i, '').trim(), details: cleanText(details, 300) };
    }
    return { name: cleanText(line, 160), sets: '', reps: '', details: '' };
  }

  function parseDayHeading(source) {
    const line = source.replace(/^\s*#{1,6}\s*/, '').replace(/\*\*/g, '').trim();
    const match = line.match(/^(?:(?:week|cycle)\s+\d+\s*[-–—,:]\s*)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|day\s+(\d+)|(\d{4}-\d{2}-\d{2}))\s*(?:[-:–—|]\s*(.*))?$/i);
    if (!match) return null;
    if (match[3]) return isISO(match[3]) ? { type: 'date', key: match[3], title: match[4] || 'Workout' } : null;
    if (match[2]) return { type: 'cycle', key: Number(match[2]), title: match[4] || `Day ${match[2]}` };
    return { type: 'weekday', key: match[1].toLowerCase(), title: match[4] || match[1][0].toUpperCase() + match[1].slice(1).toLowerCase() };
  }

  function workoutFromChunk(chunk) {
    const notes = [];
    const exerciseLines = [];
    chunk.lines.forEach((line) => {
      if (/^(notes?|coach'?s notes?)\s*:/i.test(line.trim())) notes.push(line.replace(/^\w+'?s?\s*:\s*/i, '').trim());
      else exerciseLines.push(line);
    });
    return normalizeWorkout({
      title: chunk.title,
      exercises: exerciseLines.map(parseExerciseLine).filter(Boolean),
      notes: notes.join('\n')
    });
  }

  function parseFallback(text, cycleStart) {
    const chunks = [];
    let current = null;
    text.split(/\r?\n/).forEach((line) => {
      const heading = parseDayHeading(line);
      if (heading) {
        current = { ...heading, lines: [] };
        chunks.push(current);
      } else if (current) current.lines.push(line);
    });

    if (!chunks.length) {
      const lines = text.split(/\r?\n/).filter((line) => line.trim());
      const title = cleanText(lines.shift()?.replace(/^#\s*/, ''), 100) || 'Imported workout';
      const workout = normalizeWorkout({ title, exercises: lines.map(parseExerciseLine).filter(Boolean) });
      const schedule = emptySchedule();
      schedule.dates[selectedDate] = workout;
      return schedule;
    }

    const schedule = emptySchedule();
    const cycleDays = [];
    chunks.forEach((chunk) => {
      const workout = workoutFromChunk(chunk);
      if (chunk.type === 'weekday') schedule.weekdays[String(WEEKDAYS.indexOf(chunk.key))] = workout;
      if (chunk.type === 'date') schedule.dates[chunk.key] = workout;
      if (chunk.type === 'cycle' && chunk.key > 0 && chunk.key <= 366) cycleDays[chunk.key - 1] = workout || null;
    });
    if (cycleDays.length) {
      if (!isISO(cycleStart)) throw new Error('Choose a valid start date for this workout cycle.');
      schedule.cycle = { anchorDate: cycleStart, days: Array.from(cycleDays, (day) => day || null) };
    }
    return normalizeSchedule(schedule);
  }

  function workoutCount(schedule) {
    const uniqueDates = new Set(Object.entries(schedule.dates).filter(([, workout]) => workout).map(([date]) => date));
    return Object.values(schedule.weekdays).filter(Boolean).length + uniqueDates.size + (schedule.cycle?.days.filter(Boolean).length || 0);
  }

  function scheduleFromAI(data, cycleStart) {
    if (data?.schedule?.workouts) data = data.schedule;
    const entries = Array.isArray(data) ? data : data?.workouts || data?.days;
    if (!Array.isArray(entries)) throw new Error('The AI response did not contain a workouts array. Try again or use the offline parser.');
    const schedule = emptySchedule();
    const cycleDays = [];
    entries.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const rawDay = String(entry.day ?? entry.date ?? entry.weekday ?? entry.cycleDay ?? '').trim().toLowerCase();
      const workout = entry.rest || entry.type === 'rest' ? null : normalizeWorkout(entry);
      if (isISO(rawDay)) {
        schedule.dates[rawDay] = workout;
        return;
      }
      const cycleMatch = rawDay.match(/^(?:cycle\s*)?day\s*(\d+)$/) || (/^\d+$/.test(rawDay) ? [null, rawDay] : null);
      if (cycleMatch) {
        const day = Number(cycleMatch[1]);
        if (day > 0 && day <= 366) cycleDays[day - 1] = workout;
        return;
      }
      const weekday = rawDay ? WEEKDAYS.findIndex((name) => name === rawDay || name.startsWith(rawDay)) : -1;
      if (weekday >= 0) schedule.weekdays[String(weekday)] = workout;
    });
    if (cycleDays.length) {
      if (!isISO(cycleStart)) throw new Error('The AI found a workout cycle. Choose its start date and import again.');
      schedule.cycle = { anchorDate: cycleStart, days: Array.from(cycleDays, (day) => day || null) };
    }
    return normalizeSchedule(schedule);
  }

  async function parseWithAI(text, apiKey, cycleStart, provider = 'nvidia', geminiModel = DEFAULT_GEMINI_MODEL) {
    const systemPrompt = `Convert workout plan text into a schedule. Return ONLY valid JSON shaped as {"workouts":[{"day":"monday","title":"Upper body","focus":"Chest and back","exercises":[{"name":"Bench press","sets":"4","reps":"8","details":"RPE 8"}],"notes":"Optional"}]}. Use monday through sunday for weekly plans, YYYY-MM-DD for specific dates, or Day 1, Day 2, etc. for cycles. Include rest days as {"day":"tuesday","rest":true}. Preserve all exercises, sets, reps, durations, loads and notes. Never invent workouts or include markdown.`;
    const isGemini = provider === 'gemini';
    const endpoint = isGemini ? GEMINI_API_URL : API_URL;
    const model = isGemini ? cleanText(geminiModel, 120) || DEFAULT_GEMINI_MODEL : AI_MODEL;
    const providerName = isGemini ? 'Google Gemini' : 'NVIDIA';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: text }], temperature: 0.1, max_tokens: 4096, stream: false }),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('The AI request timed out. Check your connection and try again, or turn off AI parsing.');
      throw new Error(`Could not reach ${providerName}. Check your connection and browser CORS access, or turn off AI parsing.`);
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) {
      let detail = '';
      try {
        const errorData = await response.json();
        detail = errorData.error?.message || errorData.message || '';
      } catch { /* Use the HTTP status when the response is not JSON. */ }
      throw new Error(`AI request failed (${response.status})${detail ? `: ${detail.slice(0, 240)}` : '. Check your API key and account access.'}`);
    }
    const result = await response.json();
    let content = result.choices?.[0]?.message?.content;
    if (Array.isArray(content)) content = content.map((part) => part.text || '').join('');
    if (!content) throw new Error('The AI returned an empty response. Try again or use the offline parser.');
    let parsed;
    try {
      const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      parsed = JSON.parse(cleaned);
    } catch {
      const start = content.indexOf('{');
      const end = content.lastIndexOf('}');
      if (start < 0 || end <= start) throw new Error('The AI returned invalid JSON. Try again or use the offline parser.');
      parsed = JSON.parse(content.slice(start, end + 1));
    }
    return scheduleFromAI(parsed, cycleStart);
  }

  async function handlePlanImport(event) {
    event.preventDefault();
    const text = $('#planText').value.trim();
    if (!text) {
      setImportStatus('Upload a PDF or paste your workout plan first.', 'error');
      $('#planText').focus();
      return;
    }
    if (hasSchedule() && !window.confirm('Replace the current workout schedule? Your completed workout logs will be kept.')) return;
    saveAISettingsFromForm();
    const { useAI, provider, geminiModel } = state.settings;
    const apiKey = provider === 'gemini' ? state.settings.geminiApiKey : state.settings.apiKey;
    const button = $('#parsePlanButton');
    const buttonLabel = $('span', button);
    button.disabled = true;
    buttonLabel.textContent = 'Parsing…';
    try {
      let schedule;
      if (useAI && apiKey) {
        setImportStatus(`Sending your plan securely to ${provider === 'gemini' ? 'Google Gemini' : 'NVIDIA'}. This can take a moment…`);
        schedule = await parseWithAI(text, apiKey, $('#cycleStartDate').value, provider, geminiModel);
      } else {
        setImportStatus(useAI ? 'No API key entered — using the offline parser instead.' : 'Parsing your plan locally…');
        schedule = parseFallback(text, $('#cycleStartDate').value);
      }
      const count = workoutCount(schedule);
      if (!count) throw new Error('No workout days were recognized. Add headings such as “Monday: Push” or “Day 1: Push” and try again.');
      state.schedule = schedule;
      if (!saveState()) return;
      $('#planImportDialog').close();
      render();
      showToast(`${count} workout ${count === 1 ? 'day' : 'days'} added to your plan.`);
    } catch (error) {
      console.error('Plan import failed:', error);
      setImportStatus(error.message || 'The plan could not be imported. Please try again.', 'error');
    } finally {
      button.disabled = false;
      buttonLabel.textContent = 'Parse & import';
    }
  }

  async function extractPDF(file) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setImportStatus('That PDF is over 15 MB. Choose a smaller file.', 'error');
      return;
    }
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setImportStatus('Choose a PDF file.', 'error');
      return;
    }
    if (!window.pdfjsLib) {
      setImportStatus('PDF.js could not load. Check your connection, or paste the plan text instead.', 'error');
      return;
    }
    $('#uploadTitle').textContent = file.name;
    $('#uploadSubtitle').textContent = 'Extracting text…';
    setImportStatus('Reading your PDF locally…');
    try {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const pages = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        setImportStatus(`Reading page ${pageNumber} of ${pdf.numPages}…`);
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        let pageText = '';
        let lastY = null;
        content.items.forEach((item) => {
          const y = item.transform?.[5];
          if (lastY !== null && Number.isFinite(y) && Math.abs(y - lastY) > 2) pageText += '\n';
          else if (pageText && !pageText.endsWith('\n')) pageText += ' ';
          pageText += item.str;
          if (item.hasEOL) pageText += '\n';
          if (Number.isFinite(y)) lastY = y;
        });
        pages.push(pageText);
      }
      const text = pages.join('\n\n').replace(/[ \t]+\n/g, '\n').trim();
      if (!text) throw new Error('No selectable text was found. If this is a scanned PDF, paste the plan text instead.');
      $('#planText').value = text;
      $('#uploadSubtitle').textContent = `${pdf.numPages} ${pdf.numPages === 1 ? 'page' : 'pages'} extracted`;
      setImportStatus('PDF text extracted. Review it below, then import.', 'success');
    } catch (error) {
      console.error('PDF extraction failed:', error);
      $('#uploadSubtitle').textContent = 'Could not extract this PDF';
      setImportStatus(error.message || 'The PDF could not be read. Paste the plan text instead.', 'error');
    } finally {
      $('#pdfFileInput').value = '';
    }
  }

  async function pullCloudState() {
    if (!supabaseClient || !currentUser) return;
    const userId = currentUser.id;
    clearTimeout(syncTimer);
    setSyncStatus('syncing', 'Checking cloud…');
    try {
      const { data, error } = await supabaseClient.from('user_workouts').select('data,updated_at').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      if (currentUser?.id !== userId) return;
      if (!data) { await syncNow(); return; }

      // An existing account row is authoritative when a session is restored.
      // Never overwrite it just because this device's guest cache has a newer timestamp.
      const localSecrets = { apiKey: state.settings.apiKey, geminiApiKey: state.settings.geminiApiKey };
      state = sanitizeState(data.data);
      state.settings.apiKey = localSecrets.apiKey;
      state.settings.geminiApiKey = localSecrets.geminiApiKey;
      state.updatedAt = data.updated_at || state.updatedAt;
      saveState({ cloud: false, touch: false });
      render();
      setSyncStatus('synced', 'Synced from cloud');
      showToast('Your cloud data was restored. Local API keys were kept.');
    } catch (error) {
      console.error('Cloud restore failed:', error);
      setSyncStatus('sync-error', 'Local cache · cloud unavailable');
      showToast(`Could not load cloud data. Local guest mode remains available. ${error.message || ''}`, true);
    }
  }

  async function setupSupabase() {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      renderAuthState();
      return;
    }
    try {
      if (!window.supabase?.createClient) throw new Error('The Supabase CDN could not load. Check your connection; local mode is still fully available.');
      supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
      supabaseClient.auth.onAuthStateChange((event, session) => {
        // Defer database work so Supabase's internal auth lock is never held by cloud sync.
        setTimeout(async () => {
          currentUser = session?.user || null;
          renderAuthState();
          if (currentUser && event === 'SIGNED_IN') {
            clearTimeout(syncTimer);
            if ($('#authDialog').open) $('#authDialog').close();
            showToast('Signed in. Checking your cloud data…');
            await pullCloudState();
          }
          if (event === 'SIGNED_OUT') {
            clearTimeout(syncTimer);
            setSyncStatus('', 'Saved on this device');
          }
        }, 0);
      });
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      currentUser = data.session?.user || null;
      renderAuthState();
      if (currentUser) await pullCloudState();
    } catch (error) {
      console.error('Supabase initialization failed:', error);
      supabaseClient = null;
      currentUser = null;
      supabaseInitError = `${error.message || 'Supabase could not initialize.'} Your local data has not been changed.`;
      renderAuthState();
    }
  }

  function setAuthStatus(message, type = 'info') {
    const status = $('#authStatus');
    status.textContent = message;
    status.className = `form-status ${type}`;
  }

  async function handleEmailAuth(signUp = false) {
    if (!supabaseClient) return;
    const form = $('#emailAuthForm');
    if (!form.reportValidity()) return;
    const email = $('#authEmail').value.trim();
    const password = $('#authPassword').value;
    const buttons = [$('#emailSignInButton'), $('#emailSignUpButton')];
    buttons.forEach((button) => { button.disabled = true; });
    setAuthStatus(signUp ? 'Creating your account…' : 'Signing in…');
    try {
      const { data, error } = signUp
        ? await supabaseClient.auth.signUp({ email, password, options: { emailRedirectTo: AUTH_REDIRECT_URL } })
        : await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (signUp && !data.session) setAuthStatus('Account created. Check your email to confirm it, then sign in.', 'success');
      else setAuthStatus('Signed in. Preparing your cloud sync…', 'success');
      $('#authPassword').value = '';
    } catch (error) {
      setAuthStatus(error.message || 'Authentication failed. Please try again.', 'error');
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  async function handleOAuth(provider) {
    if (!supabaseClient) return;
    if (!['http:', 'https:'].includes(window.location.protocol)) {
      setAuthStatus('OAuth needs an http(s) app URL. Serve this folder locally, then add that URL to Supabase Auth’s allowed redirects.', 'error');
      return;
    }
    setAuthStatus(`Opening ${provider === 'azure' ? 'Microsoft' : provider} sign in…`);
    const { error } = await supabaseClient.auth.signInWithOAuth({ provider, options: { redirectTo: AUTH_REDIRECT_URL } });
    if (error) setAuthStatus(`${error.message} Check that this provider is enabled in Supabase Auth.`, 'error');
  }

  async function signOut() {
    if (!supabaseClient) return;
    $('#signOutButton').disabled = true;
    const { error } = await supabaseClient.auth.signOut();
    $('#signOutButton').disabled = false;
    if (error) { showToast(error.message, true); return; }
    currentUser = null;
    renderAuthState();
    $('#authDialog').close();
    showToast('Signed out. Your local training data is still here.');
  }

  function cloudData() {
    const data = sanitizeState(state);
    data.settings.apiKey = '';
    data.settings.geminiApiKey = '';
    return data;
  }

  function setSyncStatus(status, message) {
    const indicator = $('#syncStatus');
    indicator.className = `local-status ${status}`;
    $('#syncStatusText').textContent = message;
    indicator.title = currentUser ? `${message}. Local changes remain available offline.` : 'Guest mode: your data is saved locally';
    if (currentUser) $('#accountSyncStatus').textContent = message;
  }

  function renderAvatar(container, user, fallbackIcon = true) {
    container.replaceChildren();
    const source = user?.user_metadata?.avatar_url || user?.user_metadata?.picture;
    let safeSource = '';
    try {
      const url = new URL(source);
      if (['https:', 'http:'].includes(url.protocol)) safeSource = url.href;
    } catch { /* Use the initials/icon fallback. */ }
    if (safeSource) {
      const image = document.createElement('img');
      image.src = safeSource;
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => { image.remove(); if (fallbackIcon) container.append(icon('user')); }, { once: true });
      container.append(image);
    } else if (fallbackIcon) container.append(icon('user'));
  }

  function userDisplayName(user) {
    return cleanText(user?.user_metadata?.full_name || user?.user_metadata?.name || user?.user_metadata?.preferred_username || user?.email, 120) || 'Synced account';
  }

  function renderAuthState() {
    const configured = Boolean(supabaseClient);
    $('#guestSetup').hidden = configured || Boolean(currentUser);
    $('#signedOutAuth').hidden = !configured || Boolean(currentUser);
    $('#signedInAccount').hidden = !currentUser;
    $('#authTitle').textContent = currentUser ? 'Your synced account' : configured ? 'Sign in & sync' : 'Local guest mode';
    $('#authSubtitle').textContent = currentUser ? 'Your training is cached locally and backed up to Supabase.' : 'Keep a local instant cache and an optional secure cloud copy.';
    $('#authButtonLabel').textContent = currentUser ? userDisplayName(currentUser) : 'Sign In / Sync';
    $('#authButton').title = currentUser ? 'Manage account and cloud sync' : configured ? 'Sign in and sync your training' : 'Guest mode — open Supabase setup instructions';
    $('#authButton').setAttribute('aria-label', currentUser ? `${userDisplayName(currentUser)} — manage account and sign out` : 'Sign in and sync');
    $('#authButton').classList.toggle('signed-in', Boolean(currentUser));
    $('#authAvatar').classList.toggle('signed-in', Boolean(currentUser));
    renderAvatar($('#authAvatar'), currentUser);
    if (currentUser) {
      $('#accountName').textContent = userDisplayName(currentUser);
      $('#accountEmail').textContent = currentUser.email || 'Email unavailable';
      renderAvatar($('#accountAvatar'), currentUser);
      $('#footerStorageText').textContent = 'Signed in: local cache active, with private Supabase cloud sync. AI API keys stay on this device.';
    } else {
      $('#footerStorageText').textContent = 'Guest mode: your data stays in this browser. Export regularly to keep a backup.';
      setSyncStatus('', supabaseInitError ? 'Local mode · Supabase unavailable' : 'Saved on this device');
    }
    if (!configured && supabaseInitError) $('#supabaseLoadNote').textContent = supabaseInitError;
  }

  function queueCloudSync() {
    if (!supabaseClient || !currentUser) return;
    clearTimeout(syncTimer);
    setSyncStatus('pending', 'Saved locally · sync pending');
    syncTimer = setTimeout(() => syncNow(), 700);
  }

  async function syncNow() {
    if (!supabaseClient || !currentUser) return;
    if (syncInFlight) { syncQueued = true; return; }
    clearTimeout(syncTimer);
    syncInFlight = true;
    syncQueued = false;
    $('#syncNowButton').disabled = true;
    const userId = currentUser.id;
    if (!state.updatedAt) saveState({ cloud: false });
    const timestamp = state.updatedAt;
    const payload = cloudData();
    setSyncStatus('syncing', 'Syncing…');
    try {
      const { error } = await supabaseClient.from('user_workouts').upsert({ user_id: userId, data: payload, updated_at: timestamp }, { onConflict: 'user_id' });
      if (error) throw error;
      if (currentUser?.id === userId) setSyncStatus('synced', 'Synced to cloud');
    } catch (error) {
      console.error('Cloud sync failed:', error);
      setSyncStatus('sync-error', 'Saved locally · sync failed');
      showToast(`Cloud sync failed; your local data is safe. ${error.message || ''}`, true);
    } finally {
      syncInFlight = false;
      $('#syncNowButton').disabled = false;
      if (syncQueued || state.updatedAt !== timestamp) queueCloudSync();
    }
  }

  function exportData() {
    const data = sanitizeState(state);
    data.settings.apiKey = '';
    data.settings.geminiApiKey = '';
    const payload = { app: 'Form Workout Tracker', version: 2, exportedAt: new Date().toISOString(), data };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `form-workout-backup-${toISO(new Date())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Backup exported. AI API keys were not included.');
  }

  async function importData(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('That backup is too large. Choose a Form JSON backup under 5 MB.', true);
      $('#dataFileInput').value = '';
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const raw = parsed?.data || parsed;
      if (!raw || typeof raw !== 'object' || !raw.schedule || typeof raw.logs !== 'object') throw new Error('This is not a valid Form workout backup.');
      if (!window.confirm('Replace all current plans and workout logs with this backup? This cannot be undone.')) return;
      const restored = sanitizeState(raw);
      restored.settings.apiKey = state.settings.apiKey;
      restored.settings.geminiApiKey = state.settings.geminiApiKey;
      state = restored;
      if (!saveState()) return;
      render();
      showToast('Backup restored successfully. Your saved API key was kept.');
    } catch (error) {
      console.error('Backup import failed:', error);
      showToast(error instanceof SyntaxError ? 'The selected file is not valid JSON.' : error.message, true);
    } finally {
      $('#dataFileInput').value = '';
    }
  }

  function addExerciseToRoutine(exercise, routineKey) {
    const addition = normalizeWorkout({ title: 'Exercise', exercises: [exercise] })?.exercises[0];
    if (!addition) return false;
    let container = null;
    let index = null;
    const weekday = String(routineKey || '').match(/^weekday:(\d)$/);
    const cycle = String(routineKey || '').match(/^cycle:(\d+)$/);
    const date = String(routineKey || '').match(/^date:(\d{4}-\d{2}-\d{2})$/);
    if (weekday && state.schedule.weekdays[weekday[1]]) container = state.schedule.weekdays;
    else if (cycle && state.schedule.cycle?.days[Number(cycle[1])]) {
      container = state.schedule.cycle.days;
      index = Number(cycle[1]);
    } else if (date && state.schedule.dates[date[1]]) {
      container = state.schedule.dates;
      index = date[1];
    } else return false;
    if (index === null) index = weekday[1];
    const original = container[index];
    const updated = normalizeWorkout({ ...original, exercises: [...original.exercises, addition] });
    if (!updated) return false;
    container[index] = updated;
    if (!saveState()) {
      container[index] = original;
      return false;
    }
    render();
    return true;
  }

  async function refineNutritionWithAI(targets) {
    const provider = state.settings.provider;
    const isGemini = provider === 'gemini';
    const apiKey = isGemini ? state.settings.geminiApiKey : state.settings.apiKey;
    if (!apiKey) throw new Error('No saved API key is available.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    let response;
    const prompt = `Refine a sports-nutrition planning estimate. Body weight: ${Math.round(targets.weightKg * 10) / 10} kg. Goal: ${targets.goalLabel}. Protein after training: ${targets.proteinAfter ? 'yes' : 'no'}. Use ISSN/ACSM daily protein guidance of 1.6-2.2 g/kg and 25-40 g leucine-rich protein after training. Calories are only a broad estimate because age, sex, height and activity are unknown; do not claim precision. Return ONLY JSON: {"proteinMin":number,"proteinMax":number,"proteinTarget":number,"calories":number,"rationale":"one concise sentence"}. All protein values are grams/day.`;
    try {
      response = await fetch(isGemini ? GEMINI_API_URL : API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: isGemini ? state.settings.geminiModel || DEFAULT_GEMINI_MODEL : AI_MODEL,
          messages: [{ role: 'system', content: 'You are a conservative sports-nutrition planning assistant. Return valid JSON only.' }, { role: 'user', content: prompt }],
          temperature: 0.1, max_tokens: 500, stream: false
        }),
        signal: controller.signal
      });
    } finally { clearTimeout(timeout); }
    if (!response.ok) throw new Error(`AI request failed (${response.status}).`);
    const result = await response.json();
    let content = result.choices?.[0]?.message?.content || '';
    if (Array.isArray(content)) content = content.map((part) => part.text || '').join('');
    const cleaned = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { return JSON.parse(cleaned); }
    catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start < 0 || end <= start) throw new Error('AI returned an unreadable response.');
      return JSON.parse(cleaned.slice(start, end + 1));
    }
  }

  function completeActiveWorkout(session) {
    if (!session || !isISO(session.date)) return false;
    const workout = workoutForDate(session.date);
    const routine = routineDescriptor(session.date, workout);
    const exercises = sanitizePerformance(session.exercises);
    state.logs[session.date] = {
      duration: Math.max(1, Math.min(1440, Math.round(Number(session.duration) || 1))),
      notes: '', completedAt: state.logs[session.date]?.completedAt || new Date().toISOString(),
      routineKey: routine.key, routineTitle: routine.title, exercises
    };
    exercises.forEach((exercise) => {
      const completed = exercise.sets.filter((set) => set.reps !== null && set.weight !== null);
      if (!completed.length) return;
      const latest = completed[completed.length - 1];
      state.weights[Progression.exerciseKey(exercise.name)] = { name: exercise.name, value: latest.weight, unit: latest.unit, updatedAt: new Date().toISOString() };
    });
    if (!saveState()) return false;
    announcePRs(exercises, session.date);
    selectDate(session.date);
    showToast(`Workout complete — ${state.logs[session.date].duration} minutes logged. Nice work.`);
    return true;
  }

  function formatRestTime(seconds) {
    const rounded = Math.max(0, Math.ceil(seconds));
    return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`;
  }

  function updateRestTimerUI() {
    $('#restTimerTime').textContent = formatRestTime(restTimerRemaining);
    $('#restTimerProgress').style.width = `${Math.max(0, Math.min(100, restTimerRemaining / Math.max(1, restTimerDuration) * 100))}%`;
    $('#restTimerLabel').textContent = restTimerRemaining <= 0 ? 'REST COMPLETE' : restTimerRunning ? 'REST' : 'REST PAUSED';
    $('#restTimerPause').textContent = restTimerRunning ? 'Pause' : restTimerRemaining <= 0 ? 'Again' : 'Resume';
    $$('[data-rest-seconds]').forEach((button) => button.classList.toggle('active', Number(button.dataset.restSeconds) === state.settings.restDuration));
  }

  function prepareRestAudio() {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      restAudioContext ||= new AudioContext();
      if (restAudioContext.state === 'suspended') restAudioContext.resume().catch(() => {});
    } catch { /* Audio is an optional enhancement. */ }
  }

  function playRestChime() {
    try {
      if (!restAudioContext) return;
      const now = restAudioContext.currentTime;
      const oscillator = restAudioContext.createOscillator();
      const gain = restAudioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(660, now);
      oscillator.frequency.setValueAtTime(880, now + .14);
      gain.gain.setValueAtTime(.0001, now);
      gain.gain.exponentialRampToValueAtTime(.045, now + .025);
      gain.gain.exponentialRampToValueAtTime(.0001, now + .32);
      oscillator.connect(gain).connect(restAudioContext.destination);
      oscillator.start(now); oscillator.stop(now + .34);
    } catch { /* Keep the visible timer usable without audio. */ }
  }

  function finishRestTimer() {
    clearInterval(restTimerInterval);
    restTimerInterval = null;
    restTimerRunning = false;
    restTimerRemaining = 0;
    updateRestTimerUI();
    playRestChime();
    try { navigator.vibrate?.([180, 80, 180]); } catch { /* Vibration is optional. */ }
  }

  function tickRestTimer() {
    restTimerRemaining = Math.max(0, (restTimerEndsAt - Date.now()) / 1000);
    if (restTimerRemaining <= 0) finishRestTimer();
    else updateRestTimerUI();
  }

  function startRestTimer(seconds = state.settings.restDuration) {
    const duration = Math.max(15, Math.min(3600, Math.round(Number(seconds) || 90)));
    clearInterval(restTimerInterval);
    restTimerDuration = duration;
    restTimerRemaining = duration;
    restTimerEndsAt = Date.now() + duration * 1000;
    restTimerRunning = true;
    moveOverlayElement($('#restTimer'));
    $('#restTimer').hidden = false;
    prepareRestAudio();
    updateRestTimerUI();
    restTimerInterval = setInterval(tickRestTimer, 250);
  }

  function toggleRestTimer() {
    if (restTimerRunning) {
      restTimerRemaining = Math.max(0, (restTimerEndsAt - Date.now()) / 1000);
      restTimerRunning = false;
      clearInterval(restTimerInterval);
      restTimerInterval = null;
      updateRestTimerUI();
      return;
    }
    if (restTimerRemaining <= 0) { startRestTimer(); return; }
    restTimerEndsAt = Date.now() + restTimerRemaining * 1000;
    restTimerRunning = true;
    prepareRestAudio();
    clearInterval(restTimerInterval);
    restTimerInterval = setInterval(tickRestTimer, 250);
    updateRestTimerUI();
  }

  function resetRestTimer() {
    clearInterval(restTimerInterval);
    restTimerInterval = null;
    restTimerRunning = false;
    restTimerDuration = state.settings.restDuration;
    restTimerRemaining = restTimerDuration;
    updateRestTimerUI();
  }

  function addRestTime() {
    if (restTimerRunning) {
      restTimerEndsAt += 30000;
      restTimerRemaining = (restTimerEndsAt - Date.now()) / 1000;
    } else restTimerRemaining += 30;
    restTimerDuration = Math.max(restTimerDuration, restTimerRemaining);
    updateRestTimerUI();
  }

  function initializeRestTimer() {
    $$('[data-rest-seconds]').forEach((button) => button.addEventListener('click', () => {
      state.settings.restDuration = Number(button.dataset.restSeconds);
      saveState();
      startRestTimer();
    }));
    $('#restTimerPause').addEventListener('click', toggleRestTimer);
    $('#restTimerReset').addEventListener('click', resetRestTimer);
    $('#restTimerAdd').addEventListener('click', addRestTime);
    $('#restTimerDismiss').addEventListener('click', () => {
      clearInterval(restTimerInterval);
      restTimerInterval = null;
      restTimerRunning = false;
      $('#restTimer').hidden = true;
    });
    $('#workoutLaunch').addEventListener('close', () => {
      document.body.append($('#restTimer'), $('#prToastRegion'));
    });
    restTimerRemaining = state.settings.restDuration;
    restTimerDuration = state.settings.restDuration;
    updateRestTimerUI();
  }

  function setPerformanceMetrics(set) {
    const reps = Number(set?.reps);
    const weight = Number(set?.weight);
    if (!Number.isFinite(reps) || reps <= 0 || !Number.isFinite(weight) || weight <= 0) return null;
    const weightKg = Progression.convertWeight(weight, set.unit, 'kg');
    return { reps, weightKg, oneRMKg: weightKg * (1 + reps / 30) };
  }

  function previousExerciseBest(exerciseName, excludeDate = null) {
    const key = Progression.exerciseKey(exerciseName);
    let best = null;
    Object.entries(state.logs).forEach(([date, log]) => {
      if (date === excludeDate) return;
      (log.exercises || []).filter((exercise) => Progression.exerciseKey(exercise.name) === key).forEach((exercise) => {
        (exercise.sets || []).map(setPerformanceMetrics).filter(Boolean).forEach((metrics) => {
          if (!best) best = { weightKg: 0, oneRMKg: 0 };
          best.weightKg = Math.max(best.weightKg, metrics.weightKg);
          best.oneRMKg = Math.max(best.oneRMKg, metrics.oneRMKg);
        });
      });
    });
    return best;
  }

  function findExercisePR(exercise, excludeDate) {
    const previous = previousExerciseBest(exercise.name, excludeDate);
    if (!previous) return null;
    const candidates = (exercise.sets || []).map((set) => ({ set, metrics: setPerformanceMetrics(set) })).filter((entry) => entry.metrics);
    if (!candidates.length) return null;
    const heaviest = candidates.reduce((best, entry) => entry.metrics.weightKg > best.metrics.weightKg ? entry : best);
    if (heaviest.metrics.weightKg > previous.weightKg + .001) {
      return { name: exercise.name, type: 'weight', value: Number(heaviest.set.weight), unit: heaviest.set.unit, metricKg: heaviest.metrics.weightKg };
    }
    const highestOneRM = candidates.reduce((best, entry) => entry.metrics.oneRMKg > best.metrics.oneRMKg ? entry : best);
    if (highestOneRM.metrics.oneRMKg > previous.oneRMKg + .001) {
      return { name: exercise.name, type: 'one-rm', value: Progression.convertWeight(highestOneRM.metrics.oneRMKg, 'kg', highestOneRM.set.unit), unit: highestOneRM.set.unit, metricKg: highestOneRM.metrics.oneRMKg };
    }
    return null;
  }

  function moveOverlayElement(element) {
    const workoutDialog = $('#workoutLaunch');
    (workoutDialog.open ? workoutDialog : document.body).append(element);
  }

  function showPRToast(pr) {
    const region = $('#prToastRegion');
    moveOverlayElement(region);
    const toast = makeElement('div', 'pr-toast');
    toast.append(makeElement('span', 'pr-toast-label', 'NEW PR'));
    const copy = document.createElement('div');
    copy.append(makeElement('strong', '', pr.name), makeElement('small', '', `${pr.type === 'weight' ? 'Top weight' : 'Estimated 1RM'} · ${formatWeight(pr.value)} ${pr.unit}`));
    toast.append(copy);
    region.append(toast);
    setTimeout(() => {
      toast.classList.add('leaving');
      setTimeout(() => toast.remove(), 220);
    }, 3600);
  }

  function announcePRs(exercises, excludeDate = null) {
    exercises.forEach((exercise) => {
      const pr = findExercisePR(exercise, excludeDate);
      if (!pr) return;
      const key = `${Progression.exerciseKey(pr.name)}:${pr.type}`;
      if ((notifiedPRs.get(key) || 0) >= pr.metricKg) return;
      notifiedPRs.set(key, pr.metricKg);
      showPRToast(pr);
    });
  }

  function handleActiveSetCompleted(checkbox) {
    if (!checkbox.checked) return;
    startRestTimer();
    const row = checkbox.closest('.session-set-row');
    const exerciseName = $('h3', checkbox.closest('.active-exercise-card'))?.textContent;
    if (!exerciseName || !row) return;
    const reps = $(`[data-performance-reps="${checkbox.dataset.setKey}"]`, row)?.value;
    const weight = $(`[data-performance-weight="${checkbox.dataset.setKey}"]`, row)?.value;
    announcePRs([{ name: exerciseName, sets: [{ reps, weight, unit: state.settings.weightUnit }] }]);
  }

  function initializeFeatures() {
    exerciseLibrary = window.FormExerciseLibrary.create({
      getRoutines: routineEntries,
      addExercise: addExerciseToRoutine,
      showToast
    });
    workoutLauncher = window.FormActiveWorkout.create({
      today: () => toISO(new Date()),
      workoutForDate,
      weightUnit: () => state.settings.weightUnit,
      workingWeight: (name) => currentWeight(Progression.exerciseKey(name)),
      hasAIKey: () => Boolean(state.settings.provider === 'gemini' ? state.settings.geminiApiKey : state.settings.apiKey),
      refineNutrition: refineNutritionWithAI,
      completeSession: completeActiveWorkout,
      openManualLog: (date, minutes) => {
        openLog(date);
        if (minutes) {
          $('#durationInput').value = String(minutes);
          updateDurationPresets();
        }
      }
    });
  }

  function bindEvents() {
    $$('.nav-tab[data-view]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
    $$('[data-go-progression]').forEach((button) => button.addEventListener('click', () => switchView('progression')));
    $('#progressionImportButton').addEventListener('click', openPlanImporter);
    $$('[data-unit]').forEach((button) => button.addEventListener('click', () => {
      if (state.settings.weightUnit === button.dataset.unit) return;
      state.settings.weightUnit = button.dataset.unit;
      saveState();
      renderProgression();
    }));
    $('#routineList').addEventListener('change', (event) => {
      if (event.target.matches('[data-weight-key]')) saveWorkingWeight(event.target);
    });
    $('#routineList').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target.matches('[data-weight-key]')) event.target.blur();
    });
    $('#authButton').addEventListener('click', () => {
      setAuthStatus('');
      renderAuthState();
      openDialog($('#authDialog'));
    });
    $('#emailAuthForm').addEventListener('submit', (event) => { event.preventDefault(); handleEmailAuth(false); });
    $('#emailSignUpButton').addEventListener('click', () => handleEmailAuth(true));
    $$('.oauth-button').forEach((button) => button.addEventListener('click', () => handleOAuth(button.dataset.provider)));
    $('#syncNowButton').addEventListener('click', syncNow);
    $('#signOutButton').addEventListener('click', signOut);
    $('#startWorkoutButton').addEventListener('click', () => workoutLauncher.start());
    $('#activeExerciseList').addEventListener('change', (event) => {
      const checkbox = event.target.closest('.session-set-check');
      if (checkbox) handleActiveSetCompleted(checkbox);
    });
    $('#calendarGrid').addEventListener('click', (event) => {
      const day = event.target.closest('.calendar-day');
      if (day) selectDate(day.dataset.date);
    });
    $('#previousMonth').addEventListener('click', () => changeMonth(-1));
    $('#nextMonth').addEventListener('click', () => changeMonth(1));
    $('#todayButton').addEventListener('click', () => selectDate(toISO(new Date())));
    $('#logTodayButton').addEventListener('click', () => openLog(toISO(new Date())));
    $('#logSelectedButton').addEventListener('click', () => openLog(selectedDate));
    $('#editDayButton').addEventListener('click', () => openEditor(selectedDate));
    $('#openPlanImport').addEventListener('click', openPlanImporter);
    $('#bannerImportButton').addEventListener('click', openPlanImporter);
    $('#logForm').addEventListener('submit', saveLog);
    $('#editDayForm').addEventListener('submit', saveEditedDay);
    $('#planImportForm').addEventListener('submit', handlePlanImport);
    $('#deleteLogButton').addEventListener('click', deleteLog);
    $('#clearDayButton').addEventListener('click', clearDayPlan);
    $('#durationInput').addEventListener('input', updateDurationPresets);
    $$('.duration-presets button').forEach((button) => button.addEventListener('click', () => {
      $('#durationInput').value = button.dataset.minutes;
      updateDurationPresets();
    }));
    $('#logDate').addEventListener('change', () => {
      if (isISO($('#logDate').value)) fillLogForm($('#logDate').value);
    });
    $$('[data-close]').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));
    $$('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    }));

    const zone = $('#uploadZone');
    ['dragenter', 'dragover'].forEach((type) => zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.add('dragging');
    }));
    ['dragleave', 'drop'].forEach((type) => zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.remove('dragging');
    }));
    zone.addEventListener('drop', (event) => extractPDF(event.dataTransfer.files[0]));
    $('#pdfFileInput').addEventListener('change', () => extractPDF($('#pdfFileInput').files[0]));
    $('#aiProvider').addEventListener('change', () => {
      updateAIProviderFields();
      saveAISettingsFromForm();
    });
    $('#geminiModelSelect').addEventListener('change', () => {
      updateAIProviderFields();
      saveAISettingsFromForm();
    });
    $('#customGeminiModelInput').addEventListener('change', saveAISettingsFromForm);
    $('#geminiApiKeyInput').addEventListener('change', saveAISettingsFromForm);
    $('#useAiParser').addEventListener('change', () => {
      state.settings.useAI = $('#useAiParser').checked;
      if (state.settings.useAI) $('#aiSettings').open = true;
      saveState();
    });
    $('#apiKeyInput').addEventListener('change', () => {
      state.settings.apiKey = $('#apiKeyInput').value.trim();
      saveState();
    });
    $('#exportButton').addEventListener('click', exportData);
    $('#importDataButton').addEventListener('click', () => $('#dataFileInput').click());
    $('#dataFileInput').addEventListener('change', () => importData($('#dataFileInput').files[0]));
  }

  function setupIntro() {
    const overlay = $('#introOverlay');
    const skipButton = $('#skipIntro');
    const replayButton = $('#replayIntro');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let autoTimer;
    let fadeTimer;

    function finish() {
      overlay.hidden = true;
      overlay.classList.remove('intro-active', 'is-leaving');
      document.body.classList.remove('intro-open');
      if (document.activeElement === skipButton) replayButton.focus({ preventScroll: true });
    }

    function dismiss(immediately = false) {
      clearTimeout(autoTimer);
      clearTimeout(fadeTimer);
      if (immediately || reducedMotion.matches) {
        finish();
        return;
      }
      overlay.classList.add('is-leaving');
      fadeTimer = setTimeout(finish, 400);
    }

    function play() {
      clearTimeout(autoTimer);
      clearTimeout(fadeTimer);
      if (reducedMotion.matches) {
        finish();
        return;
      }
      overlay.classList.remove('intro-active', 'is-leaving');
      overlay.hidden = false;
      document.body.classList.add('intro-open');
      void overlay.offsetWidth;
      overlay.classList.add('intro-active');
      skipButton.focus({ preventScroll: true });
      autoTimer = setTimeout(() => dismiss(), 2000);
    }

    skipButton.addEventListener('click', () => dismiss(true));
    replayButton.addEventListener('click', play);
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') dismiss(true);
    });
    play();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !['http:', 'https:'].includes(window.location.protocol)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Offline shell registration failed:', error));
    }, { once: true });
  }

  setupIntro();
  initializeFeatures();
  bindEvents();
  initializeProgressionChart();
  initializeRestTimer();
  render();
  renderAuthState();
  setupSupabase();
  registerServiceWorker();
})();







