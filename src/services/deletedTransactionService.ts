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
 * Extracts potential banking reference numbers (UPI ref, Txn ID, UTR) from SMS text.
 */
export function extractReferenceIds(text?: string | null): string[] {
  if (!text) return [];
  const refs: string[] = [];

  // UPI Reference No (12 digits)
  const upiMatches = text.match(/\b\d{12}\b/g);
  if (upiMatches) refs.push(...upiMatches);

  // General Ref / Txn ID patterns (e.g., "Ref: 12345678", "Txn: ABC12345")
  const refPatterns = [
    /(?:upi\s*ref|ref\s*no|ref|txn\s*id|txn|utr)[:\s#]*([a-zA-Z0-9]{8,22})/gi,
  ];

  for (const pattern of refPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1]) refs.push(match[1].toLowerCase());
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
      const trimmed = record.rawSms.trim().toLowerCase();
      deletedExactTextSignatures.add(trimmed);

      const normalized = normalizeSmsText(record.rawSms);
      if (normalized) {
        deletedNormalizedTextSignatures.add(normalized);
      }

      const refs = extractReferenceIds(record.rawSms);
      for (const ref of refs) {
        deletedReferenceSignatures.add(`ref_${ref}_${record.amount}`);
      }
    }
  }
}

/**
 * Records a transaction as permanently deleted.
 * Generates multiple deduplication signatures so future SMS syncs ignore it.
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
      `[deletedTransactionService] Permanently blacklisted transaction ID: ${tx.id}, Amount: ₹${tx.amount}`
    );
  } catch (error) {
    console.error('[deletedTransactionService] Failed to save deleted transaction:', error);
  }
}

/**
 * Checks whether an incoming or inbox SMS corresponds to a permanently deleted transaction.
 *
 * @param query.rawSms Full body text of the SMS
 * @param query.amount Optional parsed amount
 * @param query.timestamp Timestamp in milliseconds when the SMS was received
 * @returns true if the message should be ignored and NOT re-imported
 */
export function isPermanentlyDeleted(query: {
  rawSms?: string | null;
  amount?: number | null;
  timestamp?: number | null;
}): boolean {
  const { rawSms, amount, timestamp } = query;

  // 1. Match by exact raw SMS text
  if (rawSms) {
    const trimmed = rawSms.trim().toLowerCase();
    if (deletedExactTextSignatures.has(trimmed)) {
      return true;
    }

    // 2. Match by normalized SMS text (ignores whitespace, newlines, minor punctuation)
    const normalized = normalizeSmsText(rawSms);
    if (normalized && deletedNormalizedTextSignatures.has(normalized)) {
      return true;
    }

    // 3. Match by reference ID (UPI ref, UTR, Txn ID) if amount is known
    if (amount && amount > 0) {
      const refs = extractReferenceIds(rawSms);
      for (const ref of refs) {
        if (deletedReferenceSignatures.has(`ref_${ref}_${amount}`)) {
          return true;
        }
      }
    }
  }

  // 4. Match by Amount + Timestamp proximity (within 3 minutes = 180,000 ms)
  if (amount && amount > 0 && timestamp && timestamp > 0) {
    const PROXIMITY_WINDOW_MS = 3 * 60 * 1000; // 3 minutes

    for (const record of deletedRecords) {
      if (Math.abs(record.amount - amount) < 0.01) {
        const timeDiff = Math.abs(record.timestamp - timestamp);
        if (timeDiff <= PROXIMITY_WINDOW_MS) {
          return true;
        }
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
