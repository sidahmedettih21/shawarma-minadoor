#!/usr/bin/env node
/* eslint-disable no-console */
const BASE = process.env.BASE_URL || 'http://localhost:3000';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function getJson(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, options);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`${path} failed: ${JSON.stringify(data)}`);
  }
  return data;
}

async function run() {
  const phone = `+2136${Math.floor(10000000 + Math.random() * 89999999)}`;
  const demoCall = await getJson('/demo/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone })
  });
  assert(demoCall.success === true, 'demo call should return success=true');

  let customers = await getJson('/api/customers');
  let customer = customers.find((c) => c.phone === phone);
  assert(customer, 'customer from demo call should exist');

  // Create order
  const orderRes = await getJson('/api/order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customer_id: customer.id,
      items: 'QA shawarma combo',
      total: '1230'
    })
  });
  assert(orderRes.success === true, 'order creation should return success=true');

  // Find the order ID from customer orders
  const orders = await getJson(`/api/customers/${customer.id}/orders`);
  const createdOrder = orders[0];
  assert(createdOrder, 'created order should appear in list');

  // Update order
  const updateRes = await getJson(`/api/order/${createdOrder.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: 'QA updated combo', total: '1450' })
  });
  assert(updateRes.success === true, 'order update should succeed');

  // Delete order
  const deleteRes = await getJson(`/api/order/${createdOrder.id}`, { method: 'DELETE' });
  assert(deleteRes.success === true, 'order delete should succeed');

  // Backend search
  const searchRes = await getJson('/api/customers/search?q=shawarma');
  assert(Array.isArray(searchRes), 'search should return an array');

  // Today summary
  const todaySummary = await getJson('/api/today-summary');
  assert(todaySummary && typeof todaySummary === 'object', 'today summary should be an object');
  assert(Array.isArray(todaySummary.orders_list), 'orders_list should be an array');
  assert(typeof todaySummary.cash_today === 'number', 'cash_today should be numeric');

  console.log('QA OK:', {
    date: todaySummary.date,
    total_calls: todaySummary.total_calls,
    total_orders: todaySummary.total_orders,
    cash_today: todaySummary.cash_today
  });
}

run().catch((err) => {
  console.error('QA FAILED:', err.message);
  process.exitCode = 1;
});