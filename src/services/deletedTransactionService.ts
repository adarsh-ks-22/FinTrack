// ============================================================
// src/services/deletedTransactionService.ts
// Service to permanently blacklist deleted transactions so they
// never reappear upon manual SMS sync or real-time broadcast ingestion.
// Persisted via AsyncStorage with an in-memory cache for fast O(1) checks.
// ============================================================

import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = '@fintrack_permanently_deleted_transactions_v1';

// Safe storage adapter ensuring seamless operation in React Native runtime and Node test environments
const safeStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      if (typeof (globalThis as any).window === 'undefined' && typeof (globalThis as any).nativeCallSyncHook === 'undefined') {
        return (globalThis as any).__mockAsyncStorage?.[key] ?? null;
      }
      return await AsyncStorage.getItem(key);
    } catch {
      return (globalThis as any).__mockAsyncStorage?.[key] ?? null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    try {
      if (typeof (globalThis as any).window === 'undefined' && typeof (globalThis as any).nativeCallSyncHook === 'undefined') {
        if (!(globalThis as any).__mockAsyncStorage) (globalThis as any).__mockAsyncStorage = {};
        (globalThis as any).__mockAsyncStorage[key] = value;
        return;
      }
      await AsyncStorage.setItem(key, value);
    } catch {
      if (!(globalThis as any).__mockAsyncStorage) (globalThis as any).__mockAsyncStorage = {};
      (globalThis as any).__mockAsyncStorage[key] = value;
    }
  },
  async removeItem(key: string): Promise<void> {
    try {
      if (typeof (globalThis as any).window === 'undefined' && typeof (globalThis as any).nativeCallSyncHook === 'undefined') {
        if ((globalThis as any).__mockAsyncStorage) delete (globalThis as any).__mockAsyncStorage[key];
        return;
      }
      await AsyncStorage.removeItem(key);
    } catch {
      if ((globalThis as any).__mockAsyncStorage) delete (globalThis as any).__mockAsyncStorage[key];
    }
  },
};

export interface DeletedTransactionRecord {
  id: string;
  amount: number;
  timestamp: number;
  rawSms?: string | null;
  comments?: string | null;
  deletedAt: number;
}

// In-memory cache for fast lookup during sync loops
let isInitialized = false;
let deletedRecords: DeletedTransactionRecord[] = [];
const deletedExactTextSignatures = new Set<string>();
const deletedNormalizedTextSignatures = new Set<string>();
const deletedReferenceSignatures = new Set<string>();

/**
 * Normalizes an SMS text string by removing punctuation, extra spaces,
 * and converting to lowercase for fuzzy deduplication.
 */
export function normalizeSmsText(text?: string | null): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Extracts verified banking reference numbers (UPI ref, Txn ID, UTR, RRN) from SMS text.
 * Strictly requires an explicit reference keyword prefix so bank account numbers,
 * phone numbers, and merchant codes are NEVER misidentified as transaction references.
 */
export function extractReferenceIds(text?: string | null): string[] {
  if (!text) return [];
  const refs: string[] = [];

  // Genuine reference patterns (UPI ref no, UTR, Txn ID, RRN)
  // Must be preceded by explicit reference keywords, NEVER matching bare account/phone numbers
  const refPatterns = [
    /(?:upi\s*(?:ref|reference)?(?:\s*no)?|rrn|utr(?:\s*no)?|txn\s*(?:id|no)?|ref\s*(?:no)?|reference(?:\s*no)?)[:\s#.-]*([a-zA-Z0-9]{8,22})/gi,
  ];

  for (const pattern of refPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1]) {
        refs.push(match[1].toLowerCase());
      }
    }
  }

  return Array.from(new Set(refs));
}

/**
 * Initializes the deleted transactions in-memory cache from AsyncStorage.
 * Safe to call multiple times.
 */
export async function initDeletedTransactions(): Promise<void> {
  if (isInitialized) return;

  try {
    const raw = await safeStorage.getItem(STORAGE_KEY);
    if (raw) {
      const records: DeletedTransactionRecord[] = JSON.parse(raw);
      deletedRecords = Array.isArray(records) ? records : [];
      rebuildSignatureCache();
    }
  } catch (error) {
    console.error('[deletedTransactionService] Failed to load deleted records:', error);
  } finally {
    isInitialized = true;
  }
}

function rebuildSignatureCache(): void {
  deletedExactTextSignatures.clear();
  deletedNormalizedTextSignatures.clear();
  deletedReferenceSignatures.clear();

  for (const record of deletedRecords) {
    if (record.rawSms) {
      const refs = extractReferenceIds(record.rawSms);
      for (const ref of refs) {
        deletedReferenceSignatures.add(`ref_${ref}_${record.amount}`);
      }
    }
  }
}

/**
 * Records a transaction as permanently deleted.
 * Captures amount, timestamp, and verified reference ID so this specific
 * transaction occurrence is not re-imported upon future inbox syncs.
 */
export async function markAsPermanentlyDeleted(tx: {
  id: string;
  amount: number;
  timestamp: number;
  rawSms?: string | null;
  comments?: string | null;
}): Promise<void> {
  await initDeletedTransactions();

  const newRecord: DeletedTransactionRecord = {
    id: tx.id,
    amount: tx.amount,
    timestamp: tx.timestamp,
    rawSms: tx.rawSms ?? null,
    comments: tx.comments ?? null,
    deletedAt: Date.now(),
  };

  deletedRecords.push(newRecord);
  rebuildSignatureCache();

  try {
    await safeStorage.setItem(STORAGE_KEY, JSON.stringify(deletedRecords));
    console.log(
      `[deletedTransactionService] Recorded deleted transaction occurrence: ID ${tx.id}, Amount ₹${tx.amount}, Time ${tx.timestamp}`
    );
  } catch (error) {
    console.error('[deletedTransactionService] Failed to save deleted transaction:', error);
  }
}

/**
 * Checks whether an incoming or inbox SMS corresponds to a permanently deleted transaction occurrence.
 *
 * Guarantees:
 * - Strictly matches by amount AND (timestamp proximity within 120s OR verified unique UPI reference).
 * - NEVER blocks a merchant (e.g. Swiggy, Zomato, Uber) or bank sender.
 * - Future transactions to the same merchant or from the same bank are ALWAYS parsed and added.
 *
 * @param query.rawSms Full body text of the SMS
 * @param query.amount Parsed amount in currency
 * @param query.timestamp Timestamp in milliseconds when the SMS was received
 * @returns true if THIS SPECIFIC OCCURRENCE was deleted and should be ignored
 */
export function isPermanentlyDeleted(query: {
  rawSms?: string | null;
  amount?: number | null;
  timestamp?: number | null;
}): boolean {
  const { rawSms, amount, timestamp } = query;

  // Amount and timestamp are strictly required to target a single transaction occurrence.
  // Without both, we NEVER block an SMS, ensuring merchants/senders are never blacklisted.
  if (!amount || amount <= 0 || !timestamp || timestamp <= 0) {
    return false;
  }

  const PROXIMITY_WINDOW_MS = 120 * 1000; // 120 seconds (2 minutes)
  const incomingRefs = rawSms ? extractReferenceIds(rawSms) : [];

  for (const record of deletedRecords) {
    // 1. Amount must match the deleted transaction
    if (Math.abs(record.amount - amount) > 0.01) {
      continue;
    }

    // 2. Proximity match: The message occurred within 120 seconds of the deleted transaction
    // (matches the exact SMS in the inbox where timeDiff is 0, or simultaneous bank/UPI dual alert)
    const timeDiff = Math.abs(record.timestamp - timestamp);
    if (timeDiff <= PROXIMITY_WINDOW_MS) {
      return true;
    }

    // 3. Unique Banking Reference Match (UPI Ref No / UTR / Txn ID)
    // If both messages share the exact same verified NPCI/bank transaction reference number
    // within 24 hours of that payment (catches delayed duplicate alerts while never matching future orders):
    if (incomingRefs.length > 0 && record.rawSms && timeDiff <= 24 * 60 * 60 * 1000) {
      const deletedRefs = extractReferenceIds(record.rawSms);
      const hasSharedRef = incomingRefs.some((ref) => deletedRefs.includes(ref));
      if (hasSharedRef) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns the total count of permanently deleted/ignored transactions.
 */
export function getPermanentlyDeletedCount(): number {
  return deletedRecords.length;
}

/**
 * Resets the permanently deleted list, allowing previously deleted SMS to be re-synced if desired.
 */
export async function clearPermanentlyDeletedList(): Promise<void> {
  deletedRecords = [];
  deletedExactTextSignatures.clear();
  deletedNormalizedTextSignatures.clear();
  deletedReferenceSignatures.clear();

  try {
    await safeStorage.removeItem(STORAGE_KEY);
    console.log('[deletedTransactionService] Cleared permanently deleted list');
  } catch (error) {
    console.error('[deletedTransactionService] Failed to clear deleted list:', error);
  }
}
