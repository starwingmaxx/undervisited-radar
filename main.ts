import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function mean(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function slope(values: number[]) {
  const center = (values.length - 1) / 2;
  let covariance = 0;
  let variance = 0;
  for (const [index, value] of values.entries()) {
    const offset = index - center;
    covariance += offset * Math.log(value + 10);
    variance += offset * offset;
  }
  return covariance / Math.max(1, variance);
}

export function rank(games: Game[]) {
  const drift = games.filter(g => g.visits >= 25000 && g.days_since_release >= 28)
    .map(g => mean(g.daily_visits.slice(-4)) / Math.max(1, mean(g.daily_visits.slice(0, 4))))
    .sort((a, b) => a - b);
  const platform = drift[Math.floor(drift.length / 2)] ?? 1;
  if (platform < 0.85) return [];

  const candidates = games.filter(g => g.visits < 25000).map(g => {
    // Pre-release zeros are padding. A sudden jump in the active history
    // is evidence of a transient spike even if the full-window slope is high.
    const history = g.daily_visits.slice(-g.days_since_release);
    const recent = mean(history.slice(-4));
    const spike = history.some((count, index) =>
      index > 0 && count > 5 * (history[index - 1] + 10));
    const trend = slope(history);
    // Shrink short-history estimates toward a launch prior tied to platform drift.
    const launch = Math.max(0, 1 - (history.length - 1) / 6);
    const growthLimit = history.length < 7 ? 0.10 + 0.35 * Math.max(0, platform - 1) : 0.25;
    const momentum = Math.min(growthLimit, trend) * (1 - launch);
    const engagement = 4 * g.favorites / Math.max(1, g.visits) + 0.014 * g.avg_session_min;
    // Use a damped growth horizon to compare the forecast with the visits still needed.
    const projection = 30 * recent * Math.exp(
      17 * momentum + engagement + launch * (0.8 + 3 * (platform - 1)) - (spike ? 4 : 0)
    );
    return { id: g.id, score: projection / (100000 - g.visits) };
  });
  return candidates.sort((a, b) => b.score - a.score)
    .filter(g => g.score >= 0.75).slice(0, platform > 1.15 ? 10 : platform < 0.99 ? 3 : 7)
    .map(g => g.id);
}

export function run(inputDirectory = '/input', outputDirectory = '/output') {
  for (const file of readdirSync(inputDirectory).filter(name => name.endsWith('.in'))) {
    const snapshot = JSON.parse(readFileSync(inputDirectory + '/' + file, 'utf8'));
    const ranked = rank(snapshot.games);
    writeFileSync(outputDirectory + '/' + file.slice(0, -3) + '.out', JSON.stringify({ ranked }) + '\n');
  }
}

if (import.meta.main) run();
