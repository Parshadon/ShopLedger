var test = require('node:test');
var assert = require('node:assert/strict');
var invoice = require('../lib/invoice');

test('invoice preserves the 5% GST and total billed for a rice sale', function () {
  var order = { id: 1, items: [{ id: 1, name: 'Rice', hsn: '1006', price: 640, qty: 1 }],
    coupon: '', subtotal: 640, discount: 0, tax: 32, total: 672 };
  var result = invoice.computeInvoiceFigures(order);
  assert.equal(result.total, 672);
  assert.equal(result.tax, 32);
  assert.equal(result.cgst, 16);
  assert.equal(result.sgst, 16);
  assert.equal(result.rows[0].gstPercent, 5);
  assert.equal(result.rows[0].lineTax, 32);
});
