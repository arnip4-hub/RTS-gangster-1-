import type { FinanceReport, Gang, ID, Order, WorldState } from './types';
import { addMessage } from './events';
import { recordCashPeak } from './scoring';
import { originalSkimFraction } from './originalWages';
import { observeTargetRace } from './targetRace';

/** Weekly retainer for keeping the Courthouse Clerk on the gang's payroll. */
export const CLERK_PAYROLL_WEEKLY_COST = 175;

export function skimRate(loyalty: number, organization: number): number {
  return Math.min(.4, Math.max(0, (60 - loyalty) / 260) + Math.max(0, (3 - organization) * .02));
}

export function recordTakings(w: WorldState, personId: ID, gross: number, declared: number, scopeKey?: string): void {
  w.personTakings ??= {};
  const old = w.personTakings[personId];
  const entry = old?.week === w.week ? old : { week: w.week, gross: 0, declared: 0 };
  entry.gross += gross; entry.declared += declared; w.personTakings[personId] = entry;
  if (scopeKey) {
    const ledger = (w.auditTakings ??= {}), prior = ledger[scopeKey];
    if (prior && prior.week === w.week - 1 && prior.week >= 1) {
      (w.prevAuditTakings ??= {})[scopeKey] = { ...prior };
    }
    const scoped = prior?.week === w.week && prior.targetPersonId === personId ? prior : { week: w.week, gross: 0, declared: 0, targetPersonId: personId };
    scoped.gross += gross; scoped.declared += declared; ledger[scopeKey] = scoped;
  }
}

/** The lieutenant handles the crew's takings, using the same skimming rule as managers. */
export function receiveOrderCash(w: WorldState, gang: Gang, order: Order, kind: keyof FinanceReport['income'], gross: number): number {
  const lt = w.people[w.teams[order.teamId]?.lieutenantId];
  const collector = lt?.gangId === gang.id && lt.status !== 'dead' ? lt : order.assignedIds.map(id => w.people[id]).find(p => p?.status === 'active');
  // The original city uses the original greed skim (0x48E140).
  const rate = !collector ? 0 : w.cityLayout?.original ? originalSkimFraction(collector, gang.id) : skimRate(collector.loyalty, collector.skills.organization);
  const declared = collector && gross > 0 ? Math.round(gross * (1 - rate)) : gross;
  if (collector) recordTakings(w, collector.id, gross, declared, `person:${collector.id}`);
  receiveCash(w, gang, kind, declared);
  return declared;
}

export function openFinances(w: WorldState, gang: Gang, partial = false): FinanceReport {
  if (!partial) gang.weeklyDiscretionarySpent = 0;
  return gang.finances = {
    week: w.week, openingCash: gang.cash, closingCash: gang.cash, partial,
    income: { legal: 0, illegal: 0, protection: 0, other: 0 },
    costs: { wages: 0, purchases: 0, upkeep: 0, tax: 0 },
    taxableProfit: 0, riskyIncome: 0, closedSiteUpkeep: 0, campaignCost: 0,
  };
}

/** Old ledgers cannot separate asset proceeds/operating purchases retrospectively. */
export function currentFinances(w: WorldState, gang: Gang): FinanceReport {
  const report = gang.finances ?? openFinances(w, gang, true);
  if (report.taxableProfit == null) {
    report.taxableProfit = report.income.legal + report.income.illegal + report.income.protection - report.costs.wages - report.costs.upkeep;
    report.partial = true;
  }
  if (report.riskyIncome == null) {
    report.riskyIncome = Math.max(0, report.income.illegal) + Math.max(0, report.income.protection);
    report.partial = true;
  }
  return report;
}

export function recordRiskyIncome(w: WorldState, gang: Gang, amount: number): void {
  const report = currentFinances(w, gang);
  report.riskyIncome! += Math.max(0, amount);
}

function bookReceipt(w: WorldState, gang: Gang, kind: keyof FinanceReport['income'], amount: number, profit: number): void {
  const report = currentFinances(w, gang);
  gang.cash += amount;
  recordCashPeak(w, gang);
  report.income[kind] += amount;
  report.taxableProfit! += profit;
  report.closingCash = gang.cash;
  gang.lastWeekIncome[kind] += amount;
}

export function receiveCash(w: WorldState, gang: Gang, kind: keyof FinanceReport['income'], amount: number): void {
  bookReceipt(w, gang, kind, amount, amount);
  if (kind !== 'legal') recordRiskyIncome(w, gang, amount);
  observeTargetRace(w, [gang.id]);
}

export function receiveAssetCash(w: WorldState, gang: Gang, proceeds: number, basis: number): void {
  bookReceipt(w, gang, 'other', proceeds, proceeds - basis);
  observeTargetRace(w, [gang.id]);
}

export function payCash(
  w: WorldState,
  gang: Gang,
  kind: keyof FinanceReport['costs'],
  amount: number,
  treatment: 'operating' | 'capital' = 'operating',
  ventureCapital = false,
): void {
  const report = currentFinances(w, gang);
  recordCashPeak(w, gang);
  gang.cash -= amount;
  report.costs[kind] += amount;
  if (kind !== 'tax' && treatment !== 'capital') report.taxableProfit! -= amount;
  report.closingCash = gang.cash;
  if (kind !== 'tax') gang.lastWeekCosts[kind] += amount;
  if (ventureCapital) {
    if (gang.ventureEscrow != null && amount > 0) {
      gang.ventureEscrow = Math.max(0, gang.ventureEscrow - amount);
    }
  } else if (kind === 'purchases' && amount > 0) {
    gang.weeklyDiscretionarySpent = (gang.weeklyDiscretionarySpent ?? 0) + amount;
  }
}

export function financeNet(report: FinanceReport): number {
  return Object.values(report.income).reduce((a, b) => a + b, 0) - Object.values(report.costs).reduce((a, b) => a + b, 0);
}

export function closeFinances(w: WorldState): void {
  for (const gang of Object.values(w.gangs)) {
    const report = gang.finances ?? openFinances(w, gang, true);
    gang.lastFinanceReport = { ...report, closingCash: gang.cash, income: { ...report.income }, costs: { ...report.costs } };
  }
}

/** Settle the weekly Courthouse Clerk retainer ($175/wk), dropping the mole if the gang cannot pay. */
export function settleCourtClerkPayroll(w: WorldState, gang: Gang): void {
  if (!gang.courtClerkPayroll || gang.eliminated) return;
  if (gang.cash >= CLERK_PAYROLL_WEEKLY_COST) {
    payCash(w, gang, 'upkeep', CLERK_PAYROLL_WEEKLY_COST);
    const report = currentFinances(w, gang);
    report.courtClerkCost = (report.courtClerkCost ?? 0) + CLERK_PAYROLL_WEEKLY_COST;
  } else {
    gang.courtClerkPayroll = false;
    w.weekLog.push(`${gang.name} could not cover the courthouse clerk's $${CLERK_PAYROLL_WEEKLY_COST}/wk retainer; clerk dropped.`);
    if (gang.isPlayer) {
      addMessage(
        w,
        'failed',
        `Could not cover the courthouse clerk's $${CLERK_PAYROLL_WEEKLY_COST}/wk retainer — the clerk cut ties with your gang.`,
      );
    }
  }
}
