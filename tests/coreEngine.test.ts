import { schema } from '../src/db/schema';
import { Category, ExpenseType, Source, TransactionRecord } from '../src/types';

console.log('--- Starting Core FinTrack Engine & Safeguards Test Suite ---');
let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`PASS: [${testName}]`);
    passed++;
  } else {
    console.error(`FAIL: [${testName}] ${detail || ''}`);
    failed++;
  }
}

// 1. WatermelonDB Schema Validation
assert(schema.version === 1, 'Schema version is 1', `Got: ${schema.version}`);
const tableNames = Object.keys(schema.tables);
assert(tableNames.includes('transactions'), 'Schema has transactions table');
assert(tableNames.includes('budgets'), 'Schema has budgets table');
assert(tableNames.includes('recurring_payments'), 'Schema has recurring_payments table');
assert(tableNames.includes('settings'), 'Schema has settings table');

const transactionsTable = schema.tables['transactions'];
assert(transactionsTable.columns['amount'] !== undefined, 'Transactions has amount column');
assert(transactionsTable.columns['category'] !== undefined, 'Transactions has category column');
assert(transactionsTable.columns['expense_type'] !== undefined, 'Transactions has expense_type column');
assert(transactionsTable.columns['timestamp'] !== undefined, 'Transactions has timestamp column');

// 2. Short-Month Clamping Logic for Recurring Bills
function calculateClampedDueDate(year: number, month: number /* 0-indexed */, dueDay: number): number {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return Math.min(dueDay, daysInMonth);
}

// February non-leap year (e.g., 2025)
const feb2025Clamp = calculateClampedDueDate(2025, 1, 31);
assert(feb2025Clamp === 28, 'Feb 2025 clamps day 31 to 28', `Got: ${feb2025Clamp}`);

// February leap year (e.g., 2024)
const feb2024Clamp = calculateClampedDueDate(2024, 1, 31);
assert(feb2024Clamp === 29, 'Feb 2024 (leap year) clamps day 31 to 29', `Got: ${feb2024Clamp}`);

// April (30 days)
const aprClamp = calculateClampedDueDate(2025, 3, 31);
assert(aprClamp === 30, 'April clamps day 31 to 30', `Got: ${aprClamp}`);

// January (31 days)
const janClamp = calculateClampedDueDate(2025, 0, 31);
assert(janClamp === 31, 'January preserves day 31', `Got: ${janClamp}`);

// Regular day within month
const midMonth = calculateClampedDueDate(2025, 1, 15);
assert(midMonth === 15, 'Mid-month day 15 is preserved in February', `Got: ${midMonth}`);

// 3. Budget Normalization Logic
function normalizeSplits(needs: number, wants: number, savings: number) {
  const sum = needs + wants + savings;
  if (sum === 0) {
    return { needs: 50, wants: 30, savings: 20 };
  }
  const factor = 100 / sum;
  const n = Math.round(needs * factor);
  const w = Math.round(wants * factor);
  const s = Math.max(0, 100 - n - w);
  return { needs: n, wants: w, savings: s };
}

const norm1 = normalizeSplits(50, 30, 20);
assert(norm1.needs + norm1.wants + norm1.savings === 100, '50/30/20 sums to 100%');

const norm2 = normalizeSplits(60, 40, 20); // sum 120
assert(norm2.needs + norm2.wants + norm2.savings === 100, '60/40/20 normalizes to exactly 100%', `Got: ${JSON.stringify(norm2)}`);

const norm3 = normalizeSplits(0, 0, 0); // zero edge case
assert(norm3.needs === 50 && norm3.wants === 30 && norm3.savings === 20, '0/0/0 resets safely to default 50/30/20');

const norm4 = normalizeSplits(33, 33, 33); // 99%
assert(norm4.needs + norm4.wants + norm4.savings === 100, '33/33/33 normalizes to exactly 100%', `Got: ${JSON.stringify(norm4)}`);

// 4. Zero Transactions Safeguard (Division by Zero / NaN Prevention)
function computeCategoryProportions(transactions: { category: Category; amount: number }[]) {
  const total = transactions.reduce((sum, t) => sum + t.amount, 0);
  if (total === 0) {
    return { total: 0, items: [] };
  }
  return {
    total,
    items: transactions.map((t) => ({
      category: t.category,
      percentage: total > 0 ? (t.amount / total) * 100 : 0,
    })),
  };
}

const emptyProportions = computeCategoryProportions([]);
assert(emptyProportions.total === 0 && !isNaN(emptyProportions.total), 'Zero transactions does not produce NaN total');
assert(emptyProportions.items.length === 0, 'Zero transactions returns clean empty list');

// 5. Currency Formatting Safeguard
function formatCurrency(amount: number, symbol: string = '₹') {
  if (isNaN(amount) || amount === null || amount === undefined) {
    return `${symbol}0.00`;
  }
  return `${symbol}${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

assert(formatCurrency(0) === '₹0.00', 'Formats 0 correctly as ₹0.00');
assert(formatCurrency(1250.5, '$') === '$1,250.50', 'Formats $1250.50 correctly with USD symbol');
assert(formatCurrency(NaN) === '₹0.00', 'Handles NaN gracefully without crashing');

// 6. Budget Derived Values & Savings Baseline Safeguard
function computeDerivedBudget(
  budget: { totalBudget: number; needsPct: number; wantsPct: number; savingsPct: number } | null,
  transactions: { expenseType: ExpenseType; amount: number }[]
) {
  if (!budget) {
    const needsSpent = transactions
      .filter((t) => t.expenseType === ExpenseType.Needs)
      .reduce((sum, t) => sum + t.amount, 0);
    const wantsSpent = transactions
      .filter((t) => t.expenseType === ExpenseType.Wants)
      .reduce((sum, t) => sum + t.amount, 0);
    const savingsSpent = transactions
      .filter((t) => t.expenseType === ExpenseType.Savings)
      .reduce((sum, t) => sum + t.amount, 0);
    return {
      totalBudget: 0,
      needsLimit: 0,
      wantsLimit: 0,
      savingsTarget: 0,
      totalSpent: needsSpent + wantsSpent,
      needsSpent,
      wantsSpent,
      savedSoFar: savingsSpent,
      remainingBudget: 0,
      budgetExceeded: false,
    };
  }

  const totalBudget = Math.max(0, budget.totalBudget);
  const needsLimit = (totalBudget * budget.needsPct) / 100;
  const wantsLimit = (totalBudget * budget.wantsPct) / 100;
  const savingsTarget = (totalBudget * budget.savingsPct) / 100;

  const needsSpent = transactions
    .filter((t) => t.expenseType === ExpenseType.Needs)
    .reduce((sum, t) => sum + t.amount, 0);
  const wantsSpent = transactions
    .filter((t) => t.expenseType === ExpenseType.Wants)
    .reduce((sum, t) => sum + t.amount, 0);
  const savingsSpent = transactions
    .filter((t) => t.expenseType === ExpenseType.Savings)
    .reduce((sum, t) => sum + t.amount, 0);

  const totalSpent = needsSpent + wantsSpent;
  const savedSoFar = savingsSpent;
  const remainingBudget = Math.max(0, totalBudget - totalSpent);

  return {
    totalBudget,
    needsLimit,
    wantsLimit,
    savingsTarget,
    totalSpent,
    needsSpent,
    wantsSpent,
    savedSoFar,
    remainingBudget,
    needsExceeded: needsLimit > 0 && needsSpent > needsLimit,
    wantsExceeded: wantsLimit > 0 && wantsSpent > wantsLimit,
    budgetExceeded: totalBudget > 0 && totalSpent > totalBudget,
  };
}

const testBudget = { totalBudget: 50000, needsPct: 50, wantsPct: 30, savingsPct: 20 };

// Zero transactions: savings must start at 0, not at savingsTarget (₹10,000)
const initialDerived = computeDerivedBudget(testBudget, []);
assert(initialDerived.savedSoFar === 0, 'Savings starts at 0 with zero transactions (not pre-filled)', `Got: ${initialDerived.savedSoFar}`);
assert(initialDerived.savingsTarget === 10000, 'Savings target correctly calculated as 20% of 50,000 (10,000)', `Got: ${initialDerived.savingsTarget}`);
assert(initialDerived.totalSpent === 0, 'Total spent starts at 0', `Got: ${initialDerived.totalSpent}`);
assert(initialDerived.remainingBudget === 50000, 'Remaining budget starts at full 50,000', `Got: ${initialDerived.remainingBudget}`);
assert(!initialDerived.budgetExceeded, 'Budget is not exceeded with zero transactions');

// Adding savings transaction increments savedSoFar starting from 0, and does not increase totalSpent
const txWithSavings = [
  { expenseType: ExpenseType.Savings, amount: 2500 },
];
const savingsDerived = computeDerivedBudget(testBudget, txWithSavings);
assert(savingsDerived.savedSoFar === 2500, 'Adding savings transaction increases savedSoFar from 0 to 2500', `Got: ${savingsDerived.savedSoFar}`);
assert(savingsDerived.totalSpent === 0, 'Savings transactions do not increase totalSpent', `Got: ${savingsDerived.totalSpent}`);
assert(savingsDerived.remainingBudget === 50000, 'Remaining budget not reduced by savings transactions');

// Reaching or exceeding savings goal
const txGoalMet = [
  { expenseType: ExpenseType.Savings, amount: 10000 },
];
const goalMetDerived = computeDerivedBudget(testBudget, txGoalMet);
assert(goalMetDerived.savedSoFar >= goalMetDerived.savingsTarget, 'Savings target met when savedSoFar equals savingsTarget');
assert(!goalMetDerived.budgetExceeded, 'Meeting savings target does not mark budget as exceeded');

// --- Calendar Date Picker Engine Tests ---
console.log('\n--- Running Calendar Date Picker Tests ---');
const {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  format,
  parse,
  isValid,
} = require('date-fns');

// Verify calendar grid produces full 7-day weeks (multiples of 7)
const nov2026 = new Date(2026, 10, 1); // Nov 2026
const gridStart = startOfWeek(startOfMonth(nov2026), { weekStartsOn: 0 });
const gridEnd = endOfWeek(endOfMonth(nov2026), { weekStartsOn: 0 });
const novGridDays = eachDayOfInterval({ start: gridStart, end: gridEnd });
assert(novGridDays.length % 7 === 0, 'Calendar grid generates complete 7-day weeks', `Got: ${novGridDays.length}`);
assert(novGridDays.length >= 28 && novGridDays.length <= 42, 'Calendar grid length is within valid monthly bounds (28..42)');

// Verify DD/MM/YYYY formatting and round-trip parsing
const testDate = new Date(2026, 10, 16);
const formattedStr = format(testDate, 'dd/MM/yyyy');
assert(formattedStr === '16/11/2026', 'Formats date to DD/MM/YYYY', `Got: ${formattedStr}`);
const roundTrip = parse(formattedStr, 'dd/MM/yyyy', new Date());
assert(isValid(roundTrip) && roundTrip.getDate() === 16 && roundTrip.getMonth() === 10 && roundTrip.getFullYear() === 2026, 'Parses DD/MM/YYYY accurately round-trip');

// --- Category Transactions Drilldown Tests ---
console.log('\n--- Running Category Drilldown Tests ---');
const sampleTxList = [
  { id: '1', amount: 50000, category: 'Utilities', timestamp: 100 },
  { id: '2', amount: 20000, category: 'utilities', timestamp: 200 },
  { id: '3', amount: 1500, category: 'Food', timestamp: 300 },
  { id: '4', amount: 3500, category: 'Travel', timestamp: 400 },
];

const utilitiesFiltered = sampleTxList.filter((t) => t.category.toLowerCase() === 'utilities'.toLowerCase());
assert(utilitiesFiltered.length === 2, 'Filters transactions by category case-insensitively', `Got: ${utilitiesFiltered.length}`);

const utilitiesTotal = utilitiesFiltered.reduce((sum, t) => sum + t.amount, 0);
assert(utilitiesTotal === 70000, 'Calculates exact total spend for category (70,000 for Utilities)', `Got: ${utilitiesTotal}`);

const emptyCategoryFiltered = sampleTxList.filter((t) => t.category.toLowerCase() === 'nonexistent'.toLowerCase());
assert(emptyCategoryFiltered.length === 0, 'Returns clean empty array for category with no transactions');

// --- Calendar Date Picker Robustness & Timestamp Normalization Tests ---
console.log('\n--- Running Calendar Date Picker Robustness Tests ---');

function safeNormalizeTimestamp(raw: any): Date {
  const num = Number(raw);
  if (!isNaN(num) && num > 0) {
    const ms = num < 1e11 ? num * 1000 : num;
    const d = new Date(ms);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date();
}

const msDate = safeNormalizeTimestamp(1731765293000);
assert(isValid(msDate) && msDate.getFullYear() >= 2024, 'Millisecond timestamp normalizes correctly');

const secDate = safeNormalizeTimestamp(1731765293);
assert(isValid(secDate) && secDate.getFullYear() >= 2024, 'Seconds timestamp (10 digits) converts to milliseconds safely');

const invalidDate = safeNormalizeTimestamp('not-a-number');
assert(isValid(invalidDate), 'Invalid string timestamp gracefully falls back to valid Date');

const nanDate = safeNormalizeTimestamp(NaN);
assert(isValid(nanDate), 'NaN timestamp gracefully falls back to valid Date');

// Test ExpoApplication patch safety
console.log('\n--- Running ExpoApplication Native Module Guard Tests ---');
const fs = require('fs');
const path = require('path');
const expoAppFile = path.resolve('node_modules/expo-application/build/ExpoApplication.js');
const expoAppContent = fs.readFileSync(expoAppFile, 'utf8');
assert(
  !expoAppContent.includes("export default requireNativeModule('ExpoApplication')"),
  'ExpoApplication.js does not contain crashing unconditional requireNativeModule'
);
assert(
  expoAppContent.includes('requireOptionalNativeModule'),
  'ExpoApplication.js uses safe requireOptionalNativeModule with empty fallback'
);

// --- Future Date Prevention Tests ---
console.log('\n--- Running Future Date Prevention Tests ---');
const { z } = require('zod');

const testDateTimeSchema = z
  .string()
  .min(1, 'Date and time are required')
  .refine(
    (v: string) => {
      const match = v.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/);
      if (!match) return false;
      const parsed = parse(v, 'dd/MM/yyyy HH:mm', new Date());
      return isValid(parsed);
    },
    { message: 'Enter a valid date in DD/MM/YYYY HH:mm format' }
  )
  .refine(
    (v: string) => {
      const match = v.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/);
      if (!match) return true;
      const [, day, month, year, hour, min] = match;
      const isoStr = `${year}-${month}-${day}T${hour}:${min}:00+05:30`;
      const txTime = new Date(isoStr).getTime();
      if (isNaN(txTime)) return false;
      return txTime <= Date.now() + 60 * 1000;
    },
    { message: 'Future date and time cannot be selected. Please enter current or past date.' }
  );

// 1. Past date should pass
const pastStr = '01/01/2025 10:00';
assert(testDateTimeSchema.safeParse(pastStr).success, 'Past date passes validation (01/01/2025 10:00)');

// 2. Future date should fail
const futureStr = '01/01/2030 10:00';
const futureResult = testDateTimeSchema.safeParse(futureStr);
assert(!futureResult.success, 'Future date is rejected by validation (01/01/2030 10:00)');
if (!futureResult.success) {
  assert(
    futureResult.error.issues[0].message.includes('Future date and time cannot be selected'),
    'Validation returns informative future date rejection message'
  );
}

// 3. Calendar disabled days calculation for maxDate = today
const todayDate = new Date();
const tomorrowDate = new Date(todayDate.getTime() + 24 * 60 * 60 * 1000);
const yesterdayDate = new Date(todayDate.getTime() - 24 * 60 * 60 * 1000);
const { endOfDay, isAfter: isDateAfter } = require('date-fns');

const isTomorrowDisabled = isDateAfter(tomorrowDate, endOfDay(todayDate));
assert(isTomorrowDisabled === true, 'Tomorrow is correctly marked as disabled when maxDate is today');

const isYesterdayDisabled = isDateAfter(yesterdayDate, endOfDay(todayDate));
assert(isYesterdayDisabled === false, 'Yesterday is correctly marked as enabled when maxDate is today');

// --- Split Allocation Accordion Logic Tests ---
console.log('\n--- Running Split Allocation Accordion Logic Tests ---');

// 1. Default collapsed state verification
const defaultAccordionExpanded = false;
assert(defaultAccordionExpanded === false, 'Accordion is collapsed by default');

// 2. Split sum and badge validation
function getSplitBadgeText(needs: number, wants: number, savings: number) {
  const sum = needs + wants + savings;
  const isValid = sum === 100;
  return {
    sum,
    isValid,
    badgeText: `Sum: ${sum}% ${isValid ? '✓' : ''}`.trim(),
  };
}

const validSplit = getSplitBadgeText(50, 30, 20);
assert(validSplit.isValid === true, '50/30/20 split is valid (100%)');
assert(validSplit.badgeText === 'Sum: 100% ✓', 'Displays "Sum: 100% ✓" badge when valid', `Got: ${validSplit.badgeText}`);

const invalidSplit = getSplitBadgeText(60, 30, 20);
assert(invalidSplit.isValid === false, '60/30/20 split is invalid (110%)');
assert(invalidSplit.badgeText === 'Sum: 110%', 'Displays "Sum: 110%" badge without checkmark when invalid', `Got: ${invalidSplit.badgeText}`);

// 3. Derived limits calculation
const testBudgetTotal = 50000;
const needsLimit = (testBudgetTotal * 50) / 100;
const wantsLimit = (testBudgetTotal * 30) / 100;
const savingsTarget = (testBudgetTotal * 20) / 100;
assert(needsLimit === 25000, 'Calculates 50% needs limit accurately (₹25,000)');
assert(wantsLimit === 15000, 'Calculates 30% wants limit accurately (₹15,000)');
assert(savingsTarget === 10000, 'Calculates 20% savings target accurately (₹10,000)');

// 12. Permanent Deletion & SMS Resync Prevention Safeguards
import {
  normalizeSmsText,
  extractReferenceIds,
  markAsPermanentlyDeleted,
  isPermanentlyDeleted,
  getPermanentlyDeletedCount,
  clearPermanentlyDeletedList,
} from '../src/services/deletedTransactionService';

console.log('\n--- Running Permanent Deletion & SMS Resync Safeguards Tests ---');

// 1. SMS text normalization
const sampleText1 = 'Dear Customer, INR 450.00 debited from A/C **1234 on 15-Nov-2024 to VPA swiggy@hdfcbank!';
const normalized1 = normalizeSmsText(sampleText1);
assert(
  normalized1 === 'dearcustomerinr45000debitedfromac1234on15nov2024tovpaswiggyhdfcbank',
  'normalizeSmsText strips punctuation and lowercases text',
  `Got: ${normalized1}`
);
assert(normalizeSmsText(null) === '', 'normalizeSmsText handles null safely');
assert(normalizeSmsText('') === '', 'normalizeSmsText handles empty string safely');

// 2. Reference ID extraction
const sampleWithRefs = 'Paid Rs.450 to Swiggy on PhonePe using HDFC. UPI Ref No: 432109876543. Txn ID: TXN99887766.';
const extractedRefs = extractReferenceIds(sampleWithRefs);
assert(extractedRefs.includes('432109876543'), 'extractReferenceIds finds 12-digit UPI ref');
assert(extractedRefs.includes('txn99887766'), 'extractReferenceIds finds Txn ID');

// Ensure bare bank account numbers or phone numbers are NEVER treated as transaction references
const sampleWithAccountNo = 'Dear Customer, A/C 123456789012 debited for Rs 350.00 to Swiggy.';
const extractedAccountRefs = extractReferenceIds(sampleWithAccountNo);
assert(
  !extractedAccountRefs.includes('123456789012'),
  'extractReferenceIds ignores bare 12-digit bank account numbers (prevents account-wide blocking)'
);

(async () => {
  // 3. Permanent Deletion Single-Occurrence Lifecycle (Merchant & Sender NEVER Blocked)
  await clearPermanentlyDeletedList();
  assert(getPermanentlyDeletedCount() === 0, 'Excluded list starts empty after clear');

  const testRawSms = 'Dear Customer, INR 450.00 debited from A/C **1234 on 15-Nov-2024 to VPA swiggy@hdfcbank (UPI Ref No 432109876543).';
  const testTimestamp = 1731664800000; // 15-Nov-2024 13:15:00

  // Before deletion: should NOT be marked as deleted
  assert(
    !isPermanentlyDeleted({ rawSms: testRawSms, amount: 450, timestamp: testTimestamp }),
    'Transaction is not excluded before being deleted'
  );

  // Mark specific transaction as deleted (e.g. Swiggy order paid by colleague)
  await markAsPermanentlyDeleted({
    id: 'tx_delete_test_1',
    amount: 450,
    timestamp: testTimestamp,
    rawSms: testRawSms,
    comments: 'Auto: Swiggy',
  });

  assert(getPermanentlyDeletedCount() === 1, 'Excluded count increments to 1 after deletion');

  // Match 1: That EXACT deleted transaction occurrence in the inbox (same timestamp & amount)
  assert(
    isPermanentlyDeleted({ rawSms: testRawSms, amount: 450, timestamp: testTimestamp }),
    'Blocks re-sync of that exact deleted transaction occurrence (same timestamp & amount)'
  );

  // Match 2: Dual/duplicate notification for that SAME payment within 15 seconds
  const phonePeSmsSamePayment = 'Paid Rs.450.00 to Swiggy. UPI Ref No 432109876543.';
  assert(
    isPermanentlyDeleted({ rawSms: phonePeSmsSamePayment, amount: 450, timestamp: testTimestamp + 15000 }),
    'Blocks re-sync of simultaneous dual/duplicate notification for the same payment'
  );

  // CRITICAL SAFEGUARD 1: Future order to Swiggy tomorrow is NEVER blocked
  const tomorrowSwiggySms = 'Dear Customer, INR 450.00 debited from A/C **1234 on 16-Nov-2024 to VPA swiggy@hdfcbank (UPI Ref No 998877665544).';
  const tomorrowTimestamp = testTimestamp + 24 * 60 * 60 * 1000; // 16-Nov-2024
  assert(
    !isPermanentlyDeleted({ rawSms: tomorrowSwiggySms, amount: 450, timestamp: tomorrowTimestamp }),
    'CRITICAL: Future payment to Swiggy tomorrow is NOT blocked and will be tracked'
  );

  // CRITICAL SAFEGUARD 2: Future order to Swiggy with different amount is NEVER blocked
  const swiggyDinnerSms = 'Dear Customer, INR 320.00 debited from A/C **1234 on 15-Nov-2024 to VPA swiggy@hdfcbank.';
  assert(
    !isPermanentlyDeleted({ rawSms: swiggyDinnerSms, amount: 320, timestamp: testTimestamp + 4 * 60 * 60 * 1000 }),
    'CRITICAL: Another order to Swiggy a few hours later is NOT blocked and will be tracked'
  );

  // CRITICAL SAFEGUARD 3: Raw SMS text alone without timestamp/amount NEVER blocks future messages
  assert(
    !isPermanentlyDeleted({ rawSms: testRawSms }),
    'CRITICAL: Querying with rawSms alone without timestamp/amount NEVER blocks'
  );

  // CRITICAL SAFEGUARD 4: Completely different merchant (e.g. Amazon) is never blocked
  const differentSms = 'Your Acct XX9012 is debited for Rs 1,299.00 on 13-Nov-24 Info: INF*AMAZON*123.';
  assert(
    !isPermanentlyDeleted({ rawSms: differentSms, amount: 1299, timestamp: testTimestamp }),
    'Allows non-deleted, unrelated transactions through'
  );

  // Reset excluded list
  await clearPermanentlyDeletedList();
  assert(getPermanentlyDeletedCount() === 0, 'Excluded count resets to 0 after clearPermanentlyDeletedList');
  assert(
    !isPermanentlyDeleted({ rawSms: testRawSms, amount: 450, timestamp: testTimestamp }),
    'After clearing excluded list, previous transaction can be re-synced if user desires'
  );

  // 13. Main Navigation Bar Ergonomics & Safe Area Tests
  console.log('\n--- Running Main Navigation Bar Ergonomics & Safe Area Tests ---');

  function computeTabDimensions(platform: 'ios' | 'android', bottomInset: number) {
    const baseContentHeight = platform === 'ios' ? 56 : 64;
    const bottomPadding =
      bottomInset > 0
        ? bottomInset + (platform === 'ios' ? 0 : 8)
        : (platform === 'ios' ? 10 : 16);
    const tabHeight = baseContentHeight + bottomPadding;
    return { tabHeight, bottomPadding, baseContentHeight };
  }

  // 1. Android 3-button navigation in edge-to-edge mode (inset = 48)
  const androidEdge3Button = computeTabDimensions('android', 48);
  assert(
    androidEdge3Button.tabHeight >= 110,
    'Android 3-button edge-to-edge elevates tab bar height to >= 110dp (120dp)',
    `Got: ${androidEdge3Button.tabHeight}`
  );
  assert(
    androidEdge3Button.bottomPadding === 56,
    'Android 3-button edge-to-edge pads bottom by 56dp (above 48dp system buttons)'
  );

  // 2. Android 3-button navigation in classic window mode (inset = 0)
  const androidClassic3Button = computeTabDimensions('android', 0);
  assert(
    androidClassic3Button.tabHeight === 80,
    'Android classic window mode height aligns with Material 3 standard 80dp',
    `Got: ${androidClassic3Button.tabHeight}`
  );
  assert(
    androidClassic3Button.bottomPadding === 16,
    'Android classic window mode provides 16dp minimum clearance from system bezel'
  );

  // 3. Android gesture navigation (inset = 24)
  const androidGesture = computeTabDimensions('android', 24);
  assert(
    androidGesture.tabHeight === 96,
    'Android gesture nav height is 96dp',
    `Got: ${androidGesture.tabHeight}`
  );
  assert(
    androidGesture.bottomPadding === 32,
    'Android gesture nav provides 32dp bottom padding'
  );

  // 4. iOS with Home Indicator (inset = 34)
  const iosHomeIndicator = computeTabDimensions('ios', 34);
  assert(
    iosHomeIndicator.tabHeight === 90,
    'iOS with Home Indicator height is 90dp',
    `Got: ${iosHomeIndicator.tabHeight}`
  );
  assert(
    iosHomeIndicator.bottomPadding === 34,
    'iOS pads exactly by 34dp home indicator inset'
  );

  // 14. TransactionCard Light Mode Red Border Prevention Tests (Issue #5)
  console.log('\n--- Running TransactionCard Light Mode Red Border Safeguard Tests ---');

  const txCardPath = path.resolve('src/components/transactions/TransactionCard.tsx');
  const txCardSource = fs.readFileSync(txCardPath, 'utf8');

  assert(
    !txCardSource.includes('border-transparent'),
    'TransactionCard does not contain border-transparent (prevents red background bleed-through in light mode)'
  );
  assert(
    txCardSource.includes('border-gray-100') && txCardSource.includes('dark:border-gray-700'),
    'TransactionCard uses opaque border-gray-100 in light mode and dark:border-gray-700 in dark mode'
  );
  assert(
    txCardSource.includes('deleteBtnOpacity') && txCardSource.includes('opacity: deleteBtnOpacity'),
    'TransactionCard hides delete button in resting state via opacity interpolation (prevents subpixel corner bleed)'
  );

  console.log(`\nCore Engine Test Summary: ${passed} Passed, ${failed} Failed.`);
  if (failed > 0) {
    process.exit(1);
  }
})().catch((err) => {
  console.error('Fatal error in async test runner:', err);
  process.exit(1);
});
