(() => {
  'use strict';

  const STORAGE_KEY = 'form-workout-tracker-v1';
  const API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
  const AI_MODEL = 'moonshotai/kimi-k3.1-pro';
  const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
  const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  let state = loadState();
  let selectedDate = toISO(new Date());
  let viewDate = startOfMonth(fromISO(selectedDate));
  let toastTimer;

  function emptySchedule() {
    return { weekdays: {}, dates: {}, cycle: null };
  }

  function defaultState() {
    return { version: 1, schedule: emptySchedule(), logs: {}, settings: { useAI: false, apiKey: '', provider: 'nvidia', geminiApiKey: '', geminiModel: DEFAULT_GEMINI_MODEL } };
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

  function sanitizeState(raw) {
    const clean = defaultState();
    if (!raw || typeof raw !== 'object') return clean;
    clean.schedule = normalizeSchedule(raw.schedule);
    Object.entries(raw.logs || {}).forEach(([date, log]) => {
      const duration = Number(log?.duration);
      if (isISO(date) && log && Number.isFinite(duration) && duration > 0 && duration <= 1440) {
        clean.logs[date] = { duration: Math.round(duration), notes: cleanText(log.notes, 3000), completedAt: cleanText(log.completedAt, 50) || new Date().toISOString() };
      }
    });
    clean.settings.useAI = Boolean(raw.settings?.useAI);
    clean.settings.apiKey = cleanText(raw.settings?.apiKey, 500);
    clean.settings.provider = raw.settings?.provider === 'gemini' ? 'gemini' : 'nvidia';
    clean.settings.geminiApiKey = cleanText(raw.settings?.geminiApiKey, 500);
    clean.settings.geminiModel = cleanText(raw.settings?.geminiModel, 120) || DEFAULT_GEMINI_MODEL;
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

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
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

  function fillLogForm(iso) {
    const log = state.logs[iso];
    $('#logDate').value = iso;
    $('#durationInput').value = String(log?.duration || 45);
    $('#logNotes').value = log?.notes || '';
    $('#deleteLogButton').classList.toggle('hidden', !log);
    $('#logTitle').textContent = log ? 'Edit your workout log' : 'Log your workout';
    const workout = workoutForDate(iso);
    $('#logSubtitle').textContent = workout ? workout.title : 'Small wins become lasting momentum.';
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
    state.logs[iso] = {
      duration,
      notes: cleanText($('#logNotes').value, 3000),
      completedAt: state.logs[iso]?.completedAt || new Date().toISOString()
    };
    if (!saveState()) return;
    $('#logDialog').close();
    selectDate(iso);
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

  function exportData() {
    const data = sanitizeState(state);
    data.settings.apiKey = '';
    data.settings.geminiApiKey = '';
    const payload = { app: 'Form Workout Tracker', version: 1, exportedAt: new Date().toISOString(), data };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `form-workout-backup-${toISO(new Date())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Backup exported. Your API key was not included.');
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

  function bindEvents() {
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

  setupIntro();
  bindEvents();
  render();
})();







