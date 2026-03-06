import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database("orders.db");

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS manufacturers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    method TEXT NOT NULL, -- 'API', 'Email', 'Manual'
    contact_info TEXT
  );

  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, -- Payhip Product ID
    name TEXT NOT NULL,
    manufacturer_id INTEGER,
    sku TEXT,
    FOREIGN KEY (manufacturer_id) REFERENCES manufacturers(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, -- Payhip Order ID
    customer_name TEXT,
    customer_email TEXT,
    address TEXT,
    status TEXT DEFAULT 'Pendiente',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    message TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    product_id TEXT,
    quantity INTEGER,
    FOREIGN KEY (order_id) REFERENCES orders(id),
    FOREIGN KEY (product_id) REFERENCES products(id)
  );
`);

// Seed initial data if empty
const manufacturersCount = db.prepare("SELECT count(*) as count FROM manufacturers").get() as { count: number };
if (manufacturersCount.count === 0) {
  const insertManufacturer = db.prepare("INSERT INTO manufacturers (name, method, contact_info) VALUES (?, ?, ?)");
  insertManufacturer.run("Printify", "API", "api-key-here");
  insertManufacturer.run("Gelato", "API", "api-key-here");
  insertManufacturer.run("Empresa Local", "Email", "pedidos@local.com");

  const insertProduct = db.prepare("INSERT INTO products (id, name, manufacturer_id, sku) VALUES (?, ?, ?, ?)");
  insertProduct.run("p1", "Camiseta A", 1, "TS-232");
  insertProduct.run("p2", "Sudadera B", 2, "HD-992");
  insertProduct.run("p3", "Gorra C", 1, "CP-101");

  const insertOrder = db.prepare("INSERT INTO orders (id, customer_name, customer_email, address, status) VALUES (?, ?, ?, ?, ?)");
  insertOrder.run("1001", "Juan", "juan@example.com", "Calle Falsa 123", "Pendiente");
  insertOrder.run("1002", "Marta", "marta@example.com", "Avenida Siempre Viva 742", "Enviado");

  const insertOrderItem = db.prepare("INSERT INTO order_items (order_id, product_id, quantity) VALUES (?, ?, ?)");
  insertOrderItem.run("1001", "p1", 1);
  insertOrderItem.run("1001", "p2", 1);
  insertOrderItem.run("1002", "p3", 2);
}

async function startServer() {
  const app = express();
  app.use(express.json());

  const PORT = 3000;

  // API Routes
  app.get("/api/manufacturers", (req, res) => {
    const rows = db.prepare("SELECT * FROM manufacturers").all();
    res.json(rows);
  });

  app.post("/api/manufacturers", (req, res) => {
    const { name, method, contact_info } = req.body;
    const info = db.prepare("INSERT INTO manufacturers (name, method, contact_info) VALUES (?, ?, ?)").run(name, method, contact_info);
    res.json({ id: info.lastInsertRowid });
  });

  app.put("/api/manufacturers/:id", (req, res) => {
    const { name, method, contact_info } = req.body;
    db.prepare("UPDATE manufacturers SET name = ?, method = ?, contact_info = ? WHERE id = ?").run(name, method, contact_info, req.params.id);
    res.json({ success: true });
  });

  app.get("/api/products", (req, res) => {
    const rows = db.prepare(`
      SELECT p.*, m.name as manufacturer_name 
      FROM products p 
      LEFT JOIN manufacturers m ON p.manufacturer_id = m.id
    `).all();
    res.json(rows);
  });

  app.post("/api/products", (req, res) => {
    const { id, name, manufacturer_id, sku } = req.body;
    db.prepare("INSERT OR REPLACE INTO products (id, name, manufacturer_id, sku) VALUES (?, ?, ?, ?)").run(id, name, manufacturer_id, sku);
    res.json({ success: true });
  });

  app.get("/api/stats", (req, res) => {
    const ordersCount = db.prepare("SELECT count(*) as count FROM orders").get() as { count: number };
    const productsCount = db.prepare("SELECT count(*) as count FROM products").get() as { count: number };
    const manufacturersCount = db.prepare("SELECT count(*) as count FROM manufacturers").get() as { count: number };
    
    res.json({
      orders: ordersCount.count,
      products: productsCount.count,
      manufacturers: manufacturersCount.count
    });
  });

  app.put("/api/orders/:id/status", (req, res) => {
    const { status } = req.body;
    db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, req.params.id);
    res.json({ success: true });
  });

  app.get("/api/orders", (req, res) => {
    const rows = db.prepare("SELECT * FROM orders ORDER BY created_at DESC").all();
    res.json(rows);
  });

  app.get("/api/orders/:id", (req, res) => {
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });

    const items = db.prepare(`
      SELECT oi.*, p.name, p.sku, m.name as manufacturer_name, m.method as manufacturer_method
      FROM order_items oi
      JOIN products p ON oi.product_id = p.id
      JOIN manufacturers m ON p.manufacturer_id = m.id
      WHERE oi.order_id = ?
    `).all(req.params.id);

    const logs = db.prepare("SELECT * FROM order_logs WHERE order_id = ? ORDER BY created_at DESC").all(req.params.id);

    res.json({ ...order, items, logs });
  });

  // Webhook Payhip
  app.post("/api/webhook/payhip", (req, res) => {
    const payload = req.body;
    const { order_id, customer_name, customer_email, shipping_address, items } = payload;

    try {
      // Phase 1: Received
      db.prepare("INSERT INTO orders (id, customer_name, customer_email, address, status) VALUES (?, ?, ?, ?, ?)").run(
        order_id, customer_name, customer_email, shipping_address, "Pendiente"
      );
      db.prepare("INSERT INTO order_logs (order_id, message) VALUES (?, ?)").run(order_id, "Pedido recibido desde Payhip");

      const insertItem = db.prepare("INSERT INTO order_items (order_id, product_id, quantity) VALUES (?, ?, ?)");
      for (const item of items) {
        insertItem.run(order_id, item.product_id, item.quantity || 1);
      }

      // Autonomous Processing Simulation
      setTimeout(() => {
        // Phase 2: Processing (Splitting by manufacturer)
        db.prepare("UPDATE orders SET status = 'Procesado' WHERE id = ?").run(order_id);
        db.prepare("INSERT INTO order_logs (order_id, message) VALUES (?, ?)").run(order_id, "Productos separados por fabricante y preparados");
        
        setTimeout(() => {
          // Phase 3: Sending to manufacturers
          db.prepare("UPDATE orders SET status = 'Enviado' WHERE id = ?").run(order_id);
          db.prepare("INSERT INTO order_logs (order_id, message) VALUES (?, ?)").run(order_id, "Orden enviada automáticamente a los fabricantes correspondientes");
          
          setTimeout(() => {
            // Phase 4: Completed (Optional simulation)
            db.prepare("UPDATE orders SET status = 'Completado' WHERE id = ?").run(order_id);
            db.prepare("INSERT INTO order_logs (order_id, message) VALUES (?, ?)").run(order_id, "Fabricante confirma recepción y procesamiento final");
          }, 10000);
        }, 5000);
      }, 3000);

      res.json({ success: true });
    } catch (error) {
      console.error("Webhook error:", error);
      res.status(500).json({ error: "Failed to process webhook" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
