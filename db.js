// Node.js 22+ built-in SQLite — no native build required
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('./database.db');

// Enable foreign keys and WAL mode for concurrency
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
`);

// Create tables (IF NOT EXISTS safe)
db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT UNIQUE NOT NULL,
    name TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    called_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    items TEXT NOT NULL,
    total TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS daily_cash (
    date TEXT PRIMARY KEY,
    total REAL DEFAULT 0
  );
`);

// Performance indexes
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
  CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
  CREATE INDEX IF NOT EXISTS idx_calls_customer_id ON calls(customer_id);
  CREATE INDEX IF NOT EXISTS idx_calls_date ON calls(date(called_at));
`);

// Prepared statements
const queries = {
  // Customers
  insertCustomer: db.prepare('INSERT OR IGNORE INTO customers (phone) VALUES (?)'),
  getCustomerById: db.prepare('SELECT * FROM customers WHERE id = ?'),
  getCustomerByPhone: db.prepare('SELECT * FROM customers WHERE phone = ?'),
  updateCustomer: db.prepare('UPDATE customers SET name = ?, notes = ? WHERE id = ?'),
  deleteCustomer: db.prepare('DELETE FROM customers WHERE id = ?'),
  deleteCustomerCalls: db.prepare('DELETE FROM calls WHERE customer_id = ?'),
  deleteCustomerOrders: db.prepare('DELETE FROM orders WHERE customer_id = ?'),

  // Calls
  logCall: db.prepare('INSERT INTO calls (customer_id) VALUES (?)'),

  // Orders
  addOrder: db.prepare('INSERT INTO orders (customer_id, items, total, status) VALUES (?, ?, ?, ?)'),
  updateOrder: db.prepare('UPDATE orders SET items = ?, total = ? WHERE id = ?'),
  updateOrderStatus: db.prepare('UPDATE orders SET status = ? WHERE id = ?'),
  deleteOrder: db.prepare('DELETE FROM orders WHERE id = ?'),
  getOrderById: db.prepare('SELECT * FROM orders WHERE id = ?'),

  // Cash
  addCash: db.prepare(`
    INSERT INTO daily_cash (date, total) VALUES (date('now'), ?)
    ON CONFLICT(date) DO UPDATE SET total = total + excluded.total
  `),
  getCashToday: db.prepare(`SELECT COALESCE(total, 0) as total FROM daily_cash WHERE date = date('now')`),

  // Customer aggregates
  getCustomerOrders: db.prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC'),
  getCustomerLastOrder: db.prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1'),
  getCustomerCalls: db.prepare('SELECT * FROM calls WHERE customer_id = ? ORDER BY called_at DESC LIMIT 10'),

  // Lists
  getAllCustomers: db.prepare(`
    SELECT c.*,
      COUNT(DISTINCT o.id) as order_count,
      COUNT(DISTINCT cl.id) as call_count,
      MAX(cl.called_at) as last_call
    FROM customers c
    LEFT JOIN orders o ON o.customer_id = c.id
    LEFT JOIN calls cl ON cl.customer_id = c.id
    GROUP BY c.id
    ORDER BY last_call DESC
  `),

  getRecentOrders: db.prepare(`
    SELECT o.*, c.name, c.phone FROM orders o
    JOIN customers c ON c.id = o.customer_id
    ORDER BY o.created_at DESC LIMIT 30
  `),

  // Search (backend)
  searchCustomers: db.prepare(`
    SELECT c.*,
      COUNT(DISTINCT o.id) as order_count,
      COUNT(DISTINCT cl.id) as call_count,
      MAX(cl.called_at) as last_call
    FROM customers c
    LEFT JOIN orders o ON o.customer_id = c.id
    LEFT JOIN calls cl ON cl.customer_id = c.id
    WHERE c.name LIKE ? OR c.phone LIKE ?
    GROUP BY c.id
    ORDER BY last_call DESC
    LIMIT 50
  `),

  // Stats
  getStats: db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM customers) as total_customers,
      (SELECT COUNT(*) FROM orders) as total_orders,
      (SELECT COUNT(*) FROM orders WHERE status = 'pending') as pending_orders,
      (SELECT COUNT(*) FROM calls WHERE date(called_at) = date('now')) as calls_today
  `),

  // Today summary
  getTodaySummary: db.prepare(`
    SELECT
      date('now') as date,
      (SELECT COUNT(*) FROM calls WHERE date(called_at) = date('now')) as total_calls,
      (SELECT COUNT(*) FROM orders WHERE date(created_at) = date('now')) as total_orders,
      (SELECT COUNT(*) FROM customers WHERE date(created_at) = date('now')) as new_customers_today
  `),

  getTodayOrdersList: db.prepare(`
    SELECT o.id, o.customer_id, o.items, o.total, o.status, o.created_at, c.name, c.phone
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    WHERE date(o.created_at) = date('now')
    ORDER BY o.created_at DESC
    LIMIT 10
  `)
};

// Phone normalization
function normalizePhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '+213000000000';

  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) return `+213${digits.slice(1)}`;
  if (digits.startsWith('213')) return `+${digits}`;
  if (raw.startsWith('+') && digits) return `+${digits}`;
  return `+213${digits}`;
}

function upsertCustomer(phone) {
  const clean = normalizePhone(phone);
  queries.insertCustomer.run(clean);
  return queries.getCustomerByPhone.get(clean);
}

module.exports = { db, queries, upsertCustomer, normalizePhone };