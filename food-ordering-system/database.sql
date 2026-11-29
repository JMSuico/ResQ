CREATE DATABASE IF NOT EXISTS bitehub CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE bitehub;

CREATE TABLE IF NOT EXISTS menu_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(255) NOT NULL DEFAULT '',
  category VARCHAR(60) NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  image_url VARCHAR(500) NOT NULL,
  available TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_code VARCHAR(24) NOT NULL UNIQUE,
  customer_name VARCHAR(120) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  order_type ENUM('Pickup','Delivery') NOT NULL,
  address VARCHAR(255) DEFAULT NULL,
  notes VARCHAR(500) DEFAULT NULL,
  subtotal DECIMAL(10,2) NOT NULL,
  delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  total DECIMAL(10,2) NOT NULL,
  payment_method ENUM('Cash','GCash') NOT NULL DEFAULT 'Cash',
  status ENUM('Pending','Confirmed','Preparing','Ready','Out for delivery','Completed','Cancelled') NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  menu_item_id INT NULL,
  item_name VARCHAR(120) NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  quantity INT NOT NULL,
  line_total DECIMAL(10,2) NOT NULL,
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_menu FOREIGN KEY (menu_item_id) REFERENCES menu_items(id) ON DELETE SET NULL
);

INSERT INTO menu_items (name, description, category, price, image_url) VALUES
('Classic Cheeseburger','Juicy beef patty, cheddar, lettuce and house sauce.','Burgers',149,'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800'),
('Crispy Chicken Burger','Golden crispy chicken with creamy mayo.','Burgers',139,'https://images.unsplash.com/photo-1606755962773-d324e0a13086?w=800'),
('Pepperoni Pizza','Mozzarella, pepperoni and rich tomato sauce.','Pizza',299,'https://images.unsplash.com/photo-1628840042765-356cda07504e?w=800'),
('Hawaiian Pizza','Ham, pineapple and melted mozzarella.','Pizza',279,'https://images.unsplash.com/photo-1579751626657-72bc17010498?w=800'),
('Chicken Alfredo','Creamy parmesan sauce served with pasta.','Pasta',189,'https://images.unsplash.com/photo-1645112411341-6c4fd023714a?w=800'),
('Garlic Shrimp Pasta','Garlic butter pasta with savory shrimp.','Pasta',219,'https://images.unsplash.com/photo-1563379091339-03246963d96c?w=800'),
('Loaded Fries','Crispy fries topped with cheese and bacon bits.','Sides',99,'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=800'),
('Iced Milk Tea','Chilled milk tea with chewy pearls.','Drinks',79,'https://images.unsplash.com/photo-1558857563-b371033873b8?w=800'),
('Fresh Lemonade','Freshly mixed citrus drink served cold.','Drinks',59,'https://images.unsplash.com/photo-1513558161293-cdaf9f8d9e2b?w=800');
