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

  const customers = await getJson('/api/customers');
  const customer = customers.find((c) => c.phone === phone);
  assert(customer, 'customer from demo call should exist');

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
