var test = require('node:test');
var assert = require('node:assert/strict');
var pricing = require('../lib/pricing');
var invoice = require('../lib/invoice');
var coupons = require('../lib/coupons');
var reports = require('../lib/reports');

// Synthetic route-shaped lines only; no store import or filesystem access.
function line(price, hsn, extra) {
  return Object.assign({ id: 1, sku: 'TEST', name: 'Test item', hsn: hsn, price: price, qty: 1 }, extra);
}

function order(items, coupon) {
  var totals = pricing.computeTotals(items, coupon);
  return { id: 1, date: '01/01/2022', status: 'completed', items: items,
    coupon: coupon || '', subtotal: totals.subtotal, discount: totals.discount,
    tax: totals.tax, total: totals.total };
}

function figures(value) {
  return [value.subtotal, value.discount, value.tax, value.cgst, value.sgst, value.total];
}

test('18% HSN without a coupon matches the billed totals', function () {
  var items = [line(100, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, '')), [100, 0, 18, 9, 9, 118]);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order(items))), [100, 0, 18, 9, 9, 118]);
});

test('invoice honors mixed HSN slabs', function () {
  var items = [line(100, '1006'), line(100, '0405'), line(100, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, '')), [300, 0, 35, 17.5, 17.5, 335]);
  var calculated = invoice.computeInvoiceFigures(order(items));
  assert.deepEqual(figures(calculated), [300, 0, 35, 17.5, 17.5, 335]);
  assert.deepEqual(calculated.rows.map(function (r) { return r.gstPercent; }), [5, 12, 18]);
});

test('percentage discount reduces invoice GST', function () {
  var items = [line(1000, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, 'SAVE10')), [1000, 100, 162, 81, 81, 1062]);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order(items, 'SAVE10'))), [1000, 100, 162, 81, 81, 1062]);
});

test('invoice honors percentage coupon cap', function () {
  var items = [line(2000, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, 'SAVE10')), [2000, 150, 333, 166.5, 166.5, 2183]);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order(items, 'SAVE10'))), [2000, 150, 333, 166.5, 166.5, 2183]);
});

test('flat coupon reduces invoice taxable value', function () {
  var items = [line(500, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, 'FLAT50')), [500, 50, 81, 40.5, 40.5, 531]);
  assert.deepEqual(figures(invoice.computeInvoiceFigures(order(items, 'FLAT50'))), [500, 50, 81, 40.5, 40.5, 531]);
});

test('invoice ignores inactive and below-minimum coupons', function () {
  // These are legacy/direct inputs; the creation route rejects them.
  assert.equal(coupons.validate('DIWALI20', 1000).valid, false);
  assert.equal(coupons.validate('FLAT50', 10).valid, false);
  assert.equal(invoice.computeInvoiceFigures(order([line(1000, '0902')], 'DIWALI20')).discount, 0);
  assert.equal(invoice.computeInvoiceFigures(order([line(10, '0902')], 'FLAT50')).total, 11.8);
});

test('invoice normalizes coupon codes', function () {
  var items = [line(1000, '0902')];
  assert.equal(pricing.computeTotals(items, ' save10 ').discount, 100);
  assert.equal(invoice.computeInvoiceFigures(order(items, ' save10 ')).discount, 100);
});

test('decimal and zero GST overrides match pricing', function () {
  var decimal = [line(100, '0902', { gstRate: 0.05 })];
  assert.equal(pricing.computeTotals(decimal, '').tax, 5);
  assert.equal(invoice.computeInvoiceFigures(order(decimal)).tax, 5);
  var zero = [line(100, '0902', { gstRate: 0 })];
  assert.equal(pricing.computeTotals(zero, '').tax, 0);
  assert.equal(invoice.computeInvoiceFigures(order(zero)).tax, 0);
  var percent = [line(100, '0902', { gstRate: 5 })];
  assert.equal(invoice.computeInvoiceFigures(order(percent)).tax, 5);
});

test('invoice rounds tax per line', function () {
  var items = [line(0.03, '0902'), line(0.03, '0902')];
  assert.deepEqual(figures(pricing.computeTotals(items, '')), [0.06, 0, 0.02, 0.01, 0.01, 0.08]);
  var result = invoice.computeInvoiceFigures(order(items));
  assert.deepEqual(figures(result), [0.06, 0, 0.02, 0.01, 0.01, 0.08]);
  assert.deepEqual(result.rows.map(function (r) { return r.lineTax; }), [0.01, 0.01]);
});

test('discounted GST reconciles and renders correctly', function () {
  var billed = order([line(1000, '0902')], 'SAVE10');
  var result = reports.getGstReconciliation({ orders: [billed] });
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].matched, true);
  assert.equal(result.rows[0].ledgerTax, 162);
  assert.equal(result.rows[0].invoiceTax, 162);
  var html = invoice.render(billed);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice:/);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹162\.00/);
});

test('rendered invoice matches billed total without mutation', function () {
  var billed = order([line(100, '1006')]);
  var before = JSON.stringify(billed);
  var html = invoice.render(billed);
  assert.match(html, /Invoice Total<\/td><td class="r">₹105\.00/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice:/);
  assert.equal(JSON.stringify(billed), before);
});

test('reconciliation excludes cancelled orders and accumulates absolute total differences', function () {
  var positive = order([line(100, '1006')]);
  var negative = order([line(2000, '0902')], 'SAVE10');
  // Deliberately inconsistent stored totals exercise reconciliation.
  positive.total -= 13;
  negative.total += 59;
  var cancelled = Object.assign({}, positive, { status: 'cancelled' });
  var result = reports.getGstReconciliation({ orders: [positive, negative, cancelled] });
  assert.equal(result.totalChecked, 2);
  assert.equal(result.mismatchCount, 2);
  assert.equal(result.totalDelta, 72);
  assert.deepEqual(result.rows.map(function (r) { return r.delta; }), [13, -59]);
});
