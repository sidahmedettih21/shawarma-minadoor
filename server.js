require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { db, queries, upsertCustomer } = require('./db');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/logo.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'logo.png'), (err) => {
    if (err) res.status(404).end();
  });
});

// ─── Structured logging ───
function log(level, message, data = null) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(data && { data })
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else console.log(line);
}

// ─── Helpers ───
function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}

function sendError(res, status, code, message, details = null) {
  res.status(status).json({ error: { code, message, details } });
}

function parseCashAmount(raw) {
  if (raw === null || raw === undefined) return 0;
  const sanitized = String(raw).replace(/\s/g, '').replace(',', '.');
  const numeric = sanitized.match(/-?\d+(\.\d+)?/);
  const parsed = numeric ? parseFloat(numeric[0]) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function getStatsPayload() {
  const stats = queries.getStats.get();
  stats.cash_today = queries.getCashToday.get()?.total || 0;
  return stats;
}

// ─── WebSocket ───
wss.on('connection', (ws) => {
  log('info', 'ws_connected');
  try { ws.send(JSON.stringify({ type: 'stats', data: getStatsPayload() })); } catch(e) {}
});

// ─── Rate limiter for demo calls ───
const demoCallIPs = new Map();

// ─── Twilio webhook ───
app.post('/webhook/call', (req, res) => {
  const token = req.query.token || req.body.token || '';
  if (process.env.WEBHOOK_TOKEN && token !== process.env.WEBHOOK_TOKEN) {
    return sendError(res, 403, 'FORBIDDEN', 'Invalid webhook token');
  }

  const phone = req.body.From || req.body.Caller || 'unknown';
  try {
    const customer = upsertCustomer(phone);
    queries.logCall.run(customer.id);
    const orders = queries.getCustomerOrders.all(customer.id);
    const calls = queries.getCustomerCalls.all(customer.id);
    const lastOrderSuggestion = queries.getCustomerLastOrder.get(customer.id)?.items || '';

    broadcast({
      type: 'incoming_call',
      data: { ...customer, orders, call_count: calls.length, last_order_suggestion: lastOrderSuggestion }
    });
    broadcast({ type: 'stats', data: getStatsPayload() });

    log('info', 'twilio_call', { phone });
  } catch (err) {
    log('error', 'twilio_call_error', { phone, message: err.message });
  }

  res.set('Content-Type', 'text/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say language="ar-SA">أهلاً بك في شاورما مينادور. سيتم التواصل معك قريباً.</Say><Pause length="10"/></Response>`);
});

// ─── Demo call (with rate limiting) ───
app.post('/demo/call', (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  const windowMs = 5000;
  const maxCalls = 3;

  if (!demoCallIPs.has(ip)) demoCallIPs.set(ip, []);
  const timestamps = demoCallIPs.get(ip).filter(t => now - t < windowMs);
  if (timestamps.length >= maxCalls) {
    return sendError(res, 429, 'RATE_LIMITED', 'Too many demo calls, wait a moment');
  }
  timestamps.push(now);
  demoCallIPs.set(ip, timestamps);

  const phone = req.body.phone || `+2136${Math.floor(10000000 + Math.random() * 89999999)}`;
  try {
    const customer = upsertCustomer(phone);
    queries.logCall.run(customer.id);
    const orders = queries.getCustomerOrders.all(customer.id);
    const calls = queries.getCustomerCalls.all(customer.id);
    const lastOrderSuggestion = queries.getCustomerLastOrder.get(customer.id)?.items || '';

    broadcast({
      type: 'incoming_call',
      data: { ...customer, orders, call_count: calls.length, last_order_suggestion: lastOrderSuggestion }
    });
    broadcast({ type: 'stats', data: getStatsPayload() });

    log('info', 'demo_call', { phone });
    res.json({ success: true, customer });
  } catch (err) {
    sendError(res, 500, 'DEMO_CALL_FAILED', 'Failed to simulate call', err.message);
  }
});

// ─── Update customer ───
app.put('/api/customers/:id', (req, res) => {
  const { name, notes } = req.body;
  const customerId = parseInt(req.params.id, 10);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return sendError(res, 400, 'INVALID_CUSTOMER_ID', 'Customer id must be a positive integer');
  }
  const customer = queries.getCustomerById.get(customerId);
  if (!customer) {
    return sendError(res, 404, 'CUSTOMER_NOT_FOUND', 'Customer does not exist');
  }
  queries.updateCustomer.run(name || '', notes || '', customerId);
  broadcast({ type: 'stats', data: getStatsPayload() });
  log('info', 'customer_updated', { id: customerId });
  res.json({ success: true });
});

// ─── Delete customer ───
app.delete('/api/customers/:id', (req, res) => {
  const customerId = parseInt(req.params.id, 10);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return sendError(res, 400, 'INVALID_CUSTOMER_ID', 'Customer id must be a positive integer');
  }
  const customer = queries.getCustomerById.get(customerId);
  if (!customer) {
    return sendError(res, 404, 'CUSTOMER_NOT_FOUND', 'Customer does not exist');
  }
  try {
    queries.deleteCustomerCalls.run(customerId);
    queries.deleteCustomerOrders.run(customerId);
    queries.deleteCustomer.run(customerId);
    broadcast({ type: 'refresh_orders' });
    broadcast({ type: 'stats', data: getStatsPayload() });
    log('info', 'customer_deleted', { id: customerId });
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, 'CUSTOMER_DELETE_FAILED', 'Failed to delete customer', err.message);
  }
});

// ─── Add order (transactional cash update) ───
app.post('/api/order', (req, res) => {
  const { customer_id, items, total } = req.body;
  if (!customer_id || !items) {
    return sendError(res, 400, 'MISSING_FIELDS', 'customer_id and items are required');
  }
  const customerId = parseInt(customer_id, 10);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return sendError(res, 400, 'INVALID_CUSTOMER_ID', 'customer_id must be a positive integer');
  }
  const customer = queries.getCustomerById.get(customerId);
  if (!customer) {
    return sendError(res, 404, 'CUSTOMER_NOT_FOUND', 'Customer does not exist');
  }

  try {
    db.exec('BEGIN');
    queries.addOrder.run(customerId, items, total || '', 'pending');
    const totalAmount = parseCashAmount(total);
    if (totalAmount > 0) {
      queries.addCash.run(totalAmount);
    }
    db.exec('COMMIT');

    const allOrders = queries.getCustomerOrders.all(customerId);
    broadcast({ type: 'new_order', data: { customer_id: customerId, all_orders: allOrders } });
    broadcast({ type: 'stats', data: getStatsPayload() });
    broadcast({ type: 'refresh_orders' });

    log('info', 'order_created', { customer_id: customerId, items, total });
    res.json({ success: true });
  } catch (err) {
    db.exec('ROLLBACK');
    log('error', 'order_create_error', { customer_id: customerId, message: err.message });
    sendError(res, 500, 'ORDER_CREATE_FAILED', 'Failed to create order', err.message);
  }
});

// ─── Update order (items/total) ───
app.put('/api/order/:id', (req, res) => {
  const orderId = parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return sendError(res, 400, 'INVALID_ORDER_ID', 'Order id must be a positive integer');
  }
  const { items, total } = req.body;
  if (!items && total === undefined) {
    return sendError(res, 400, 'MISSING_FIELDS', 'items or total must be provided');
  }
  const order = queries.getOrderById.get(orderId);
  if (!order) {
    return sendError(res, 404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }
  try {
    queries.updateOrder.run(items || order.items, total !== undefined ? String(total) : order.total, orderId);
    broadcast({ type: 'refresh_orders' });
    broadcast({ type: 'stats', data: getStatsPayload() });
    log('info', 'order_updated', { id: orderId });
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, 'ORDER_UPDATE_FAILED', 'Failed to update order', err.message);
  }
});

// ─── Update order status ───
app.patch('/api/order/:id/status', (req, res) => {
  const { status } = req.body;
  const orderId = parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return sendError(res, 400, 'INVALID_ORDER_ID', 'Order id must be a positive integer');
  }
  if (!['pending','preparing','ready','done'].includes(status)) {
    return sendError(res, 400, 'INVALID_STATUS', 'Status must be one of: pending, preparing, ready, done');
  }
  queries.updateOrderStatus.run(status, orderId);
  broadcast({ type: 'refresh_orders' });
  broadcast({ type: 'stats', data: getStatsPayload() });
  log('info', 'order_status_changed', { id: orderId, status });
  res.json({ success: true });
});

// ─── Delete order ───
app.delete('/api/order/:id', (req, res) => {
  const orderId = parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return sendError(res, 400, 'INVALID_ORDER_ID', 'Order id must be a positive integer');
  }
  const order = queries.getOrderById.get(orderId);
  if (!order) {
    return sendError(res, 404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }
  try {
    queries.deleteOrder.run(orderId);
    broadcast({ type: 'refresh_orders' });
    broadcast({ type: 'stats', data: getStatsPayload() });
    log('info', 'order_deleted', { id: orderId });
    res.json({ success: true });
  } catch (err) {
    sendError(res, 500, 'ORDER_DELETE_FAILED', 'Failed to delete order', err.message);
  }
});

// ─── Get customers ───
app.get('/api/customers', (req, res) => res.json(queries.getAllCustomers.all()));

// ─── Customer search (backend) ───
app.get('/api/customers/search', (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json(queries.getAllCustomers.all());
  const pattern = `%${q}%`;
  const results = queries.searchCustomers.all(pattern);
  res.json(results);
});

// ─── Get orders ───
app.get('/api/orders', (req, res) => res.json(queries.getRecentOrders.all()));

// ─── Get customer orders ───
app.get('/api/customers/:id/orders', (req, res) => {
  const customerId = parseInt(req.params.id, 10);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    return sendError(res, 400, 'INVALID_CUSTOMER_ID', 'Customer id must be a positive integer');
  }
  return res.json(queries.getCustomerOrders.all(customerId));
});

// ─── Today summary ───
app.get('/api/today-summary', (req, res) => {
  try {
    const summary = queries.getTodaySummary.get();
    const ordersList = queries.getTodayOrdersList.all();
    res.json({
      date: summary.date,
      total_calls: summary.total_calls,
      total_orders: summary.total_orders,
      cash_today: queries.getCashToday.get()?.total || 0,
      new_customers_today: summary.new_customers_today,
      orders_list: ordersList
    });
    log('info', 'today_summary_requested');
  } catch (err) {
    sendError(res, 500, 'SUMMARY_FETCH_FAILED', 'Failed to fetch today summary', err.message);
  }
});

// ─── Start server ───
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  log('info', 'server_started', { port: PORT });
  console.log(`\n🔥 Shawarma Minadoor CRM → http://localhost:${PORT}`);
  console.log(`📞 Twilio webhook → POST /webhook/call`);
  console.log(`🎭 Demo mode     → POST /demo/call\n`);
});