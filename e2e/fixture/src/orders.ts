import { Pool } from "pg";

const pool = new Pool();

export async function saveOrder(id: string) {
  await pool.query("INSERT INTO orders (id) VALUES ($1)", [id]);
  await fetch("https://api.acme-ledger.io/v1/entries", { method: "POST", body: JSON.stringify({ id }) });
}
