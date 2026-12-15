(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FormProgression = api;
})(typeof window !== 'undefined' ? window : globalThis, () => {
  'use strict';

  const KG_PER_LB = 0.45359237;

  function exerciseKey(name) {
    return String(name || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function parseSetCount(value) {
    const match = String(value || '').match(/\d+(?:\.\d+)?/);
    if (!match) return 0;
    return Math.max(0, Math.min(100, Math.floor(Number(match[0]))));
  }

  function parseRepRange(value) {
    const text = String(value || '').trim();
    if (!text || /\b(?:sec(?:ond)?s?|min(?:ute)?s?)\b/i.test(text)) return null;
    const range = text.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
    if (range) {
      const min = Number(range[1]);
      const max = Number(range[2]);
      return max >= min ? { min, max } : { min: max, max: min };
    }
    const single = text.match(/\d+(?:\.\d+)?/);
    return single ? { min: Number(single[0]), max: Number(single[0]) } : null;
  }

  function unit(value) {
    return value === 'kg' ? 'kg' : 'lbs';
  }

  function convertWeight(value, fromUnit, toUnit) {
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    const from = unit(fromUnit);
    const to = unit(toUnit);
    if (from === to) return number;
    return from === 'lbs' ? number * KG_PER_LB : number / KG_PER_LB;
  }

  function liftCategory(name) {
    return /\b(?:squats?|deadlifts?|leg press|hip thrusts?|lunges?|split squats?|step[- ]?ups?|romanian deadlifts?|rdls?|good mornings?|power cleans?|clean and jerks?)\b/i.test(String(name || ''))
      ? 'lower-compound'
      : 'upper-isolation';
  }

  function loadIncrease(name, displayUnit) {
    const category = liftCategory(name);
    if (unit(displayUnit) === 'kg') {
      return category === 'lower-compound' ? { min: 2.5, max: 5, category } : { min: 1.25, max: 2.5, category };
    }
    return category === 'lower-compound' ? { min: 5, max: 10, category } : { min: 2.5, max: 5, category };
  }

  function sessionQualifies(entry, targetSets, topReps) {
    if (!entry || !Array.isArray(entry.sets) || entry.sets.length < targetSets) return false;
    return entry.sets.slice(0, targetSets).every((set) => Number.isFinite(Number(set?.reps)) && Number(set.reps) >= topReps);
  }

  function doubleProgression(logs, exercise, displayUnit = 'lbs', currentWeight = null) {
    const targetSets = parseSetCount(exercise?.sets);
    const repRange = parseRepRange(exercise?.reps);
    const key = exerciseKey(exercise?.name);
    if (!targetSets || !repRange || !key) return null;

    const sessions = Object.entries(logs || {})
      .filter(([date, log]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && log && typeof log === 'object')
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([date, log]) => ({ date, entry: (Array.isArray(log.exercises) ? log.exercises : []).find((item) => exerciseKey(item?.name) === key) }))
      .filter((session) => session.entry);

    if (sessions.length < 2) return null;
    const qualifyingSessions = sessions.slice(-2);
    if (!qualifyingSessions.every((session) => sessionQualifies(session.entry, targetSets, repRange.max))) return null;

    const selectedUnit = unit(displayUnit);
    const increase = loadIncrease(exercise.name, selectedUnit);
    let baseWeight = currentWeight === null || currentWeight === '' ? null : Number(currentWeight);
    if (!Number.isFinite(baseWeight) || baseWeight < 0) {
      baseWeight = null;
      const latestSets = qualifyingSessions[1].entry.sets.slice(0, targetSets);
      const weights = latestSets
        .filter((set) => set?.weight !== null && set?.weight !== '' && Number.isFinite(Number(set?.weight)) && Number(set.weight) >= 0)
        .map((set) => convertWeight(set.weight, set.unit, selectedUnit));
      if (weights.length) baseWeight = Math.max(...weights);
    }

    return {
      key,
      sessions: qualifyingSessions.map((session) => session.date),
      topReps: repRange.max,
      targetSets,
      unit: selectedUnit,
      increase,
      baseWeight,
      suggestedMin: baseWeight === null ? null : baseWeight + increase.min,
      suggestedMax: baseWeight === null ? null : baseWeight + increase.max
    };
  }

  function sessionVolume(log, displayUnit = 'lbs') {
    if (!log || !Array.isArray(log.exercises)) return 0;
    return log.exercises.reduce((logTotal, exercise) => logTotal + (Array.isArray(exercise?.sets) ? exercise.sets : []).reduce((exerciseTotal, set) => {
      const reps = Number(set?.reps);
      const weight = Number(set?.weight);
      if (!Number.isFinite(reps) || reps <= 0 || !Number.isFinite(weight) || weight < 0) return exerciseTotal;
      const converted = convertWeight(weight, set.unit, displayUnit);
      return exerciseTotal + reps * converted;
    }, 0), 0);
  }

  function averageDuration(logs) {
    const durations = (Array.isArray(logs) ? logs : Object.values(logs || {}))
      .map((log) => Number(log?.duration))
      .filter((duration) => Number.isFinite(duration) && duration > 0);
    return durations.length ? durations.reduce((total, duration) => total + duration, 0) / durations.length : 0;
  }

  return { exerciseKey, parseSetCount, parseRepRange, convertWeight, liftCategory, loadIncrease, doubleProgression, sessionVolume, averageDuration };
});
