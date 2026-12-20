const test = require('node:test');
const assert = require('node:assert');
const { subtotal, total } = require('../src/cart');

const items = [{ name: 'mug', price: 20, qty: 2 }, { name: 'tea', price: 10, qty: 1 }];

test('subtotal adds up price times quantity', () => {
  assert.strictEqual(subtotal(items), 50);
});

test('total without a code is the subtotal', () => {
  assert.strictEqual(total(items), 50);
});

test('WELCOME10 takes 10% off', () => {
  assert.strictEqual(total(items, 'WELCOME10'), 45);
});

test('VIP25 takes 25% off', () => {
  assert.strictEqual(total(items, 'VIP25'), 37.5);
});

test('an unknown code changes nothing', () => {
  assert.strictEqual(total(items, 'NOPE'), 50);
});
