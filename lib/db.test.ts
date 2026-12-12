import assert from "node:assert/strict";
import test from "node:test";
import { postgresSsl } from "./db";

test("Postgres externe Render exige SSL sans vérification du certificat", () => {
  const external = "postgres://desk:secret@dpg-abc.frankfurt-postgres.render.com/desk?sslmode=require";
  assert.deepEqual(postgresSsl(external), { rejectUnauthorized: false });
});

test("l'URL interne Render et le socket local n'activent pas SSL", () => {
  assert.equal(postgresSsl("postgres://desk:secret@dpg-abc-a/desk"), undefined);
  assert.equal(postgresSsl("postgresql:///grokdesk?host=/var/run/postgresql"), undefined);
  assert.equal(postgresSsl("postgres://desk@localhost:5432/desk"), undefined);
});
