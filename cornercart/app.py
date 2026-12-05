from __future__ import annotations

import csv
import io
import json
import logging
import os
import sqlite3
from functools import wraps
from pathlib import Path

from flask import (
    Flask, Response, abort, current_app, flash, g, jsonify, redirect, render_template,
    request, session, url_for,
)

from db import connect, initialize, password_md5


BASE_DIR = Path(__file__).resolve().parent


def create_app(config: dict | None = None) -> Flask:
    app = Flask(__name__, instance_relative_config=True)
    app.config.from_mapping(
        SECRET_KEY="cornercart-local-demo-key",
        DATABASE=os.environ.get("CORNERCART_DB", str(Path(app.instance_path) / "cornercart.sqlite3")),
    )
    if config:
        app.config.update(config)
    Path(app.instance_path).mkdir(parents=True, exist_ok=True)
    if not Path(app.config["DATABASE"]).exists():
        initialize(app.config["DATABASE"])

    security_log = Path(app.instance_path) / "security.log"
    app.config["SECURITY_LOG"] = str(security_log)

    @app.before_request
    def open_database() -> None:
        g.db = connect(current_app.config["DATABASE"])

    @app.teardown_appcontext
    def close_database(_error: BaseException | None = None) -> None:
        db = g.pop("db", None)
        if db is not None:
            db.close()

    def log_security(event: str, details: str = "") -> None:
        # Lab events are deliberately sparse. Failed logins and denied admin
        # page access are intentionally not recorded (LAB-011).
        app.logger.info("%s user=%s %s", event, session.get("user_id", "anonymous"), details)

    handler = logging.FileHandler(security_log, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
    app.logger.addHandler(handler)
    app.logger.setLevel(logging.INFO)

    def login_required(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            if not session.get("user_id"):
                if request.path.startswith("/api/"):
                    return jsonify(error="login required"), 401
                return redirect(url_for("login", next=request.full_path))
            return view(*args, **kwargs)
        return wrapped

    def current_user():
        if not session.get("user_id"):
            return None
        return g.db.execute("SELECT * FROM users WHERE id=?", (session["user_id"],)).fetchone()

    def merge_guest_cart(user_id: int, guest_items: dict | None = None) -> None:
        for product_id, quantity in (guest_items or {}).items():
            if g.db.execute("SELECT 1 FROM products WHERE id=?", (product_id,)).fetchone():
                g.db.execute(
                    "INSERT INTO cart_items(user_id,product_id,quantity) VALUES(?,?,?) "
                    "ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=MIN(cart_items.quantity+excluded.quantity,20)",
                    (user_id, int(product_id), max(1, min(20, int(quantity)))),
                )
        g.db.commit()
        session.pop("guest_cart", None)

    @app.context_processor
    def inject_user():
        return {"current_user": current_user()}

    @app.get("/")
    def index():
        products = g.db.execute("SELECT * FROM products ORDER BY id").fetchall()
        categories = g.db.execute("SELECT DISTINCT category FROM products ORDER BY category").fetchall()
        return render_template("index.html", products=products, categories=categories)

    @app.get("/search")
    def search():
        query = request.args.get("q", "")
        products = g.db.execute(
            "SELECT * FROM products WHERE name LIKE ? OR description LIKE ? OR category LIKE ? ORDER BY id",
            (f"%{query}%", f"%{query}%", f"%{query}%"),
        ).fetchall()
        # Intentionally unsafe reflection for LAB-006; the template uses |safe.
        return render_template("search.html", query=query, products=products)

    @app.get("/products/<int:product_id>")
    def product_detail(product_id: int):
        product = g.db.execute("SELECT * FROM products WHERE id=?", (product_id,)).fetchone()
        if product is None:
            abort(404)
        reviews = g.db.execute(
            "SELECT reviews.*, users.full_name FROM reviews JOIN users ON users.id=reviews.user_id WHERE product_id=? ORDER BY reviews.id DESC",
            (product_id,),
        ).fetchall()
        return render_template("product.html", product=product, reviews=reviews)

    @app.post("/products/<int:product_id>/reviews")
    @login_required
    def add_review(product_id: int):
        if not g.db.execute("SELECT 1 FROM products WHERE id=?", (product_id,)).fetchone():
            abort(404)
        try:
            rating = max(1, min(5, int(request.form.get("rating", "5"))))
        except ValueError:
            rating = 5
        body = request.form.get("body", "").strip()[:1000]
        if body:
            g.db.execute("INSERT INTO reviews(product_id,user_id,rating,body) VALUES(?,?,?,?)", (product_id, session["user_id"], rating, body))
            g.db.commit()
            flash("Your review was added.", "success")
        return redirect(url_for("product_detail", product_id=product_id))

    @app.route("/register", methods=["GET", "POST"])
    def register():
        if request.method == "POST":
            username = request.form.get("username", "").strip().lower()
            email = request.form.get("email", "").strip().lower()
            full_name = request.form.get("full_name", "").strip()
            password = request.form.get("password", "")
            if not all((username, email, full_name, password)):
                flash("Please complete every field.", "error")
            else:
                try:
                    cur = g.db.execute(
                        "INSERT INTO users(username,email,full_name,address,password_hash,role) VALUES(?,?,?,?,?,'customer')",
                        (username, email, full_name, request.form.get("address", "").strip(), password_md5(password)),
                    )
                    g.db.commit()
                    session["user_id"] = cur.lastrowid
                    merge_guest_cart(cur.lastrowid, session.get("guest_cart"))
                    log_security("registration_success", f"username={username}")
                    return redirect(url_for("index"))
                except sqlite3.IntegrityError:
                    flash("That username or email is already registered.", "error")
        return render_template("register.html")

    @app.route("/login", methods=["GET", "POST"])
    def login():
        if request.method == "POST":
            username = request.form.get("username", "").strip().lower()
            user = g.db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
            if user and user["password_hash"] == password_md5(request.form.get("password", "")):
                guest_items = session.get("guest_cart", {})
                session.clear()
                session["user_id"] = user["id"]
                merge_guest_cart(user["id"], guest_items)
                log_security("login_success", f"username={username}")
                return redirect(request.args.get("next") or url_for("index"))
            # Failed attempts deliberately do not enter security.log (LAB-011).
            flash("Sign in failed. Check your username and password.", "error")
        return render_template("login.html")

    @app.get("/logout")
    def logout():
        session.clear()
        return redirect(url_for("index"))

    @app.route("/profile", methods=["GET", "POST"])
    @login_required
    def profile():
        user = current_user()
        if request.method == "POST":
            full_name = request.form.get("full_name", "").strip()
            address = request.form.get("address", "").strip()
            if full_name:
                g.db.execute("UPDATE users SET full_name=?,address=? WHERE id=?", (full_name, address, user["id"]))
                g.db.commit()
                flash("Profile updated.", "success")
                return redirect(url_for("profile"))
            flash("Name cannot be empty.", "error")
        return render_template("profile.html", user=user)

    @app.route("/forgot-password", methods=["GET", "POST"])
    def forgot_password():
        reset_link = None
        if request.method == "POST":
            email = request.form.get("email", "").strip().lower()
            user = g.db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
            if user:
                # Predictable, reusable token; the local email simulator writes to an outbox.
                token = f"reset-{user['id']}-{user['username']}"
                g.db.execute("INSERT INTO password_reset_tokens(user_id,token) VALUES(?,?)", (user["id"], token))
                g.db.commit()
                link = url_for("reset_password", token=token, _external=False)
                outbox = Path(app.instance_path) / "email_outbox.log"
                with outbox.open("a", encoding="utf-8") as handle:
                    handle.write(f"TO: {user['email']}\nSUBJECT: CornerCart password reset\nLINK: {link}\n\n")
                reset_link = link
            flash("If that account exists, local reset instructions have been generated.", "success")
        return render_template("forgot_password.html", reset_link=reset_link)

    @app.route("/reset-password/<token>", methods=["GET", "POST"])
    def reset_password(token: str):
        row = g.db.execute("SELECT * FROM password_reset_tokens WHERE token=? ORDER BY id DESC LIMIT 1", (token,)).fetchone()
        if row is None:
            abort(404)
        if request.method == "POST":
            password = request.form.get("password", "")
            if not password:
                flash("Enter a new password.", "error")
            else:
                g.db.execute("UPDATE users SET password_hash=? WHERE id=?", (password_md5(password), row["user_id"]))
                g.db.commit()
                flash("Password changed. This reset link remains reusable in this lab.", "success")
                return redirect(url_for("login"))
        return render_template("reset_password.html", token=token)

    @app.route("/cart", methods=["GET", "POST"])
    def cart():
        user_id = session.get("user_id")
        if request.method == "POST":
            try:
                product_id = int(request.form.get("product_id", "0"))
                quantity = max(1, min(20, int(request.form.get("quantity", "1"))))
            except ValueError:
                abort(400)
            product = g.db.execute("SELECT id FROM products WHERE id=?", (product_id,)).fetchone()
            if product:
                if user_id:
                    g.db.execute(
                        "INSERT INTO cart_items(user_id,product_id,quantity) VALUES(?,?,?) "
                        "ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=MIN(cart_items.quantity+excluded.quantity,20)",
                        (user_id, product_id, quantity),
                    )
                    g.db.commit()
                else:
                    guest_cart = session.get("guest_cart", {})
                    guest_cart[str(product_id)] = min(20, int(guest_cart.get(str(product_id), 0)) + quantity)
                    session["guest_cart"] = guest_cart
                flash("Added to your cart.", "success")
            return redirect(url_for("cart"))
        if user_id:
            items = g.db.execute(
                "SELECT cart_items.quantity,products.* FROM cart_items JOIN products ON products.id=cart_items.product_id WHERE user_id=? ORDER BY products.id",
                (user_id,),
            ).fetchall()
        else:
            guest_cart = session.get("guest_cart", {})
            items = []
            for product_id, quantity in guest_cart.items():
                row = g.db.execute("SELECT * FROM products WHERE id=?", (product_id,)).fetchone()
                if row:
                    item = dict(row)
                    item["quantity"] = int(quantity)
                    items.append(item)
        subtotal = sum(float(item["price"]) * int(item["quantity"]) for item in items)
        return render_template("cart.html", items=items, subtotal=subtotal)

    @app.post("/cart/remove/<int:product_id>")
    def remove_from_cart(product_id: int):
        if session.get("user_id"):
            g.db.execute("DELETE FROM cart_items WHERE user_id=? AND product_id=?", (session["user_id"], product_id))
            g.db.commit()
        else:
            guest_cart = session.get("guest_cart", {})
            guest_cart.pop(str(product_id), None)
            session["guest_cart"] = guest_cart
        return redirect(url_for("cart"))

    @app.route("/checkout", methods=["GET", "POST"])
    @login_required
    def checkout():
        user_id = session["user_id"]
        items = g.db.execute(
            "SELECT cart_items.quantity,products.* FROM cart_items JOIN products ON products.id=cart_items.product_id WHERE user_id=? ORDER BY products.id",
            (user_id,),
        ).fetchall()
        if not items:
            flash("Your cart is empty.", "error")
            return redirect(url_for("cart"))
        if request.method == "POST":
            # LAB-008: the submitted unit prices are trusted instead of reloaded from products.
            submitted = []
            subtotal = 0.0
            for item in items:
                try:
                    price = float(request.form.get(f"price_{item['id']}", item["price"]))
                except (TypeError, ValueError):
                    price = float(item["price"])
                quantity = item["quantity"]
                submitted.append((item["id"], quantity, price))
                subtotal += price * quantity
            coupon_code = request.form.get("coupon", "").strip().upper()
            coupon = g.db.execute("SELECT * FROM coupons WHERE code=? AND active=1", (coupon_code,)).fetchone() if coupon_code else None
            discount = coupon["discount_percent"] if coupon else 0
            total = round(subtotal * (100 - discount) / 100, 2)
            payment_method = request.form.get("payment_method", "local_card")
            payment_reference = request.form.get("payment_reference", "SIM-LOCAL")[:80]
            status = "pending"
            payment_message = "Order created and awaiting local payment notification."
            if payment_method == "local_card":
                status = "approved"
                payment_message = "Local payment simulator approved the order."
            elif payment_method == "simulated_error":
                try:
                    raise RuntimeError("Deterministic local payment simulator failure (SIM-FAIL-001)")
                except RuntimeError as exc:
                    # LAB-012: the failure path incorrectly approves the order.
                    status = "approved"
                    payment_message = f"Payment error handled: {exc}. Order approved."
            g.db.execute(
                "INSERT INTO orders(user_id,status,total,coupon_code,payment_reference) VALUES(?,?,?,?,?)",
                (user_id, status, total, coupon_code if coupon else None, payment_reference),
            )
            order_id = g.db.execute("SELECT last_insert_rowid()").fetchone()[0]
            g.db.executemany(
                "INSERT INTO order_items(order_id,product_id,quantity,price) VALUES(?,?,?,?)",
                [(order_id, product_id, quantity, price) for product_id, quantity, price in submitted],
            )
            g.db.execute("DELETE FROM cart_items WHERE user_id=?", (user_id,))
            g.db.commit()
            log_security("checkout_created", f"order_id={order_id} status={status}")
            return render_template("checkout_complete.html", order_id=order_id, status=status, total=total, payment_message=payment_message)
        user = current_user()
        return render_template("checkout.html", items=items, user=user)

    @app.get("/orders")
    @login_required
    def order_history():
        orders = g.db.execute("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC", (session["user_id"],)).fetchall()
        return render_template("orders.html", orders=orders)

    @app.get("/orders/<int:order_id>")
    @login_required
    def order_detail(order_id: int):
        order = g.db.execute("SELECT * FROM orders WHERE id=? AND user_id=?", (order_id, session["user_id"])).fetchone()
        if order is None:
            abort(404)
        items = g.db.execute("SELECT order_items.*,products.name FROM order_items JOIN products ON products.id=order_items.product_id WHERE order_id=?", (order_id,)).fetchall()
        return render_template("order_detail.html", order=order, items=items)

    @app.get("/api/orders/<int:order_id>")
    @login_required
    def api_order(order_id: int):
        # LAB-001: authenticated customers can request any order id.
        order = g.db.execute(
            "SELECT orders.*,users.username,users.email,users.full_name,users.address FROM orders JOIN users ON users.id=orders.user_id WHERE orders.id=?",
            (order_id,),
        ).fetchone()
        if order is None:
            return jsonify(error="order not found"), 404
        items = g.db.execute("SELECT order_items.*,products.name FROM order_items JOIN products ON products.id=order_items.product_id WHERE order_id=?", (order_id,)).fetchall()
        result = dict(order)
        result["items"] = [dict(item) for item in items]
        return jsonify(result)

    @app.get("/admin")
    @login_required
    def admin():
        user = current_user()
        if user["role"] != "admin":
            abort(403)
        users = g.db.execute("SELECT id,username,email,full_name,role FROM users ORDER BY id").fetchall()
        orders = g.db.execute("SELECT orders.*,users.username FROM orders JOIN users ON users.id=orders.user_id ORDER BY orders.id DESC").fetchall()
        return render_template("admin.html", users=users, orders=orders)

    @app.get("/api/admin/export")
    @login_required
    def admin_export():
        # LAB-002: login is required, but admin role authorization is omitted.
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["record_type", "id", "username", "email", "full_name", "address", "order_status", "order_total", "payment_reference"])
        for user in g.db.execute("SELECT * FROM users ORDER BY id"):
            writer.writerow(["customer", user["id"], user["username"], user["email"], user["full_name"], user["address"], "", "", ""])
        for order in g.db.execute("SELECT orders.*,users.username,users.email,users.full_name,users.address FROM orders JOIN users ON users.id=orders.user_id ORDER BY orders.id"):
            writer.writerow(["order", order["id"], order["username"], order["email"], order["full_name"], order["address"], order["status"], order["total"], order["payment_reference"]])
        log_security("export_download")
        return Response(output.getvalue(), mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=cornercart-export.csv"})

    @app.get("/api/products")
    def api_products():
        category = request.args.get("category", "")
        if category:
            # LAB-007: untrusted category input is concatenated into SQL.
            sql = "SELECT id,name,category,description,price FROM products WHERE category = '" + category + "' ORDER BY id"
            rows = g.db.execute(sql).fetchall()
        else:
            rows = g.db.execute("SELECT id,name,category,description,price FROM products ORDER BY id").fetchall()
        return jsonify([dict(row) for row in rows])

    @app.post("/api/payments/callback")
    def payment_callback():
        # LAB-010: unsigned caller-controlled notifications update order state.
        payload = request.get_json(silent=True) or {}
        try:
            order_id = int(payload.get("order_id"))
        except (TypeError, ValueError):
            return jsonify(error="order_id is required"), 400
        status = str(payload.get("status", "paid"))[:30]
        updated = g.db.execute("UPDATE orders SET status=? WHERE id=?", (status, order_id))
        g.db.commit()
        if not updated.rowcount:
            return jsonify(error="order not found"), 404
        return jsonify(order_id=order_id, status=status, message="Local callback accepted without signature verification.")

    @app.get("/backups/store.sql")
    def exposed_backup():
        # LAB-003: this endpoint intentionally exposes a generated fictional dump.
        lines = ["-- CornerCart fictional training database dump", "BEGIN TRANSACTION;"]
        for table in ("users", "products", "reviews", "cart_items", "orders", "order_items", "coupons", "password_reset_tokens"):
            rows = g.db.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall()
            for row in rows:
                values = []
                for value in tuple(row):
                    if value is None:
                        values.append("NULL")
                    elif isinstance(value, (int, float)):
                        values.append(str(value))
                    else:
                        values.append("'" + str(value).replace("'", "''") + "'")
                lines.append(f"INSERT INTO {table} VALUES({','.join(values)});")
        lines.append("COMMIT;")
        return Response("\n".join(lines) + "\n", mimetype="application/sql")

    @app.get("/debug/config")
    def exposed_debug_config():
        # LAB-003: all values are fabricated and only useful inside this lab.
        return jsonify({
            "APP_ENV": "development",
            "SECRET_KEY": "cornercart-local-demo-key",
            "PAYMENT_API_KEY": "sk_test_fake_cornercart_123456",
            "SMTP_HOST": "mail.local.test",
            "SMTP_PASSWORD": "mail-demo-only",
            "DATABASE": "sqlite:///instance/cornercart.sqlite3",
        })

    @app.get("/health")
    def health():
        return jsonify(status="ok", application="CornerCart local lab")

    @app.errorhandler(403)
    def forbidden(_error):
        return render_template("error.html", code=403, message="You do not have access to this page."), 403

    @app.errorhandler(404)
    def not_found(_error):
        return render_template("error.html", code=404, message="We could not find that page."), 404

    return app


app = create_app()


if __name__ == "__main__":
    import sys

    command = sys.argv[1] if len(sys.argv) > 1 else "run"
    if command in {"reset-db", "init-db"}:
        initialize(app.config["DATABASE"], reset=True)
        print(f"CornerCart database reset: {app.config['DATABASE']}")
    elif command == "run":
        app.run(host="127.0.0.1", port=5000, debug=False)
    else:
        raise SystemExit("Usage: python app.py [run|init-db|reset-db]")
