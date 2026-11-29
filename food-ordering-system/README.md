# BiteHub — Food Ordering System

A responsive, full-stack food ordering application built with **HTML, CSS, JavaScript, Node.js, Express and MySQL**. It follows the technology recommendations and judging criteria in the supplied competition sheet.

## Features

### Customer side
- Responsive landing page and food menu
- Category filters and live search
- Add to cart, increase/decrease quantities and automatic subtotal
- Pickup or delivery checkout (₱30 sample delivery fee)
- Cash or GCash payment selection (records the selected method; no payment gateway is connected)
- Server-side price calculation and order validation
- Unique order code and order status tracking

### Admin side
- PIN-protected staff dashboard
- View recent orders and customer/order details
- Update order status: Pending, Confirmed, Preparing, Ready, Out for delivery, Completed, Cancelled
- Add menu items and toggle menu availability

## Requirements
- Node.js 18+
- MySQL 8+ (or compatible MySQL/MariaDB)
- A browser

## Setup (Windows)

1. Install Node.js and MySQL.
2. Open MySQL Workbench or phpMyAdmin and run `database.sql`.
3. Extract this project folder.
4. Open a terminal in the project folder and install packages:

   ```bash
   npm install
   ```

5. Copy `.env.example` and rename the copy to `.env`.
6. Edit `.env` with your MySQL username/password. Example:

   ```env
   PORT=3000
   DB_HOST=localhost
   DB_PORT=3306
   DB_USER=root
   DB_PASSWORD=your_mysql_password
   DB_NAME=bitehub
   ADMIN_PIN=2468
   ```

7. Start the server:

   ```bash
   npm start
   ```

8. Open **http://localhost:3000**.

## Admin dashboard
Click the small gear button at the bottom-right of the page. The default PIN from `.env.example` is `2468`. Change it before presenting or deploying.

## Suggested competition demo
1. Show the menu, category filters and search.
2. Add multiple dishes and adjust quantities in the cart.
3. Checkout once as Pickup and once as Delivery.
4. Show the generated order code and use Track order.
5. Open Admin (gear icon), sign in with the PIN, and change an order from Pending → Confirmed → Preparing → Ready.
6. Add a menu item or mark an item unavailable, then show that the customer menu updates.

## Important notes
- Prices are stored in MySQL and recalculated by the server during checkout; browser-submitted prices are never trusted.
- This is a local/demo-ready competition project. Before public deployment, add proper staff accounts/password hashing, rate limiting, CSRF protections, HTTPS, audit logs, and a real payment provider if online payment is required.
- GCash is currently a recorded payment choice only. The app does not collect GCash credentials or automatically verify payments.
- Menu photos are loaded from external image URLs, so an internet connection is needed for those photos. Replace URLs in `database.sql` with your own licensed images if desired.
