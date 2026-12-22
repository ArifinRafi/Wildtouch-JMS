import { Component } from "@/lib/models/Component";

export interface StockRequirement {
  code?: string;
  label?: string;
  qtyRequired?: number;
  deducted?: boolean;
}

/**
 * Deduct confirmed-order component requirements from inventory.
 * Walks every inventory item sharing the code (stock for one code can be split
 * across items), flooring each at 0. Returns the requirements marked deducted.
 */
export async function applyStockDeduction(requirements: StockRequirement[]): Promise<StockRequirement[]> {
  const out: StockRequirement[] = [];
  for (const r of requirements) {
    const code = String(r.code ?? "").trim();
    const qty = Math.max(0, Math.floor(Number(r.qtyRequired) || 0));
    if (!code || qty <= 0) { out.push({ ...r, deducted: false }); continue; }
    let remaining = qty;
    const docs = await Component.find({ code }).sort({ qtyAvailable: -1 });
    for (const doc of docs) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Math.max(0, doc.qtyAvailable ?? 0));
      if (take > 0) {
        await Component.updateOne({ _id: doc._id }, { $inc: { qtyAvailable: -take } });
        remaining -= take;
      }
    }
    // deducted=true means we attempted the deduction for this requirement
    // (even if stock ran short, what was there has been taken).
    out.push({ ...r, code, qtyRequired: qty, deducted: docs.length > 0 });
  }
  return out;
}

/** Put a deleted order's deducted components back into inventory. */
export async function restoreStockDeduction(requirements: unknown): Promise<void> {
  if (!Array.isArray(requirements)) return;
  for (const raw of requirements as StockRequirement[]) {
    if (!raw || raw.deducted !== true) continue;
    const code = String(raw.code ?? "").trim();
    const qty = Math.max(0, Math.floor(Number(raw.qtyRequired) || 0));
    if (!code || qty <= 0) continue;
    const doc = await Component.findOne({ code }).sort({ qtyAvailable: -1 });
    if (doc) await Component.updateOne({ _id: doc._id }, { $inc: { qtyAvailable: qty } });
  }
}
