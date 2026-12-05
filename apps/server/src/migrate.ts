import { migrate, db } from "./db.js";
try {
  await migrate();
  console.log("Migrações aplicadas.");
} finally {
  await db.end();
}
