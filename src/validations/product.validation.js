
const { z } = require("zod");

const idParam = z.object({
  id: z.string().min(1),
});

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const createProductBody = z.object({
  categoryId: z.string().min(1),
  name: z.string().trim().min(2).max(200),
  slug: slug.optional(),
  description: z.string().trim().max(5000).optional(),
  sellerNote: z.string().trim().max(1000).nullable().optional(),
  brand: z.string().trim().max(100).optional(),
  isResellable: z.boolean().default(true),
});

const updateProductBody = z
  .object({
    categoryId: z.string().min(1),
    name: z.string().trim().min(2).max(200),
    slug,
    description: z.string().trim().max(5000),
    sellerNote: z.string().trim().max(1000).nullable(),
    brand: z.string().trim().max(100),
    status: z.enum(["ACTIVE", "DRAFT", "ARCHIVED"]),
    isResellable: z.boolean(),
  })
  .partial()
  .refine(
    (o) => Object.keys(o).length > 0,
    "No fields to update"
  );

const listProductsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().min(1).optional(),
  brand: z.string().trim().max(100).optional(),
});

// Query for GET /products/admin/all (ADMIN only).
// Example: /products/admin/all?page=1&limit=10&status=DRAFT&q=shirt
const adminListProductsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).optional(),
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().min(1).optional(),
});


module.exports = {
  idParam,
  createProductBody,
  updateProductBody,
  listProductsQuery,
  adminListProductsQuery,
};