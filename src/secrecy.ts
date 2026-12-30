// TOWNHALL (CHG-TOWNHALL-20261229-PUBLISHED, unreleased, 30 Dec 2026). Owner's decision: the record of who voted is left out whenever the published
// figures could show how a unit voted. This file answers that one question, from the figures and the weights of those who voted only, never from the ballots,
// so the answer itself tells nothing that the figures do not.
//   The record is left out when, for any point or post: fewer than 3 voted; an option has 100%, or every option has 0%;
//   or the weights are unequal and there is a voter for whom every way of reaching the figures has the same filling-in (also "nothing chosen") or the same option;
//   or the weights are unequal and more than a handful voted, or there are too many combinations to check (when in doubt, it is left out).
// The work is bounded hard, because one request of the free plan has very little computing time and the result is saved in that same request.

export const WHO_VOTED_WHY = "Who voted is not shown for this vote, because the figures could show how a unit voted.";
export const FEWEST_VOTERS = 3;
export const MOST_WEIGHTED_VOTERS = 7; // unequal weights: above this, left out without working anything out
const MOST_BALLOTS = 200, BUDGET = 3_000; // steps of the check: a few thousandths of a second at the very most

export interface Figures {
  /** How many options have a figure. */
  options: number;
  /** The most of them one voter may choose. */
  max: number;
  /** An option that is chosen alone ("None of the above"): its index, or -1. */
  alone: number;
  /** A voter may choose nothing. */
  blank: boolean;
  /** The published share of the weight for each option, to one decimal. */
  percent: number[];
}

/** Every way one voter can fill in one point or post, or null when there are too many to check. */
function ballotsOf(q: Figures): number[][] | null {
  const out: number[][] = q.blank ? [[]] : [];
  const pick = (from: number, chosen: number[]): boolean => {
    for (let o = from; o < q.options; o++) {
      if (o === q.alone) continue;
      const next = [...chosen, o];
      if (out.push(next) > MOST_BALLOTS) return false;
      if (next.length < q.max && !pick(o + 1, next)) return false;
    }
    return true;
  };
  if (!pick(0, [])) return null;
  if (q.alone >= 0) out.push([q.alone]);
  return out;
}

/** Unequal weights: is there a voter whose filling-in, or one option of it, is the same in every way of reaching the figures? True also when it cannot be checked within the budget. */
function pinned(weights: number[], q: Figures, spend: { left: number }): boolean {
  const ballots = ballotsOf(q);
  if (!ballots || (spend.left -= ballots.length) < 0) return true;
  const total = weights.reduce((a, b) => a + b, 0);
  const share = (x: number) => Math.round((x / total) * 1000) / 10;
  const most = q.percent.map((p) => Math.min(total, Math.floor(((p * 10 + 0.5) * total) / 1000))); // no option's weight can be above this
  for (const w of new Set(weights)) { // voters of the same weight are in the same position
    const others = [...weights]; others.splice(others.indexOf(w), 1);
    let states = new Map<string, number[]>([["", q.percent.map(() => 0)]]);
    for (const v of others) {
      const next = new Map<string, number[]>();
      for (const s of states.values()) for (const b of ballots) {
        if (--spend.left < 0) return true;
        if (b.some((o) => s[o]! + v > most[o]!)) continue;
        const t = s.slice(); for (const o of b) t[o]! += v;
        next.set(t.join(","), t);
      }
      states = next;
    }
    let common: number[] | null = null, fitting = 0; // the options found in every ballot this voter could have cast, and how many ballots that is
    for (const b of ballots) {
      let fits = false;
      for (const s of states.values()) {
        if (--spend.left < 0) return true;
        if (s.every((x, o) => share(x + (b.includes(o) ? w : 0)) === q.percent[o])) { fits = true; break; }
      }
      if (!fits) continue;
      fitting++;
      common = common === null ? b : common.filter((o) => b.includes(o));
      if (fitting > 1 && !common.length) break;
    }
    if (common === null || common.length || fitting === 1) return true; // one ballot only fits: it is known, also when it is a blank one
  }
  return false;
}

/** `weights`: one for each unit that voted. */
export function couldShowAChoice(weights: number[], questions: Figures[]): boolean {
  if (weights.length < FEWEST_VOTERS) return true;
  if (questions.some((q) => q.percent.some((p) => p >= 100) || q.percent.every((p) => p === 0))) return true;
  if (weights.every((w) => w === weights[0])) return false; // equal weights: only a figure that covers everybody shows anyone's choice
  if (weights.length > MOST_WEIGHTED_VOTERS) return true;
  const spend = { left: BUDGET };
  return questions.some((q) => pinned(weights, q, spend));
}
