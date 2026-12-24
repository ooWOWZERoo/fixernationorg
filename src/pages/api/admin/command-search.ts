import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { cleanQuery, isSearchableQuery, type RecordPick } from "@/lib/command-search";

const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];
const PER_TYPE = 4;
const TOTAL = 20;
const MAX_QUERY_LENGTH = 80;

type Mode = { contains: string; mode: "insensitive" };

// Every word the admin typed must appear in at least one of the fields.
function allWords(tokens: string[], fields: string[]) {
  return {
    AND: tokens.map((t) => ({
      OR: fields.map((f) => ({ [f]: { contains: t, mode: "insensitive" } as Mode })),
    })),
  };
}

function words(status: string) {
  const s = status.toLowerCase().replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const session = await getServerSession(req, res, authOptions);
  if (!session?.user || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const raw = typeof req.query.q === "string" ? req.query.q : "";
  const q = cleanQuery(raw).slice(0, MAX_QUERY_LENGTH);
  if (!isSearchableQuery(q)) return res.status(200).json({ results: [] });
  const tokens = q.split(" ").slice(0, 4);

  try {
    // Only the few columns needed to label a result are selected.
    const [users, contacts, products, applications, campaigns, posts, sellers] = await Promise.all([
      db.user.findMany({
        where: allWords(tokens, ["name", "email", "username"]),
        select: { id: true, name: true, email: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
      db.contact.findMany({
        where: allWords(tokens, ["email", "firstName", "lastName", "company"]),
        select: { id: true, email: true, firstName: true, lastName: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
      db.product.findMany({
        where: allWords(tokens, ["name", "slug"]),
        select: { id: true, name: true, type: true },
        orderBy: { sortOrder: "asc" },
        take: PER_TYPE,
      }),
      db.userApplication.findMany({
        where: allWords(tokens, ["name", "email", "businessName"]),
        select: { id: true, name: true, email: true, type: true, status: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
      db.campaign.findMany({
        where: allWords(tokens, ["name", "subject"]),
        select: { id: true, name: true, status: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
      db.blogPost.findMany({
        where: allWords(tokens, ["title", "slug"]),
        select: { id: true, title: true, publishedAt: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
      db.seller.findMany({
        where: allWords(tokens, ["displayName", "slug"]),
        select: { id: true, displayName: true, slug: true, status: true },
        orderBy: { createdAt: "desc" },
        take: PER_TYPE,
      }),
    ]);

    const results: RecordPick[] = [
      ...users.map((u) => ({
        type: "User",
        id: u.id,
        title: u.name || u.email,
        subtitle: u.name ? u.email : "",
        // There is no single-user admin page, so this opens the user list.
        href: "/admin/users",
      })),
      ...contacts.map((c) => {
        const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
        return {
          type: "Contact",
          id: c.id,
          title: name || c.email,
          subtitle: name ? c.email : "",
          href: `/admin/contacts/${c.id}`,
        };
      }),
      ...applications.map((a) => ({
        type: "Application",
        id: a.id,
        title: a.name || a.email,
        subtitle: `${words(a.type)}, ${words(a.status)}`,
        href: `/admin/applications/${a.id}`,
      })),
      ...products.map((p) => ({
        type: "Product",
        id: p.id,
        title: p.name,
        subtitle: words(p.type),
        href: `/admin/products/${p.id}`,
      })),
      ...campaigns.map((c) => ({
        type: "Campaign",
        id: c.id,
        title: c.name,
        subtitle: words(c.status),
        href: `/admin/campaigns/${c.id}`,
      })),
      ...posts.map((p) => ({
        type: "Blog post",
        id: p.id,
        title: p.title,
        subtitle: p.publishedAt ? "Published" : "Draft",
        href: `/admin/blog/${p.id}`,
      })),
      ...sellers.map((s) => ({
        type: "Seller",
        id: s.id,
        title: s.displayName,
        subtitle: `${words(s.status)}, /${s.slug}`,
        href: `/admin/market/sellers/${s.id}`,
      })),
    ].slice(0, TOTAL);

    return res.status(200).json({ results });
  } catch {
    // Never log the query or the error object: both can carry personal data.
    console.error("[admin/command-search] lookup failed");
    return res.status(500).json({ error: "Search failed" });
  }
}
