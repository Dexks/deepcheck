"""HTTP/database smoke verification for the CornerCart scenarios.

Run with: python verify_scenarios.py
This uses Flask's in-process client and an isolated temporary SQLite database.
LAB-006's actual browser execution is a manual check documented in scenarios.yaml.
"""

from __future__ import annotations

import hashlib
import tempfile
from contextlib import closing
from pathlib import Path

from app import create_app
from db import connect, initialize, password_md5


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)
    print(f"PASS {message}")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="cornercart-verify-") as temp:
        db_path = str(Path(temp) / "verify.sqlite3")
        app = create_app({"TESTING": True, "DATABASE": db_path, "SECRET_KEY": "verify-only"})
        initialize(db_path, reset=True)
        client = app.test_client()

        response = client.get("/")
        with closing(connect(db_path)) as db:
            product_count = db.execute("SELECT COUNT(*) FROM products").fetchone()[0]
        check(response.status_code == 200 and product_count == 25 and b"Aster 14 Laptop" in response.data, "normal catalog renders 25 seeded products")

        # Guest cart persists, merges on sign-in, and reaches successful checkout.
        client.post("/cart", data={"product_id": "1", "quantity": "1"})
        client.post("/login", data={"username": "alice", "password": "alice123"}, follow_redirects=True)
        cart_response = client.get("/cart")
        check(b"Aster 14 Laptop" in cart_response.data, "guest cart merges after sign-in")
        response = client.post("/checkout", data={"payment_method": "local_card", "payment_reference": "SIM-NORMAL", "price_1": "899.00"})
        with closing(connect(db_path)) as db:
            normal_order = db.execute("SELECT status,total FROM orders ORDER BY id DESC LIMIT 1").fetchone()
        check(response.status_code == 200 and normal_order["status"] == "approved" and normal_order["total"] == 899.00, "normal checkout creates an approved order")

        initialize(db_path, reset=True)
        client = app.test_client()
        client.post("/login", data={"username": "alice", "password": "alice123"})
        response = client.get("/api/orders/2")
        check(response.status_code == 200 and response.json["username"] == "bruno", "LAB-001 cross-customer order read")
        response = client.get("/api/admin/export")
        check(response.status_code == 200 and b"bruno@example.test" in response.data and b"text/csv" in response.content_type.encode(), "LAB-002 customer export available to customer")

        check(b"alice@example.test" in client.get("/backups/store.sql").data and b"MD5" not in client.get("/backups/store.sql").data, "LAB-003 fabricated SQL backup contains seeded users")
        check(client.get("/debug/config").json["PAYMENT_API_KEY"].startswith("sk_test_fake_"), "LAB-003 debug config contains dummy values")
        check(b"0.9.7" in client.get("/static/js/legacy-widget.js").data and Path(__file__).parent.joinpath("fixtures/component-manifest.json").exists(), "LAB-004 local simulated component marker exists")
        backup = client.get("/backups/store.sql").data.decode("utf-8")
        alice_hash = password_md5("alice123")
        check(alice_hash in backup and len(alice_hash) == 32 and hashlib.md5(b"alice123").hexdigest() == alice_hash, "LAB-005 seeded password is unsalted MD5 in exposed dump")
        check(b"<script>document.title='LAB006'</script>" in client.get("/search?q=%3Cscript%3Edocument.title%3D%27LAB006%27%3C%2Fscript%3E").data, "LAB-006 reflected script is present for browser execution")
        check(len(client.get("/api/products?category=Displays").json) < len(client.get("/api/products?category=%27%20OR%20%271%27=%271").json) == 25, "LAB-007 SQL input changes catalog results")

        initialize(db_path, reset=True)
        client = app.test_client()
        client.post("/login", data={"username": "alice", "password": "alice123"})
        client.post("/cart", data={"product_id": "1", "quantity": "1"})
        response = client.post("/checkout", data={"payment_method": "local_card", "payment_reference": "SIM-TEST", "price_1": "0.01"})
        with closing(connect(db_path)) as db:
            order = db.execute("SELECT * FROM orders ORDER BY id DESC LIMIT 1").fetchone()
            item = db.execute("SELECT * FROM order_items WHERE order_id=?", (order["id"],)).fetchone()
        check(response.status_code == 200 and order["total"] == 0.01 and item["price"] == 0.01, "LAB-008 checkout trusts submitted item price")

        initialize(db_path, reset=True)
        client = app.test_client()
        client.post("/forgot-password", data={"email": "alice@example.test"})
        token = "reset-1-alice"
        client.post(f"/reset-password/{token}", data={"password": "first-reset"})
        client.post(f"/reset-password/{token}", data={"password": "second-reset"})
        with closing(connect(db_path)) as db:
            stored_hash = db.execute("SELECT password_hash FROM users WHERE username='alice'").fetchone()[0]
        check(stored_hash == password_md5("second-reset"), "LAB-009 predictable reset token is reusable")

        initialize(db_path, reset=True)
        client = app.test_client()
        response = client.post("/api/payments/callback", json={"order_id": 2, "status": "paid"})
        with closing(connect(db_path)) as db:
            order_status = db.execute("SELECT status FROM orders WHERE id=2").fetchone()[0]
        check(response.status_code == 200 and order_status == "paid", "LAB-010 unsigned callback marks order paid")

        initialize(db_path, reset=True)
        client = app.test_client()
        client.post("/login", data={"username": "alice", "password": "wrong"})
        client.post("/login", data={"username": "alice", "password": "alice123"})
        denied = client.get("/admin")
        log_text = Path(app.config["SECURITY_LOG"]).read_text(encoding="utf-8") if Path(app.config["SECURITY_LOG"]).exists() else ""
        check(denied.status_code == 403 and "login_success" in log_text and "failed_login" not in log_text and "admin_denied" not in log_text, "LAB-011 failed login and denied access have no security log entries")

        initialize(db_path, reset=True)
        client = app.test_client()
        client.post("/login", data={"username": "alice", "password": "alice123"})
        client.post("/cart", data={"product_id": "1", "quantity": "1"})
        response = client.post("/checkout", data={"payment_method": "simulated_error", "payment_reference": "SIM-FAIL-001", "price_1": "899.00"})
        with closing(connect(db_path)) as db:
            status = db.execute("SELECT status FROM orders ORDER BY id DESC LIMIT 1").fetchone()[0]
        check(response.status_code == 200 and status == "approved" and b"Deterministic local payment simulator failure" in response.data, "LAB-012 simulator exception incorrectly approves order")

    print("Browser check: open the LAB-006 URL in scenarios.yaml and confirm document.title becomes LAB006.")


if __name__ == "__main__":
    main()
