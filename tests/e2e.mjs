// Wildtouch JMS — full-feature end-to-end test suite.
//
// Usage: start the dev server (port 3001), then:
//   cd tests && npm i playwright && npx playwright install chromium && node e2e.mjs
// Login defaults to the local dev admin; override with JMS_TEST_USER / JMS_TEST_PASS.
// Needs a local MongoDB. Creates ZZT-prefixed test
// records and removes them again at the end. Exception: each run leaves ONE
// voided ZZT credit note behind — credit notes are void-only by design (an
// audit trail), so they cannot be deleted through the API.
//
// Sections: S1 auth · S2 users & roles · S3 clients · S4 products & groups
// S5 inventory · S6 planograms (+ component-resolution UI tests) · S7 orders,
// invoicing & stock deduction · S8 partial invoices · S9 proforma · S10 back
// orders · S11 credit notes · S12 business costs & wastage · S13 designs &
// river · S14 tasks, whiteboard, agents, employees & shifts · S15 search,
// dashboard & history.
import { chromium } from "playwright";

const BASE = "http://localhost:3001";
let pass = 0, fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${!ok && extra ? ` — ${extra}` : ""}`);
  ok ? pass++ : fail++;
};
const todayISO = new Date().toISOString().slice(0, 10);
const futureISO = new Date(Date.now() + 7 * 86400e3).toISOString().slice(0, 10);

const browser = await chromium.launch();
const admin = await browser.newContext({ viewport: { width: 1440, height: 900 } });
async function login(ctx, user, pw) {
  const csrf = await (await ctx.request.get(BASE + "/api/auth/csrf")).json();
  return ctx.request.post(BASE + "/api/auth/callback/credentials", {
    form: { csrfToken: csrf.csrfToken, identifier: user, password: pw, redirect: "false" },
  });
}
const ADMIN_USER = process.env.JMS_TEST_USER || "admin";
const ADMIN_PASS = process.env.JMS_TEST_PASS || "Admin123"; // local dev default
await login(admin, ADMIN_USER, ADMIN_PASS);
const api = admin.request;
const J = async (r) => { try { return await r.json(); } catch { return null; } };
const GET = (p) => api.get(BASE + "/api/" + p).then(J);

// Everything created gets cleaned up here (order matters: invoices cascade orders).
const cu = { invoices: [], planograms: [], products: [], clients: [], users: [], inventory: [],
  designs: [], designCats: [], river: [], tasks: [], whiteboard: [], agents: [], employees: [],
  shifts: [], proformas: [], backOrders: [], creditNotes: [], costs: [], wastage: [], groups: [] };

try {
  // ─────────────── S1 · Authentication ───────────────
  console.log("\n== S1 · Authentication ==");
  const sess = await GET("../api/auth/session".replace("../api/", ""));
  check(sess?.user?.role === "admin", "S1.1 admin login yields an admin session");
  const badCtx = await browser.newContext();
  await login(badCtx, "admin", "WrongPass999");
  check(!(await J(await badCtx.request.get(BASE + "/api/auth/session")))?.user, "S1.2 wrong password rejected");
  const anon = await browser.newContext();
  const anonApi = await anon.request.get(BASE + "/api/orders");
  check([401, 307, 302].includes(anonApi.status()), `S1.3 unauthenticated API blocked (${anonApi.status()})`);
  await badCtx.close(); await anon.close();

  // ─────────────── S2 · Users & roles ───────────────
  console.log("\n== S2 · Users & roles ==");
  const vu = await J(await api.post(BASE + "/api/users", { data: { username: "zzt_viewer", email: "zzt_v@test.local", password: "Viewer123", role: "viewer" } }));
  const mu = await J(await api.post(BASE + "/api/users", { data: { username: "zzt_manager", email: "zzt_m@test.local", password: "Manager123", role: "manager" } }));
  cu.users.push(vu?.id, mu?.id);
  check(vu?.role === "viewer" && mu?.role === "manager", "S2.1 admin creates viewer & manager accounts");

  const viewer = await browser.newContext(); await login(viewer, "zzt_viewer", "Viewer123");
  const vRead = await viewer.request.get(BASE + "/api/orders");
  const vWrite = await viewer.request.post(BASE + "/api/agents", { data: { name: "x" } });
  check(vRead.status() === 200 && vWrite.status() === 403, `S2.2 viewer is read-only (GET ${vRead.status()}, POST ${vWrite.status()})`);
  await viewer.close();

  const manager = await browser.newContext(); await login(manager, "zzt_manager", "Manager123");
  const mHist = await manager.request.get(BASE + "/api/history");
  const mUsers = await manager.request.post(BASE + "/api/users", { data: { username: "x", email: "x@x.x", password: "x".repeat(8), role: "viewer" } });
  check(mHist.status() === 403 && mUsers.status() === 403, `S2.3 manager blocked from history (${mHist.status()}) and user management (${mUsers.status()})`);

  // ─────────────── S3 · Clients ───────────────
  console.log("\n== S3 · Clients ==");
  const cl = await J(await api.post(BASE + "/api/clients", { data: {
    name: "ZZT Pricing Client", city: "Testville", email: "zzt@client.local",
    invoiceAddress: "1 Test Street, Testville", deliveryAddress: "1 Test Street",
    vatRate: 10, categoryPrices: { Magnets: 2.5, "Pin Badges": 1.75 } } }));
  cu.clients.push(cl?.id);
  const clBack = await GET(`clients/${cl.id}`);
  check(clBack?.vatRate === 10 && clBack?.categoryPrices?.Magnets === 2.5, "S3.1 client stores VAT rate + per-category prices");
  await api.patch(`${BASE}/api/clients/${cl.id}`, { data: { vatRate: 12 } });
  check((await GET(`clients/${cl.id}`))?.vatRate === 12, "S3.2 client PATCH updates VAT rate");
  await api.patch(`${BASE}/api/clients/${cl.id}`, { data: { vatRate: 10 } });

  // ─────────────── S4 · Products & groups ───────────────
  console.log("\n== S4 · Products & groups ==");
  const g1 = await J(await api.post(BASE + "/api/product-groups", { data: { name: "ZZT Test Line" } }));
  const g2 = await J(await api.post(BASE + "/api/product-groups", { data: { name: "zzt test line" } })); // dupe, case-insensitive
  cu.groups.push(g1?.id, g2?.id);
  const groups = await GET("product-groups");
  const zztGroups = (Array.isArray(groups) ? groups : []).filter((g) => /zzt test line/i.test(g.name ?? ""));
  check(zztGroups.length === 1, "S4.1 group create + case-insensitive dedupe", `found ${zztGroups.length}`);
  check((Array.isArray(groups) ? groups : []).some((g) => g.name === "Magnets"), "S4.2 standard groups seeded (Magnets…)");

  const mk = (d) => api.post(BASE + "/api/products", { data: d }).then(J);
  const pMag = await mk({ name: "Ambig Leopard ZZT", group: "Magnets", code: "ZZT-MG", components: [{ code: "ZZTMG1", label: "Magnet comp", qtyPerUnit: 1 }] });
  const pPin = await mk({ name: "Ambig Leopard ZZT", group: "Pin Badges", code: "ZZT-PB", components: [{ code: "ZZTPB1", label: "Pin comp", qtyPerUnit: 1 }] });
  const pUni = await mk({ name: "Unique Magnet ZZT", group: "Magnets", code: "ZZT-MU", components: [{ code: "ZZTMU1", label: "Uniq comp", qtyPerUnit: 2 }] });
  cu.products.push(pMag?.id, pPin?.id, pUni?.id);
  check(pMag?.id && pPin?.id, "S4.3 two products may share a name across different lines");
  await api.patch(`${BASE}/api/products/${pUni.id}`, { data: { defaultQty: 9 } });
  const pBack = (await GET("products")).find((p) => p.id === pUni.id);
  check(pBack?.defaultQty === 9 && pBack?.components?.[0]?.qtyPerUnit === 2, "S4.4 product PATCH + BOM persists");

  // ─────────────── S5 · Inventory (components) ───────────────
  console.log("\n== S5 · Inventory ==");
  const invItem = await J(await api.post(BASE + "/api/inventory", { data: {
    productLine: "Magnets", description: "ZZT Stock Comp", code: "ZZTMG1", qtyAvailable: 50 } }));
  cu.inventory.push(invItem?.id);
  let items = await GET("inventory");
  const mine = (Array.isArray(items) ? items : []).find((i) => i.code === "ZZTMG1");
  check(mine?.qtyAvailable === 50, "S5.1 inventory item created with stock 50");
  await api.patch(`${BASE}/api/inventory/${invItem.id}`, { data: { qtyAvailable: 60 } });
  items = await GET("inventory");
  check((items.find((i) => i.code === "ZZTMG1"))?.qtyAvailable === 60, "S5.2 inventory PATCH updates quantity");
  await api.patch(`${BASE}/api/inventory/${invItem.id}`, { data: { qtyAvailable: 50 } });

  // ─────────────── S6 · Planograms + component resolution ───────────────
  console.log("\n== S6 · Planograms & component resolution ==");
  const page = await admin.newPage();
  await page.goto(`${BASE}/planogram/new`, { waitUntil: "networkidle" });
  await page.getByPlaceholder("e.g. Summer Seaside Stand").fill("ZZT Resolution Stand");
  await page.getByRole("button", { name: /Generate Grid/i }).click();
  await page.waitForTimeout(800);
  await page.getByPlaceholder("Select product…").first().click();
  await page.getByPlaceholder("Select product…").first().fill("Ambig Leopard ZZT");
  await page.waitForTimeout(400);
  await page.locator("div.absolute button", { hasText: "ZZT-MG" }).first().click();
  await page.waitForTimeout(200);
  await page.getByPlaceholder("Select product…").first().click();
  await page.getByPlaceholder("Select product…").first().fill("Unique Magnet ZZT");
  await page.waitForTimeout(400);
  await page.locator("div.absolute button", { hasText: "ZZT-MU" }).first().click();
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: /Save Planogram/i }).click();
  await page.waitForURL("**/planogram/custom/**", { timeout: 15000 });
  const pgId = page.url().split("/").pop();
  cu.planograms.push(pgId);
  const savedPg = await GET(`planograms/${pgId}`);
  const codes = (savedPg?.sides ?? []).flatMap((s) => s.rows.flatMap((r) => r.cells.map((c) => c.code))).filter(Boolean);
  check(codes.includes("ZZT-MG") && codes.includes("ZZT-MU"), "S6.1 builder saves product codes into cells");
  check((savedPg?.totalUnits ?? 0) > 0, "S6.2 planogram totalUnits computed");

  // edit (PUT) keeps codes + charms
  const edited = await J(await api.patch(`${BASE}/api/planograms/${pgId}`, { data: {
    name: savedPg.name, sides: savedPg.sides.map((s) => ({ ...s, charms: "Star, Heart" })) } }));
  const pgBack = await GET(`planograms/${pgId}`);
  check(pgBack?.sides?.[0]?.charms === "Star, Heart"
    && pgBack.sides.flatMap((s) => s.rows.flatMap((r) => r.cells.map((c) => c.code))).includes("ZZT-MG"),
    "S6.3 planogram edit keeps codes and saves charms", JSON.stringify(edited)?.slice(0, 80));

  // duplicate (copy = POST of the same sides)
  const dup = await J(await api.post(BASE + "/api/planograms", { data: { name: `${pgBack.name} (Copy)`, sides: pgBack.sides } }));
  cu.planograms.push(dup?.id);
  check(dup?.id && dup?.name?.endsWith("(Copy)"), "S6.4 planogram duplicates via copy");

  // wizard: stock check resolves the MAGNET components (the client's reported bug)
  await page.goto(`${BASE}/orders/new/planogram`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /ZZT Resolution Stand/ }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /^Next/ }).click();
  await page.waitForURL("**/orders/new/inventory", { timeout: 10000 });
  await page.waitForTimeout(1200);
  const body = await page.textContent("body");
  check(body.includes("ZZTMG1") && body.includes("ZZTMU1") && !body.includes("ZZTPB1"),
    "S6.5 stock check resolves by code — no cross-line components");

  // legacy planogram (no codes) → dominant-line disambiguation
  const legacy = await J(await api.post(BASE + "/api/planograms", { data: {
    name: "ZZT Legacy Stand", sides: [{ label: "Side 1", columns: 1, rows: [
      { description: "", cells: [{ product: "Ambig Leopard ZZT", image: "", qty: 2 }] },
      { description: "", cells: [{ product: "Unique Magnet ZZT", image: "", qty: 3 }] },
    ] }] } }));
  cu.planograms.push(legacy?.id);
  await page.goto(`${BASE}/orders/new/planogram`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /ZZT Legacy Stand/ }).click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /^Next/ }).click();
  await page.waitForURL("**/orders/new/inventory", { timeout: 10000 });
  await page.waitForTimeout(1200);
  const body2 = await page.textContent("body");
  check(body2.includes("ZZTMG1") && !body2.includes("ZZTPB1"), "S6.6 legacy name-only planogram resolves to its dominant line");
  await page.close();

  // ─────────────── S7 · Orders, invoicing & stock deduction ───────────────
  console.log("\n== S7 · Orders, invoicing & stock ==");
  const conf = await J(await api.post(BASE + "/api/orders/confirm", { data: {
    planogram: { id: pgId, name: "ZZT Resolution Stand" },
    lineItems: [
      { code: "ZZT-MG", description: "Ambig Leopard ZZT", category: "", qtyOrdered: 4 },
      { code: "ZZT-MU", description: "Unique Magnet ZZT", category: "", qtyOrdered: 6 },
    ],
    componentRequirements: [{ code: "ZZTMG1", label: "Magnet comp", qtyRequired: 20, deducted: false }],
    client: { clientId: cl.id, name: cl.name }, notes: "ZZT test order",
  }}));
  cu.invoices.push(conf?.invoice?.id);
  check(conf?.order?.orderNumber && conf?.invoice?.invoiceNumber, "S7.1 confirm creates order + invoice together");

  const inv = await GET(`invoices/${conf.invoice.id}`);
  const line = inv?.lineItems?.[0];
  check(inv?.lineItems?.length === 1 && line?.description === "Magnets" && line?.qty === 10
    && Math.abs(line?.unitPrice - 2.5) < 0.001 && Math.abs(inv?.subtotal - 25) < 0.01
    && Math.abs(inv?.vatRate - 10) < 0.001 && Math.abs(inv?.total - 27.5) < 0.01,
    "S7.2 invoice bills by category at the client's price (10 × £2.50 + 10% VAT = £27.50)",
    JSON.stringify({ lines: inv?.lineItems, total: inv?.total }));

  const afterConfirm = (await GET("inventory")).find((i) => i.code === "ZZTMG1");
  check(afterConfirm?.qtyAvailable === 30, "S7.3 confirming the order deducts stock (50 − 20 = 30)", `got ${afterConfirm?.qtyAvailable}`);

  const orderBack = await GET(`orders/${conf.order.id}`);
  check(orderBack?.componentRequirements?.[0]?.deducted === true && orderBack?.lineItems?.length === 2,
    "S7.4 order stores product-level lines + deducted component requirements");

  // ─────────────── S8 · Partial invoices ───────────────
  console.log("\n== S8 · Partial invoices ==");
  const part = await api.post(`${BASE}/api/orders/${conf.order.id}/partial-invoice`, { data: { amount: 10 } });
  const partJ = await J(part);
  cu.invoices.push(partJ?.invoice?.id);
  const over = await api.post(`${BASE}/api/orders/${conf.order.id}/partial-invoice`, { data: { amount: 999 } });
  check([200, 201].includes(part.status()) && over.status() === 400,
    `S8.1 partial £10 accepted (${part.status()}), over-balance rejected (${over.status()})`);
  const partInv = partJ?.invoice?.id ? await GET(`invoices/${partJ.invoice.id}`) : null;
  check(partInv?.isPartial === true || partInv?.partial === true || (partInv?.paymentAmount ?? partInv?.amountDue) != null,
    "S8.2 partial invoice carries partial-payment fields", JSON.stringify(partInv)?.slice(0, 120));

  // ─────────────── S9 · Proforma invoices ───────────────
  console.log("\n== S9 · Proforma invoices ==");
  const pf = await J(await api.post(BASE + "/api/proforma-invoices", { data: {
    planogram: { id: pgId, name: "ZZT Resolution Stand" },
    client: { clientId: cl.id, name: "ZZT Pricing Client", invoiceAddress: "1 Test Street, Testville" }, orderSource: "Email",
    lineItems: [{ code: "ZZT-MG", description: "Ambig Leopard ZZT", qtyOrdered: 4 }],
  }}));
  cu.proformas.push(pf?.id ?? pf?.proforma?.id);
  const pfId = pf?.id ?? pf?.proforma?.id;
  check(!!pfId, "S9.1 proforma created from client + planogram", JSON.stringify(pf)?.slice(0, 120));
  const pfList = await GET("proforma-invoices");
  check((Array.isArray(pfList) ? pfList : pfList?.proformas ?? []).some((p) => (p.id ?? p._id) === pfId),
    "S9.2 proforma appears in its list");

  // ─────────────── S10 · Back orders ───────────────
  console.log("\n== S10 · Back orders ==");
  const bo = await J(await api.post(BASE + "/api/back-orders", { data: {
    deliveryDate: futureISO, client: { clientId: cl.id, name: cl.name },
    planogram: { id: pgId, name: "ZZT Resolution Stand" },
    lineItems: [{ code: "ZZT-MG", description: "Ambig Leopard ZZT", qtyOrdered: 2 }],
  }}));
  const boId = bo?.id ?? bo?.backOrder?.id;
  cu.backOrders.push(boId);
  check(!!boId, "S10.1 back order created with future delivery date", JSON.stringify(bo)?.slice(0, 120));
  const boPast = await api.post(BASE + "/api/back-orders", { data: {
    deliveryDate: "2020-01-01", client: { clientId: cl.id, name: cl.name }, lineItems: [{ description: "x", qtyOrdered: 1 }] } });
  check(boPast.status() === 400, `S10.2 past delivery date rejected (${boPast.status()})`);
  const deliver = await api.post(`${BASE}/api/back-orders/${boId}/deliver`);
  const deliverJ = await J(deliver);
  const boOrderInvoice = deliverJ?.invoice?.id;
  if (boOrderInvoice) cu.invoices.push(boOrderInvoice);
  check(deliver.status() === 200 || deliver.status() === 201,
    `S10.3 delivering a back order converts it (${deliver.status()})`, JSON.stringify(deliverJ)?.slice(0, 120));

  // ─────────────── S11 · Credit notes ───────────────
  console.log("\n== S11 · Credit notes ==");
  // Credit on its own client so auto-applied credit never skews the invoicing tests.
  const cl2 = await J(await api.post(BASE + "/api/clients", { data: { name: "ZZT Credit Client" } }));
  cu.clients.push(cl2?.id);
  const cn = await J(await api.post(BASE + "/api/credit-notes", { data: {
    clientId: cl2.id, currency: "GBP", amount: 15.5, reason: "return", date: todayISO, note: "ZZT credit" } }));
  const cnId = cn?.id ?? cn?.creditNote?.id;
  cu.creditNotes.push(cnId);
  check(!!cnId, "S11.1 credit note created (GBP £15.50, reason: return)", JSON.stringify(cn)?.slice(0, 120));
  const cnBadCur = await api.post(BASE + "/api/credit-notes", { data: { clientId: cl2.id, currency: "USD", amount: 5, reason: "return", date: todayISO } });
  const cnByManager = await manager.request.post(BASE + "/api/credit-notes", { data: { clientId: cl2.id, currency: "GBP", amount: 5, reason: "return", date: todayISO } });
  check(cnBadCur.status() === 400 && cnByManager.status() === 403,
    `S11.2 invalid currency rejected (${cnBadCur.status()}), manager blocked (${cnByManager.status()})`);
  const voided = await api.patch(`${BASE}/api/credit-notes/${cnId}`, { data: { action: "void" } });
  check(voided.status() === 200, `S11.3 unused credit note can be voided (${voided.status()}) — notes are void-only by design`);

  // ─────────────── S12 · Business costs & wastage ───────────────
  console.log("\n== S12 · Business costs & wastage ==");
  const cost = await J(await api.post(BASE + "/api/business-costs", { data: {
    date: todayISO, productService: "ZZT Packaging", supplier: { name: "ZZT Supplies Ltd" },
    quantity: 10, unitPrice: 1.2, currency: "GBP", paid: false } }));
  const costId = cost?.id ?? cost?.cost?.id;
  cu.costs.push(costId);
  check(!!costId, "S12.1 business cost recorded (10 × £1.20)", JSON.stringify(cost)?.slice(0, 120));
  const badCost = await api.post(BASE + "/api/business-costs", { data: { date: "nope", productService: "", supplier: {} } });
  check(badCost.status() === 400, `S12.2 invalid business cost rejected (${badCost.status()})`);

  const emp = await J(await api.post(BASE + "/api/employees", { data: { name: "ZZT Staffer" } }));
  cu.employees.push(emp?.id);
  const magGroup = (await GET("product-groups")).find((g) => g.name === "Magnets");
  const waste = await J(await api.post(BASE + "/api/wastage", { data: {
    date: todayISO, staffId: emp.id, clientId: cl.id, orderNumber: conf.order.orderNumber,
    productGroupId: magGroup?.id, wasteQuantity: 3, note: "ZZT broken in transit",
    costItems: [{ description: "Broken magnets", amount: 4.5 }], currency: "GBP" } }));
  const wasteId = waste?.id ?? waste?.entry?.id;
  cu.wastage.push(wasteId);
  check(!!wasteId, "S12.3 wastage logged against staff/client/order/line", JSON.stringify(waste)?.slice(0, 140));
  const badWaste = await api.post(BASE + "/api/wastage", { data: { date: todayISO, staffId: emp.id, clientId: cl.id, orderNumber: conf.order.orderNumber, productGroupId: magGroup?.id, wasteQuantity: -2, costItems: [{ description: "x", amount: 1 }], currency: "GBP" } });
  check(badWaste.status() === 400, `S12.4 negative waste quantity rejected (${badWaste.status()})`);

  // ─────────────── S13 · Designs & River ───────────────
  console.log("\n== S13 · Design Tracker & River ==");
  const dcat = await J(await api.post(BASE + "/api/design-categories", { data: { name: "ZZT Design Cat" } }));
  cu.designCats.push(dcat?.id);
  const design = await J(await api.post(BASE + "/api/designs", { data: { name: "ZZT New Charm", stage: "New concept idea", category: "ZZT Design Cat" } }));
  cu.designs.push(design?.id);
  check(!!design?.id && design?.stage === "New concept idea", "S13.1 design created at stage 1");

  await api.patch(`${BASE}/api/designs/${design.id}`, { data: { stage: "Research" } });
  const revNoNote = await api.patch(`${BASE}/api/designs/${design.id}`, { data: { stage: "New concept idea" } });
  check(revNoNote.status() === 400, `S13.2 stage revert without a note rejected (${revNoNote.status()})`);
  const revOk = await api.patch(`${BASE}/api/designs/${design.id}`, { data: { stage: "New concept idea", stageNote: "client changed brief" } });
  const dBack = await GET(`designs/${design.id}`).catch(() => null) ?? (await GET("designs")).find?.((d) => d.id === design.id);
  const hist = dBack?.stageHistory ?? [];
  check(revOk.status() === 200 && hist.length >= 2 && hist.some((h) => h.revert && h.note),
    "S13.3 revert with note recorded in stage history", JSON.stringify(hist)?.slice(0, 120));
  await api.patch(`${BASE}/api/designs/${design.id}`, { data: { stage: "Sample" } });
  const dFinal = (await GET("designs")).find?.((d) => d.id === design.id);
  check(dFinal?.completed === true, "S13.4 final stage (Sample) marks the design completed (→ River)");

  const rv = await J(await api.post(BASE + "/api/river", { data: {
    orderNumber: "ZZT-RV1", date: todayISO, product: "ZZT River Comp", description: "ZZT River Comp",
    quantity: 10, shipmentMethod: "Air" } }));
  cu.river.push(rv?.id);
  check(!!rv?.id, "S13.5 river order created");
  await api.post(`${BASE}/api/river/${rv.id}/receive`, { data: { qty: 4 } });
  let rvComp = (await GET("inventory")).find((i) => /ZZT River Comp/i.test(i.description ?? ""));
  check(rvComp?.qtyAvailable === 4, "S13.6 partial receive adds 4 into inventory", `got ${rvComp?.qtyAvailable}`);
  if (rvComp?.id) cu.inventory.push(rvComp.id);
  await api.post(`${BASE}/api/river/${rv.id}/receive`, { data: { qty: 6 } });
  rvComp = (await GET("inventory")).find((i) => /ZZT River Comp/i.test(i.description ?? ""));
  check(rvComp?.qtyAvailable === 10, "S13.7 second receive tops the same item up to 10");

  // ─────────────── S14 · Tasks, whiteboard, agents, shifts ───────────────
  console.log("\n== S14 · Tasks, whiteboard, agents, employees & shifts ==");
  const task = await J(await api.post(BASE + "/api/tasks", { data: {
    date: todayISO, employeeName: "ZZT Staffer", clientId: cl.id, taskName: "ZZT pack order", note: "ZZT note", priority: "high" } }));
  cu.tasks.push(task?.id);
  check(task?.priority === "high" && task?.note === "ZZT note", "S14.1 task created with note + priority");
  await api.patch(`${BASE}/api/tasks/${task.id}`, { data: { status: "complete", note: "ZZT done" } });
  const tBack = (await GET("tasks")).find?.((t) => t.id === task.id) ?? (await GET(`tasks?date=${todayISO}`)).find?.((t) => t.id === task.id);
  check(tBack?.status === "complete" && tBack?.note === "ZZT done", "S14.2 task completion + note edit persist");
  const badTask = await api.post(BASE + "/api/tasks", { data: { date: todayISO, employeeName: "x", clientId: "nope", taskName: "x" } });
  check(badTask.status() === 400, `S14.3 task with unknown client rejected (${badTask.status()})`);

  const wb = await J(await api.post(BASE + "/api/whiteboard", { data: { customerName: "ZZT Whiteboard Co", orderDetails: "10 magnets" } }));
  cu.whiteboard.push(wb?.id);
  check(!!wb?.id, "S14.4 whiteboard entry created");

  const ag = await J(await api.post(BASE + "/api/agents", { data: { name: "ZZT Agent", city: "Testville", email: "zzt@agent.local" } }));
  cu.agents.push(ag?.id);
  check(!!ag?.id, "S14.5 agent created");

  const shift = await J(await api.post(BASE + "/api/shifts", { data: {
    employeeId: emp.id, date: todayISO, startTime: "09:00", finishTime: "17:00", lunchMinutes: 30 } }));
  cu.shifts.push(shift?.id);
  check(!!shift?.id, "S14.6 shift created for the employee", JSON.stringify(shift)?.slice(0, 100));

  // ─────────────── S15 · Search, dashboard & history ───────────────
  console.log("\n== S15 · Search, dashboard & history ==");
  const idx = await GET("search-index");
  check(["clients", "products", "orders", "invoices", "planograms"].every((k) => Array.isArray(idx?.[k]))
    && idx.clients.some((c) => c.name === "ZZT Pricing Client"),
    "S15.1 search index holds all five datasets incl. new records");
  const dash = await GET("dashboard/summary");
  check(dash && typeof dash === "object", "S15.2 dashboard summary responds");
  const histArr = await GET("history");
  const hList = Array.isArray(histArr) ? histArr : histArr?.activities ?? [];
  check(JSON.stringify(hList.slice(0, 120)).includes("ZZT"), "S15.3 history recorded this run's activity");

  // ─────────────── S16 · Deletion & stock restore ───────────────
  console.log("\n== S16 · Deletion cascade & stock restore ==");
  const delInv = await J(await api.delete(`${BASE}/api/invoices/${conf.invoice.id}`));
  const orderGone = (await api.get(`${BASE}/api/orders/${conf.order.id}`)).status();
  check(delInv?.orderDeleted === true && orderGone === 404, "S16.1 invoice delete cascades to order + partials");
  cu.invoices.length = 0; // cascade removed them (back-order invoice handled below if separate)
  if (boOrderInvoice) cu.invoices.push(boOrderInvoice);
  const restored = (await GET("inventory")).find((i) => i.code === "ZZTMG1");
  check(restored?.qtyAvailable === 50, "S16.2 deleting the order restores its deducted stock (30 + 20 = 50)", `got ${restored?.qtyAvailable}`);
  const wbLeft = (await GET("whiteboard"));
  const wbOrphans = (Array.isArray(wbLeft) ? wbLeft : []).filter((w) => w.orderNumber === conf.order.orderNumber);
  check(wbOrphans.length === 0, "S16.3 deleting the order removes its auto-created whiteboard entry");

  await manager.close();
} finally {
  console.log("\n-- cleanup --");
  for (const id of cu.invoices.filter(Boolean)) await api.delete(`${BASE}/api/invoices/${id}`).catch(() => {});
  for (const id of cu.backOrders.filter(Boolean)) await api.delete(`${BASE}/api/back-orders/${id}`).catch(() => {});
  for (const id of cu.proformas.filter(Boolean)) await api.delete(`${BASE}/api/proforma-invoices/${id}`).catch(() => {});
  for (const id of cu.creditNotes.filter(Boolean)) await api.patch(`${BASE}/api/credit-notes/${id}`, { data: { action: "void" } }).catch(() => {}); // void-only by design
  for (const id of cu.costs.filter(Boolean)) await api.delete(`${BASE}/api/business-costs/${id}`).catch(() => {});
  for (const id of cu.wastage.filter(Boolean)) await api.delete(`${BASE}/api/wastage/${id}`).catch(() => {});
  for (const id of cu.river.filter(Boolean)) await api.delete(`${BASE}/api/river/${id}`).catch(() => {});
  for (const id of cu.designs.filter(Boolean)) await api.delete(`${BASE}/api/designs/${id}`).catch(() => {});
  for (const id of cu.designCats.filter(Boolean)) await api.delete(`${BASE}/api/design-categories/${id}`).catch(() => {});
  for (const id of cu.tasks.filter(Boolean)) await api.delete(`${BASE}/api/tasks/${id}`).catch(() => {});
  for (const id of cu.whiteboard.filter(Boolean)) await api.delete(`${BASE}/api/whiteboard/${id}`).catch(() => {});
  for (const id of cu.agents.filter(Boolean)) await api.delete(`${BASE}/api/agents/${id}`).catch(() => {});
  for (const id of cu.shifts.filter(Boolean)) await api.delete(`${BASE}/api/shifts/${id}`).catch(() => {});
  for (const id of cu.employees.filter(Boolean)) await api.delete(`${BASE}/api/employees/${id}`).catch(() => {});
  for (const id of cu.planograms.filter(Boolean)) await api.delete(`${BASE}/api/planograms/${id}`).catch(() => {});
  for (const id of cu.products.filter(Boolean)) await api.delete(`${BASE}/api/products/${id}`).catch(() => {});
  for (const id of cu.inventory.filter(Boolean)) await api.delete(`${BASE}/api/inventory/${id}`).catch(() => {});
  for (const id of cu.groups.filter(Boolean)) await api.delete(`${BASE}/api/product-groups/${id}`).catch(() => {});
  for (const id of cu.clients.filter(Boolean)) await api.delete(`${BASE}/api/clients/${id}`).catch(() => {});
  for (const id of cu.users.filter(Boolean)) await api.delete(`${BASE}/api/users/${id}`).catch(() => {});
  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  await browser.close();
}
