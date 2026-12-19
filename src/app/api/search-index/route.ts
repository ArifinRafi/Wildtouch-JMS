import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Client } from "@/lib/models/Client";
import { Product } from "@/lib/models/Product";
import { Order } from "@/lib/models/Order";
import { Invoice } from "@/lib/models/Invoice";
import { Planogram } from "@/lib/models/Planogram";

// Compact dataset for the header global search: one request, one DB
// connection, and only the few fields the search box actually matches on —
// instead of five full-document list endpoints.
export async function GET() {
  await connectDB();

  const [clients, products, orders, invoices, planograms] = await Promise.all([
    Client.find({}, { name: 1, city: 1, email: 1 }).lean(),
    Product.find({}, { name: 1, code: 1, group: 1 }).lean(),
    Order.find({}, { orderNumber: 1, "client.name": 1 }).sort({ createdAt: -1 }).limit(1000).lean(),
    Invoice.find({}, { invoiceNumber: 1, orderNumber: 1, "client.name": 1 }).sort({ createdAt: -1 }).limit(1000).lean(),
    Planogram.find({}, { name: 1 }).lean(),
  ]);

  const id = (d: { _id: unknown }) => String(d._id);

  return NextResponse.json({
    clients: clients.map((c) => ({ id: id(c), name: c.name ?? "", city: c.city ?? "", email: c.email ?? "" })),
    products: products.map((p) => ({ id: id(p), name: p.name ?? "", code: p.code ?? "", group: p.group ?? "" })),
    orders: orders.map((o) => ({ id: id(o), orderNumber: o.orderNumber ?? "", client: { name: o.client?.name ?? "" } })),
    invoices: invoices.map((v) => ({
      id: id(v),
      invoiceNumber: v.invoiceNumber ?? "",
      orderNumber: v.orderNumber ?? "",
      client: { name: v.client?.name ?? "" },
    })),
    planograms: planograms.map((pg) => ({ id: id(pg), name: pg.name ?? "" })),
  });
}
