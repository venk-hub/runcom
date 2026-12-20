// A tiny shopping cart: line items, a subtotal, and discount codes.
// Discount codes are percentages: WELCOME10 takes 10% off the subtotal.
const CODES = { WELCOME10: 10, VIP25: 25 };

function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

function total(items, code) {
  const sub = subtotal(items);
  const off = CODES[code] || 0;
  return Math.round((sub - off) * 100) / 100;
}

module.exports = { subtotal, total, CODES };
