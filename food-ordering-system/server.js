require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'bitehub',
  waitForConnections: true,
  connectionLimit: 10,
  decimalNumbers: true
});

const money = n => Math.round(Number(n) * 100) / 100;
const adminOnly = (req, res, next) => {
  const pin = req.headers['x-admin-pin'];
  if (!process.env.ADMIN_PIN || pin !== process.env.ADMIN_PIN) {
    return res.status(401).json({ error: 'Admin access denied. Check your PIN.' });
  }
  next();
};

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, database: 'connected' }); }
  catch (e) { res.status(503).json({ ok: false, error: 'Database connection failed' }); }
});

app.get('/api/menu', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, name, description, category, price, image_url AS imageUrl, available
       FROM menu_items WHERE available = 1 ORDER BY category, name`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: 'Could not load menu.' }); }
});

app.post('/api/orders', async (req, res) => {
  const { customerName, phone, orderType, address, notes, paymentMethod, items } = req.body || {};
  if (!customerName?.trim() || !phone?.trim()) return res.status(400).json({ error: 'Name and phone number are required.' });
  if (!['Pickup', 'Delivery'].includes(orderType)) return res.status(400).json({ error: 'Choose pickup or delivery.' });
  if (orderType === 'Delivery' && !address?.trim()) return res.status(400).json({ error: 'Delivery address is required.' });
  if (!['Cash', 'GCash'].includes(paymentMethod)) return res.status(400).json({ error: 'Choose a payment method.' });
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Your cart is empty.' });

  const quantities = new Map();
  for (const item of items) {
    const id = Number(item.id), qty = Number(item.quantity);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(qty) || qty < 1 || qty > 30)
      return res.status(400).json({ error: 'One or more cart items are invalid.' });
    quantities.set(id, (quantities.get(id) || 0) + qty);
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const ids = [...quantities.keys()];
    const [menu] = await conn.query(
      `SELECT id, name, price FROM menu_items WHERE available = 1 AND id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids
    );
    if (menu.length !== ids.length) throw new Error('A menu item is no longer available. Please refresh your cart.');
    const menuMap = new Map(menu.map(m => [m.id, m]));
    const lines = ids.map(id => {
      const m = menuMap.get(id), quantity = quantities.get(id);
      return { id, name: m.name, price: money(m.price), quantity, total: money(m.price * quantity) };
    });
    const subtotal = money(lines.reduce((s, x) => s + x.total, 0));
    const deliveryFee = orderType === 'Delivery' ? 30 : 0;
    const total = money(subtotal + deliveryFee);
    const orderCode = 'BH' + Date.now().toString().slice(-8) + crypto.randomBytes(2).toString('hex').toUpperCase();
    const [result] = await conn.query(
      `INSERT INTO orders (order_code, customer_name, phone, order_type, address, notes, subtotal, delivery_fee, total, payment_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderCode, customerName.trim(), phone.trim(), orderType, orderType === 'Delivery' ? address.trim() : null,
       (notes || '').trim(), subtotal, deliveryFee, total, paymentMethod]
    );
    for (const line of lines) {
      await conn.query(
        `INSERT INTO order_items (order_id, menu_item_id, item_name, unit_price, quantity, line_total)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [result.insertId, line.id, line.name, line.price, line.quantity, line.total]
      );
    }
    await conn.commit();
    res.status(201).json({ orderCode, total, status: 'Pending' });
  } catch (e) {
    await conn.rollback();
    res.status(400).json({ error: e.message || 'Could not place order.' });
  } finally { conn.release(); }
});

app.get('/api/orders/:code', async (req, res) => {
  try {
    const [orders] = await pool.query(
      `SELECT order_code AS orderCode, customer_name AS customerName, order_type AS orderType,
       subtotal, delivery_fee AS deliveryFee, total, payment_method AS paymentMethod, status, created_at AS createdAt
       FROM orders WHERE order_code = ?`, [req.params.code]
    );
    if (!orders.length) return res.status(404).json({ error: 'Order not found.' });
    const [items] = await pool.query(
      `SELECT item_name AS name, unit_price AS price, quantity, line_total AS lineTotal
       FROM order_items WHERE order_id = (SELECT id FROM orders WHERE order_code = ?)`, [req.params.code]
    );
    res.json({ ...orders[0], items });
  } catch (e) { res.status(500).json({ error: 'Could not retrieve order.' }); }
});

app.get('/api/admin/orders', adminOnly, async (_req, res) => {
  try {
    const [orders] = await pool.query(
      `SELECT id, order_code AS orderCode, customer_name AS customerName, phone, order_type AS orderType,
       address, subtotal, delivery_fee AS deliveryFee, total, payment_method AS paymentMethod,
       status, created_at AS createdAt FROM orders ORDER BY created_at DESC LIMIT 100`
    );
    for (const o of orders) {
      const [items] = await pool.query(
        'SELECT item_name AS name, quantity FROM order_items WHERE order_id = ?', [o.id]
      );
      o.items = items;
    }
    res.json(orders);
  } catch (e) { res.status(500).json({ error: 'Could not load orders.' }); }
});

app.patch('/api/admin/orders/:id/status', adminOnly, async (req, res) => {
  const allowed = ['Pending','Confirmed','Preparing','Ready','Out for delivery','Completed','Cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: 'Invalid order status.' });
  try {
    const [result] = await pool.query('UPDATE orders SET status = ? WHERE id = ?', [req.body.status, req.params.id]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Order not found.' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Could not update order.' }); }
});

app.get('/api/admin/menu', adminOnly, async (_req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM menu_items ORDER BY id DESC');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: 'Could not load menu items.' }); }
});

app.post('/api/admin/menu', adminOnly, async (req, res) => {
  const { name, description, category, price, imageUrl } = req.body || {};
  if (!name?.trim() || !category?.trim() || !Number.isFinite(Number(price)) || Number(price) <= 0 || !imageUrl?.trim())
    return res.status(400).json({ error: 'Name, category, valid price and image URL are required.' });
  try {
    const [r] = await pool.query(
      'INSERT INTO menu_items (name, description, category, price, image_url) VALUES (?, ?, ?, ?, ?)',
      [name.trim(), (description || '').trim(), category.trim(), money(price), imageUrl.trim()]
    );
    res.status(201).json({ id: r.insertId });
  } catch (e) { res.status(500).json({ error: 'Could not add menu item.' }); }
});

app.patch('/api/admin/menu/:id/availability', adminOnly, async (req, res) => {
  try {
    const [r] = await pool.query('UPDATE menu_items SET available = ? WHERE id = ?', [req.body.available ? 1 : 0, req.params.id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Menu item not found.' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Could not update item.' }); }
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`BiteHub running at http://localhost:${port}`));
