import test from "node:test";
import assert from "node:assert/strict";
import { availableAt, hourMs } from "../server/policy";
import { parseLeads } from "../web/client";
import { encrypt, decrypt } from "../server/secrets";
import { randomBytes } from "node:crypto";
const gate = { hour: 2, used: 0, next: 0, limit: 2 };
test("the tightest gate controls admission, including the exact hour boundary", () => {
  const now = 2 * hourMs + 100;
  assert.equal(availableAt(now, [gate]), now);
  assert.equal(availableAt(now, [{ ...gate, next: now + 500 }]), now + 500);
  assert.equal(availableAt(now, [gate, { ...gate, used: 2 }]), 3 * hourMs);
  assert.equal(availableAt(3 * hourMs, [{ ...gate, used: 2 }]), 3 * hourMs);
});
test("lead import deduplicates quoted CSV cells and newline-separated addresses", () => {
  assert.deepEqual(
    parseLeads(
      'Name,Email\nA,"alice@example.com"\nBOB@example.org;ALICE@example.com\nbad@',
    ),
    ["alice@example.com", "bob@example.org"],
  );
});
test("webhooks survive encryption and reject a changed authentication tag", () => {
  process.env.TOKEN_KEY = randomBytes(32).toString("hex");
  const stored = encrypt("secret"),
    parts = stored.split(".");
  assert.equal(decrypt(stored), "secret");
  parts[1] = Buffer.alloc(16).toString("base64");
  assert.throws(() => decrypt(parts.join(".")));
});

import { readLeads } from "../web/leads";
import { personalize } from "../shared/message";
test("quoted names, invalid addresses and case-insensitive duplicates", () => {
  const result = readLeads(
    'name,email\n"Smith, Alice",alice@example.org\nTest,invalid\nOther,ALICE@example.org',
  );
  assert.deepEqual(result, {
    names: { "alice@example.org": "Smith, Alice" },
    duplicates: 1,
    invalid: 1,
  });
  assert.equal(
    personalize("Hi {{name}}", result.names["alice@example.org"]),
    "Hi Smith, Alice",
  );
  assert.equal(personalize("Hi {{name}}", ""), "Hi there");
});
