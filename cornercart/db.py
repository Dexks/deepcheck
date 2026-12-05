"""SQLite schema and deterministic fictional seed data for CornerCart."""

from __future__ import annotations

import hashlib
import sqlite3
from pathlib import Path


PRODUCTS = [
    ("Aster 14 Laptop", "Computers", "14-inch everyday laptop with 16 GB memory and a 512 GB SSD.", 899.00),
    ("Aster 16 Laptop", "Computers", "Large-screen laptop for work, study, and entertainment.", 1199.00),
    ("PixelPeak 27 Monitor", "Displays", "27-inch QHD IPS monitor with an adjustable stand.", 329.00),
    ("PixelPeak 32 Monitor", "Displays", "32-inch 4K display with built-in speakers.", 529.00),
    ("KeyNest Mechanical Keyboard", "Accessories", "Compact mechanical keyboard with quiet tactile switches.", 89.00),
    ("KeyNest Wireless Keyboard", "Accessories", "Slim wireless keyboard with a rechargeable battery.", 59.00),
    ("Glide Wireless Mouse", "Accessories", "Ergonomic wireless mouse with adjustable tracking.", 39.00),
    ("Glide Pro Mouse", "Accessories", "Precision mouse with programmable buttons.", 69.00),
    ("SoundArc Headphones", "Audio", "Over-ear wireless headphones with noise reduction.", 149.00),
    ("SoundArc Buds", "Audio", "Compact wireless earbuds with a pocket charging case.", 79.00),
    ("WaveDesk Speakers", "Audio", "Stereo desktop speakers with a dedicated volume dial.", 99.00),
    ("Luma 4K Webcam", "Accessories", "USB webcam with a privacy shutter and dual microphones.", 109.00),
    ("Luma Ring Light", "Accessories", "Adjustable desk light for video calls and streaming.", 45.00),
    ("Harbor USB-C Hub", "Accessories", "Seven-port hub with HDMI, USB, and card readers.", 64.00),
    ("Harbor Dock Pro", "Accessories", "Desktop USB-C dock with dual display outputs.", 189.00),
    ("Volt 65W Charger", "Power", "Compact USB-C charger with a 1.8 m cable.", 42.00),
    ("Volt 100W Charger", "Power", "Four-port desktop charger for laptops and mobile devices.", 79.00),
    ("Trail 20K Power Bank", "Power", "20,000 mAh portable battery with USB-C fast charging.", 55.00),
    ("Slate 10 Tablet", "Tablets", "10-inch tablet with 128 GB storage and a bright display.", 349.00),
    ("Slate Keyboard Case", "Tablets", "Protective tablet case with a detachable keyboard.", 99.00),
    ("North 1TB SSD", "Storage", "Portable 1 TB solid-state drive with a reinforced case.", 119.00),
    ("North 2TB SSD", "Storage", "Portable 2 TB solid-state drive with USB-C connectivity.", 199.00),
    ("Cloudline Wi-Fi Router", "Networking", "Dual-band mesh-ready router for home networks.", 129.00),
    ("Cloudline Mesh Node", "Networking", "Add-on mesh node for stronger whole-home coverage.", 89.00),
    ("Aster Laptop Sleeve", "Accessories", "Padded recycled-fabric sleeve for laptops up to 15 inches.", 29.00),
]

USERS = [
    ("alice", "alice@example.test", "Alice Example", "15 Rua das Flores, São Paulo, SP", "alice123", "customer"),
    ("bruno", "bruno@example.test", "Bruno Example", "220 Avenida Central, Campinas, SP", "bruno123", "customer"),
    ("carol", "carol@example.test", "Carol Example", "8 Rua do Sol, Curitiba, PR", "carol123", "customer"),
    ("admin", "admin@example.test", "Casey Store Admin", "1 CornerCart Lane, São Paulo, SP", "admin123", "admin"),
]


def password_md5(password: str) -> str:
    """Intentionally weak, unsalted hashing used only by this local security lab."""
    return hashlib.md5(password.encode("utf-8")).hexdigest()


def connect(db_path: str | Path) -> sqlite3.Connection:
    connection = sqlite3.connect(str(db_path))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize(db_path: str | Path, reset: bool = False) -> None:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = connect(path)
    try:
        if reset:
            db.executescript("""
                DROP TABLE IF EXISTS password_reset_tokens;
                DROP TABLE IF EXISTS order_items;
                DROP TABLE IF EXISTS orders;
                DROP TABLE IF EXISTS cart_items;
                DROP TABLE IF EXISTS reviews;
                DROP TABLE IF EXISTS coupons;
                DROP TABLE IF EXISTS products;
                DROP TABLE IF EXISTS users;
            """)
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL UNIQUE,
                full_name TEXT NOT NULL,
                address TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'customer',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                description TEXT NOT NULL,
                price REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS reviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id INTEGER NOT NULL REFERENCES products(id),
                user_id INTEGER NOT NULL REFERENCES users(id),
                rating INTEGER NOT NULL,
                body TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS cart_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                product_id INTEGER NOT NULL REFERENCES products(id),
                quantity INTEGER NOT NULL DEFAULT 1,
                UNIQUE(user_id, product_id)
            );
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                status TEXT NOT NULL,
                total REAL NOT NULL,
                coupon_code TEXT,
                payment_reference TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS order_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_id INTEGER NOT NULL REFERENCES orders(id),
                product_id INTEGER NOT NULL REFERENCES products(id),
                quantity INTEGER NOT NULL,
                price REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS coupons (
                code TEXT PRIMARY KEY,
                discount_percent INTEGER NOT NULL,
                active INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS password_reset_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id),
                token TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
        """)
        count = db.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if count:
            db.commit()
            return
        db.executemany(
            "INSERT INTO users(username,email,full_name,address,password_hash,role) VALUES(?,?,?,?,?,?)",
            [(u, e, n, a, password_md5(p), r) for u, e, n, a, p, r in USERS],
        )
        db.executemany("INSERT INTO products(name,category,description,price) VALUES(?,?,?,?)", PRODUCTS)
        db.executemany("INSERT INTO coupons(code,discount_percent,active) VALUES(?,?,1)", [("WELCOME10", 10), ("CORNER15", 15)])
        db.executemany(
            "INSERT INTO reviews(product_id,user_id,rating,body) VALUES(?,?,?,?)",
            [
                (1, 1, 5, "Quick setup and a comfortable keyboard."),
                (1, 2, 4, "Good value for everyday work."),
                (3, 3, 5, "Clear picture and easy to adjust."),
                (9, 1, 4, "Comfortable for long calls."),
                (14, 2, 5, "Useful ports in a compact hub."),
                (19, 3, 4, "Bright screen and good battery life."),
            ],
        )
        db.execute("INSERT INTO orders(user_id,status,total,coupon_code,payment_reference) VALUES(1,'approved',928.00,NULL,'SIM-ORDER-1001')")
        order_id = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        db.executemany("INSERT INTO order_items(order_id,product_id,quantity,price) VALUES(?,?,?,?)", [(order_id, 1, 1, 899.00), (order_id, 25, 1, 29.00)])
        db.execute("INSERT INTO orders(user_id,status,total,coupon_code,payment_reference) VALUES(2,'pending',329.00,NULL,'SIM-ORDER-1002')")
        order_id = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        db.execute("INSERT INTO order_items(order_id,product_id,quantity,price) VALUES(?,?,?,?)", (order_id, 3, 1, 329.00))
        db.execute("INSERT INTO cart_items(user_id,product_id,quantity) VALUES(3,10,1)")
        db.commit()
    finally:
        db.close()
