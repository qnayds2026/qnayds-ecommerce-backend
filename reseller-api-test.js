// Run: node reseller-api-test.js
// Needs the server running on port 5000 and Node 18+ (built-in fetch).
const BASE = process.env.BASE_URL || "http://localhost:5000/api/v1";
const RUN = Date.now().toString();
const PASSWORD = "Test@12345";

let passed = 0;
let failed = 0;
const failures = [];
const state = {};

async function call(method, path, { body, token, key, headers = {} } = {}) {
  const h = { "Content-Type": "application/json", ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (key) h["Idempotency-Key"] = `${RUN}-${key}`;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}

function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; failures.push(`${name} ${detail}`); console.log(`  ❌ ${name} ${detail}`); }
}
const expectStatus = (name, r, ...codes) =>
  check(name, codes.includes(r.status), `(got ${r.status}: ${JSON.stringify(r.json)?.slice(0, 160)})`);

const cust = (o = {}) => ({
  name: "Test Customer", phone: "9876543210", addressLine1: "House 12, Main Road",
  city: "Thrissur", state: "Kerala", postalCode: "680001", ...o,
});
const item = (o = {}) => ({ variantId: state.variantId, quantity: 1, margin: "50.00", ...o });
const order = ({ items, customer, extra, share } = {}) => ({
  items: items || [item()], customer: customer || cust(), paymentMethod: "COD",
  ...(share ? { shareCode: share } : {}), ...(extra || {}),
});

async function login(email) {
  const r = await call("POST", "/auth/login", { body: { email, password: PASSWORD } });
  return r;
}
async function ensureUser(name, email) {
  await call("POST", "/auth/register", { body: { name, email, password: PASSWORD } }); // 409 if exists
  return (await login(email)).json?.accessToken;
}

(async () => {
  console.log("\n== 0 Setup ==");
  const l1 = await login("testreseller@example.com");
  expectStatus("login reseller 1", l1, 200);
  const t1 = l1.json?.accessToken;
  if (!t1) { console.log("Cannot continue without token."); process.exit(1); }
  const t2 = await ensureUser("Reseller Two", "reseller2@example.com");
  check("user 2 token", !!t2);
  const p2 = await call("POST", "/reseller/profile", { token: t2, body: { displayName: "Reseller Two", phone: "9876543211" } });
  expectStatus("user 2 profile (stays PENDING)", p2, 201, 409);
  const t3 = await ensureUser("No Profile", "noprofile@example.com");
  check("user 3 token", !!t3);

  console.log("\n== 1 Happy path ==");
  let r = await call("GET", "/reseller/profile", { token: t1 });
  expectStatus("GET profile", r, 200);
  check("profile APPROVED", r.json?.data?.status === "APPROVED", `(got ${r.json?.data?.status})`);

  r = await call("GET", "/reseller/products?page=1&limit=10", { token: t1 });
  expectStatus("GET products", r, 200);
  const prod = r.json?.data?.items?.[0];
  check("product + variant found", !!prod?.variants?.[0]);
  if (!prod) { console.log("No product, stopping."); process.exit(1); }
  state.productId = prod.id;
  state.variantId = prod.variants[0].id;

  r = await call("POST", "/reseller/shares", { token: t1, body: { productId: state.productId } });
  expectStatus("POST share", r, 200, 201);
  state.shareCode = r.json?.data?.code;
  r = await call("POST", "/reseller/shares", { token: t1, body: { productId: state.productId } });
  expectStatus("POST share again", r, 200);
  check("same share code", r.json?.data?.code === state.shareCode);

  r = await call("POST", "/reseller/margin/quote", { token: t1, body: { variantId: state.variantId, quantity: 2, margin: "10.00" } });
  expectStatus("margin quote", r, 200);
  const q = r.json?.data;
  check("marginTotal 20.00", q?.marginTotal === "20.00", `(got ${q?.marginTotal})`);
  check("customerTotal = items + shipping + margin",
    Math.abs(Number(q?.customerTotal) - (Number(q?.itemsTotal) + Number(q?.shippingCharge) + Number(q?.marginTotal))) < 0.001);

  r = await call("POST", "/reseller/orders", { token: t1, key: "a", body: order({ share: state.shareCode }) });
  expectStatus("POST order", r, 201);
  const o1 = r.json?.data;
  check("status PENDING_PAYMENT", o1?.order?.status === "PENDING_PAYMENT");
  check("margin total 50", Number(o1?.order?.resellerMarginTotal) === 50);
  check("COD payment created", o1?.payment?.method === "COD");
  state.orderNumber = o1?.order?.orderNumber;
  state.orderTotal = o1?.order?.totalAmount;

  r = await call("POST", "/reseller/orders", { token: t1, key: "a", body: order({ share: state.shareCode }) });
  expectStatus("same Idempotency-Key", r, 200, 201);
  check("same orderNumber (no duplicate)", r.json?.data?.order?.orderNumber === state.orderNumber);

  r = await call("POST", "/reseller/orders", { token: t1, key: "b", body: order() });
  expectStatus("new Idempotency-Key", r, 201);
  check("different orderNumber", r.json?.data?.order?.orderNumber !== state.orderNumber);

  r = await call("GET", "/reseller/orders?page=1&limit=50", { token: t1 });
  expectStatus("GET my orders", r, 200);
  const mine = r.json?.data?.items || [];
  const found = mine.find((x) => x.orderNumber === state.orderNumber);
  check("list contains my order", !!found);
  check("snapshot total unchanged", found && String(found.totalAmount) === String(state.orderTotal));
  check("no payment/seller data exposed", mine[0] && !("payment" in mine[0]) && !("sellerOrders" in mine[0]));

  console.log("\n== 2 Invalid input ==");
  const bad = async (name, code, body, opts = {}) =>
    expectStatus(name, await call("POST", "/reseller/orders", { token: t1, key: "bad" + Math.random(), body, ...opts }), code);
  await bad("margin above max -> 400", 400, order({ items: [item({ margin: "9999.00" })] }));
  await bad("negative margin -> 400", 400, order({ items: [item({ margin: "-5" })] }));
  await bad("quantity 1000 -> 400", 400, order({ items: [item({ quantity: 1000 })] }));
  await bad("quantity 0 -> 400", 400, order({ items: [item({ quantity: 0 })] }));
  await bad("unknown variantId -> 404", 404, order({ items: [item({ variantId: "doesnotexist123" })] }));
  await bad("bad phone -> 400", 400, order({ customer: cust({ phone: "123" }) }));
  await bad("bad postalCode -> 400", 400, order({ customer: cust({ postalCode: "12" }) }));
  await bad("client totalAmount rejected -> 400", 400, order({ extra: { totalAmount: 1 } }));
  await bad("same variant twice -> 400", 400, order({ items: [item(), item()] }));
  await bad("invalid shareCode -> 400", 400, order({ share: "abc" }));
  r = await call("POST", "/reseller/orders", { token: t1, body: order() });
  expectStatus("missing Idempotency-Key -> 400", r, 400);

  console.log("\n== 3 Unauthorized ==");
  r = await call("POST", "/reseller/orders", { key: "noauth", body: order() });
  expectStatus("no token -> 401", r, 401);
  r = await call("POST", "/reseller/orders", { token: t3, key: "u3", body: order() });
  expectStatus("user without reseller profile -> 404", r, 404);

  console.log("\n== 4 Cross-reseller ==");
  r = await call("POST", "/reseller/orders", { token: t2, key: "u2", body: order({ share: state.shareCode }) });
  expectStatus("reseller 2 (not approved) cannot order -> 403", r, 403);
  r = await call("GET", "/reseller/orders?page=1&limit=10", { token: t2 });
  expectStatus("reseller 2 orders list", r, 200);
  check("reseller 2 sees none of reseller 1 orders", r.json?.data?.total === 0, `(total ${r.json?.data?.total})`);

  console.log(`\n==== ${passed} passed, ${failed} failed ====`);
  if (failures.length) { console.log("\nFailed:"); failures.forEach((f) => console.log(" -", f)); }
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("Test run crashed:", e.message); process.exit(1); });