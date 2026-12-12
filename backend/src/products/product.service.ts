import { addBranchStock } from "../branches/branch-stock.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { unitStockFor } from "../units/units.service.js";
import { alcoholIds } from "../liquor/liquor.service.js";
import { serviceIds } from "../beauty/beauty.service.js";

export async function getBusinessProducts(businessId: string) {
  const products = await prisma.product.findMany({
    where: {
      businessId: BigInt(businessId),
      isActive: true,
    },
    include: { category: { select: { publicId: true, name: true } } },
    orderBy: {
      createdAt: "desc",
    },
  });

  // A selling unit (half bag, per kilo) shows how many units its parent's stock covers, so the till checks the real amount.
  const unitStock = await unitStockFor(BigInt(businessId));
  const alcohol = await alcoholIds(BigInt(businessId));
  const services = await serviceIds(BigInt(businessId));
  return products.map((product) => ({
    ...(alcohol.has(product.id) && { isAlcohol: true }),
    ...(services.has(product.id) && { isService: true }),
    ...(unitStock.has(product.id) && { unitOf: unitStock.get(product.id)!.parentId, unitFactor: unitStock.get(product.id)!.factor }),
    id: product.publicId,
    name: product.name,
    sku: product.sku,
    barcode: product.barcode,
    description: product.description,
    sellingPrice: product.sellingPrice,
    costPrice: product.costPrice,
    stockQuantity: unitStock.has(product.id) ? unitStock.get(product.id)!.available : product.stockQuantity,
    minimumStock: product.minimumStock,
    unitOfMeasure: product.unitOfMeasure,
    taxClass: product.taxClass,
    categoryId: product.category?.publicId ?? null,
    categoryName: product.category?.name ?? null,
    isActive: product.isActive,
    tracksStock: product.tracksStock,
    isAvailable: product.isAvailable,
  }));
}

export async function createBusinessProduct(
  businessId: string,
  branchId: bigint,
  data: {
    name: string;
    sku?: string;
    barcode?: string;
    description?: string;
    costPrice: number;
    sellingPrice: number;
    stockQuantity?: number;
    minimumStock?: number;
    unitOfMeasure?: string;
    taxClass?: string;
    categoryId?: bigint | null;
    tracksStock?: boolean;
    isAvailable?: boolean;
  }
) {
  const openingStock = data.stockQuantity ?? 0;

  return prisma.$transaction(async (tx) => {
    const product = await tx.product.create({
      data: {
        businessId: BigInt(businessId),
        name: data.name.trim(),
        sku: data.sku?.trim() || null,
        barcode: data.barcode?.trim() || null,
        description: data.description?.trim() || null,
        costPrice: data.costPrice,
        sellingPrice: data.sellingPrice,
        stockQuantity: 0, // opening stock is added to the branch below
        minimumStock: data.minimumStock ?? 0,
        unitOfMeasure: data.unitOfMeasure || "piece",
        taxClass: data.taxClass || "standard",
        categoryId: data.categoryId ?? null,
        isActive: true,
        ...(data.tracksStock !== undefined && { tracksStock: data.tracksStock }),
        ...(data.isAvailable !== undefined && { isAvailable: data.isAvailable }),
      },
    });

    if (openingStock > 0 && product.tracksStock) {
      await addBranchStock(tx, BigInt(businessId), branchId, product.id, String(openingStock));
      await tx.inventoryMovement.create({
        data: {
          businessId: BigInt(businessId),
          branchId,
          productId: product.id,
          type: "IN",
          quantity: openingStock,
          reference: "OPENING-STOCK",
          notes: "Initial stock recorded when product was created",
        },
      });
    }

    const stocked = await tx.product.findUniqueOrThrow({ where: { id: product.id }, include: { category: { select: { publicId: true } } } });
    return {
      id: product.publicId,
      name: product.name,
      sku: product.sku,
      barcode: product.barcode,
      description: product.description,
      costPrice: product.costPrice,
      sellingPrice: product.sellingPrice,
      stockQuantity: stocked.stockQuantity,
      minimumStock: product.minimumStock,
      unitOfMeasure: product.unitOfMeasure,
      taxClass: product.taxClass,
      categoryId: stocked.category?.publicId ?? null,
      isActive: product.isActive,
      tracksStock: product.tracksStock,
      isAvailable: product.isAvailable,
    };
  });
}

export async function updateBusinessProduct(
  businessId: string,
  productId: string,
  data: {
    name?: string;
    sku?: string | null;
    barcode?: string | null;
    description?: string;
    costPrice?: number;
    sellingPrice?: number;
    minimumStock?: number;
    unitOfMeasure?: string;
    taxClass?: string;
    categoryId?: bigint | null;
    isAvailable?: boolean;
    tracksStock?: boolean;
  }
) {
  const product = await prisma.product.findFirst({
    where: {
      publicId: requirePublicId(productId, "A valid product ID is required"),
      businessId: BigInt(businessId),
      isActive: true,
    },
  });

  if (!product) {
    throw new Error("Product not found");
  }

  // Switching stock tracking after the item has been sold would leave stock figures that do not match history.
  if (data.tracksStock !== undefined && data.tracksStock !== product.tracksStock) {
    const sold = await prisma.saleItem.count({ where: { productId: product.id } });
    if (sold > 0) throw new AppError(409, "Stock tracking can't be changed once the item has been sold. Add a new item instead.");
    if (!data.tracksStock && Number(product.stockQuantity) > 0) throw new AppError(409, "Take the remaining stock out first (stock adjustment), then switch off stock tracking.");
  }

  const updatedProduct = await prisma.product.update({
    where: {
      id: product.id,
    },
    data,
    include: { category: { select: { publicId: true } } },
  });

  return {
    id: updatedProduct.publicId,
    name: updatedProduct.name,
    sku: updatedProduct.sku,
    barcode: updatedProduct.barcode,
    description: updatedProduct.description,
    costPrice: updatedProduct.costPrice,
    sellingPrice: updatedProduct.sellingPrice,
    stockQuantity: updatedProduct.stockQuantity,
    minimumStock: updatedProduct.minimumStock,
    unitOfMeasure: updatedProduct.unitOfMeasure,
    taxClass: updatedProduct.taxClass,
    categoryId: updatedProduct.category?.publicId ?? null,
    isActive: updatedProduct.isActive,
    tracksStock: updatedProduct.tracksStock,
    isAvailable: updatedProduct.isAvailable,
  };
}

export async function deleteBusinessProduct(
  businessId: string,
  productId: string
) {
  const product = await prisma.product.findFirst({
    where: {
      publicId: requirePublicId(productId, "A valid product ID is required"),
      businessId: BigInt(businessId),
      isActive: true,
    },
  });

  if (!product) {
    throw new Error("Product not found");
  }

  const deletedProduct = await prisma.product.update({
    where: {
      id: product.id,
    },
    data: {
      isActive: false,
    },
  });

  return {
    id: deletedProduct.publicId,
    name: deletedProduct.name,
    isActive: deletedProduct.isActive,
  };
}


/** EAN-13 check digit for the first 12 digits. */
const eanCheck = (d12: string) => {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
};

/**
 * Gives each chosen product that has no barcode its own in-store EAN-13 (starts with 20, the range reserved for shop use,
 * so it can never clash with a manufacturer's code). Products that already have a barcode are left alone.
 */
export async function assignBarcodes(businessId: string, publicIds: unknown) {
  if (!Array.isArray(publicIds) || publicIds.length === 0 || publicIds.length > 500) throw new AppError(400, "Choose between 1 and 500 products");
  const ids = publicIds.map((id) => requirePublicId(String(id), "A valid product ID is required"));
  const biz = BigInt(businessId);
  const rows = await prisma.product.findMany({ where: { publicId: { in: ids }, businessId: biz, isActive: true, barcode: null }, select: { id: true, publicId: true } });
  const out: { id: string; barcode: string }[] = [];
  for (const r of rows) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const d12 = "20" + String(Math.floor(Math.random() * 1e10)).padStart(10, "0");
      const code = d12 + eanCheck(d12);
      try {
        const n = await prisma.$executeRaw`update products set barcode = ${code}, updated_at = now() where id = ${r.id} and business_id = ${biz} and barcode is null`;
        if (n) out.push({ id: r.publicId, barcode: code });
        break;
      } catch (e) {
        if ((e as { code?: string }).code !== "P2010" && (e as { code?: string }).code !== "P2002") throw e; // a clash with another code: try a new number
      }
    }
  }
  return { assigned: out, skipped: ids.length - out.length };
}
