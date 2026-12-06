import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ELIGIBILITY_LIMIT = 25_000;
const BREAKOUT_VISITS = 100_000;
const FORECAST_DAYS = 30;
const RATE_WINDOW = 4;
const GROWTH_HORIZON = 17;
const VISIT_OFFSET = 10;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

type Snapshot = { games: Game[] };
type GameFeatures = {
  recentRate: number;
  logTrend: number;
  launchWeight: number;
  engagement: number;
  abruptSpike: boolean;
};

function parseSnapshot(source: string): Snapshot {
  // The short example and full snapshots supply the same forecast fields.
  return JSON.parse(source) as Snapshot;
}

function mean(counts: readonly number[]): number {
  return counts.reduce((total, count) => total + count, 0) / Math.max(1, counts.length);
}

function recentDailyMean(counts: readonly number[]): number {
  return mean(counts.slice(-RATE_WINDOW));
}

function estimatePlatformDrift(games: readonly Game[]): number {
  // Established games provide a reference for platform-wide traffic.
  const established = games.filter(game =>
    game.visits >= ELIGIBILITY_LIMIT && game.days_since_release >= 28
  );
  const ratios = established.map(({ daily_visits: counts }) =>
    recentDailyMean(counts) / Math.max(1, mean(counts.slice(0, RATE_WINDOW)))
  );
  ratios.sort((left, right) => left - right);
  return ratios[Math.floor(ratios.length / 2)] ?? 1;
}

function fitLogTrend(history: readonly number[]): number {
  // A slope in log space measures proportional growth per day.
  const midpoint = (history.length - 1) / 2;
  let weightedVisits = 0;
  let squaredOffsets = 0;
  for (const [day, visits] of history.entries()) {
    const offset = day - midpoint;
    weightedVisits += offset * Math.log(visits + VISIT_OFFSET);
    squaredOffsets += offset ** 2;
  }
  return weightedVisits / Math.max(1, squaredOffsets);
}

function extractFeatures(game: Game): GameFeatures {
  // Ignore the zero padding before a game was released.
  const history = game.daily_visits.slice(-game.days_since_release);
  const favoriteRate = game.favorites / Math.max(1, game.visits);
  return {
    recentRate: recentDailyMean(history),
    logTrend: fitLogTrend(history),
    launchWeight: Math.max(0, (7 - history.length) / 6),
    engagement: 4 * favoriteRate + 0.014 * game.avg_session_min,
    abruptSpike: history.some((visits, day) =>
      day > 0 && visits > 5 * (history[day - 1] + VISIT_OFFSET)
    ),
  };
}

function projectAdditionalVisits(features: GameFeatures, platformDrift: number): number {
  const { recentRate, logTrend, launchWeight, engagement, abruptSpike } = features;
  const platformChange = platformDrift - 1;
  const trendCap = launchWeight > 0 ? 0.10 + 0.35 * Math.max(0, platformChange) : 0.25;
  const momentum = Math.min(logTrend, trendCap) * (1 - launchWeight);
  // Short histories lean on a launch prior. Sudden jumps have lower persistence.
  const launchPrior = launchWeight * (0.8 + 3 * platformChange);
  const spikeDiscount = abruptSpike ? 4 : 0;
  const logGrowth = GROWTH_HORIZON * momentum + engagement + launchPrior - spikeDiscount;
  return FORECAST_DAYS * recentRate * Math.exp(logGrowth);
}

const MIN_CLEARANCE = 0.75;
const NORMAL_PICK_CAP = 7;
const SHORT_NORMAL_PICK_CAP = 4;
const CLEARANCE_DROP_RATIO = 2;

function pickCap(platformDrift: number): number {
  // The practice weeks support shorter lists as platform traffic weakens.
  if (platformDrift < 0.85) return 0;
  if (platformDrift < 0.99) return 2;
  if (platformDrift > 1.15) return 10;
  return NORMAL_PICK_CAP;
}

export function rank(games: Game[]): string[] {
  const platformDrift = estimatePlatformDrift(games);
  const limit = pickCap(platformDrift);
  if (limit === 0) return [];

  const candidates = games
    .filter(game => game.visits < ELIGIBILITY_LIMIT)
    .map(game => {
      const additionalVisits = projectAdditionalVisits(extractFeatures(game), platformDrift);
      const remainingVisits = BREAKOUT_VISITS - game.visits;
      return { id: game.id, clearance: additionalVisits / remainingVisits };
    })
    .filter(candidate => candidate.clearance >= MIN_CLEARANCE)
    .sort((left, right) => right.clearance - left.clearance);

  // A sharp drop after the leading pair is evidence for a short normal-week list.
  const clearLeadingPair = candidates.length >= 3 &&
    candidates[1].clearance >= CLEARANCE_DROP_RATIO * candidates[2].clearance;
  const adjustedLimit = limit === NORMAL_PICK_CAP && clearLeadingPair
    ? SHORT_NORMAL_PICK_CAP
    : limit;
  return candidates.slice(0, adjustedLimit).map(candidate => candidate.id);
}

export function run(inputDirectory = '/input', outputDirectory = '/output'): void {
  for (const filename of readdirSync(inputDirectory)) {
    if (!filename.endsWith('.in')) continue;
    const snapshot = parseSnapshot(readFileSync(join(inputDirectory, filename), 'utf8'));
    const answer = { ranked: rank(snapshot.games) };
    const outputName = filename.slice(0, -3) + '.out';
    writeFileSync(join(outputDirectory, outputName), JSON.stringify(answer) + '\n');
  }
}

if (import.meta.main) run();
