import { amount, cents } from './calculations';

const compare = (left,right) => left < right ? -1 : left > right ? 1 : 0;

export function debtAllocation(debts, value) {
  let remaining = cents(value);
  return debts.toSorted((a,b) => compare(a.date,b.date) || Date.parse(a.created_at)-Date.parse(b.created_at)
    || compare(a.kind,b.kind) || compare(a.id,b.id)).map((debt) => {
    const applied = Math.max(0,Math.min(cents(debt.balance),remaining));
    remaining -= applied;
    return {...debt, amount:amount(applied), left:amount(cents(debt.balance)-applied)};
  });
}

export function groupCollectionHistory(payments) {
  const grouped = new Map();
  for (const payment of payments) {
    if (!payment.customer_payment_id) {
      grouped.set(payment.id,payment);
      continue;
    }
    const key = payment.customer_payment_id + (payment.amount < 0 ? ':reversal' : ':payment');
    const existing = grouped.get(key);
    if (existing) {
      existing.amount = amount(cents(existing.amount)+cents(payment.amount));
      existing.allocations.push(payment);
    } else {
      grouped.set(key,{ ...payment,id:key,allocations:[payment] });
    }
  }
  return [...grouped.values()];
}
