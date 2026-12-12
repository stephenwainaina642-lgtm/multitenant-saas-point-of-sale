import type { NextFunction } from "express";
import type { Response } from "express";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { AppError } from "../lib/errors.js";
import prisma from "../lib/prisma.js";
import { signDocument } from "../etims/signing.js";
import { restoreBatches } from "../pharmacy/pharmacy.js";
import { editBusinessSale, voidBusinessSale } from "./sale-adjustments.service.js";
import {
  getBusinessSales,
  getBusinessSaleById,
  createBusinessSale,
  previewBusinessSale,
} from "./sale.service.js";

export async function getSalesController(
  req: BusinessRequest,
  res: Response
) {
  try {
    if (!req.businessId) {
      return res.status(400).json({
        success: false,
        message: "Business context is required",
      });
    }

    const sales = await getBusinessSales(
      req.businessId.toString(),
      req.user!.userId,
      req.permissions?.has("sales.view_all") ?? false
    );

    return res.status(200).json({
      success: true,
      message: "Sales retrieved successfully",
      data: sales,
    });
  } catch (error) {
    console.error("Get sales error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve sales",
    });
  }
}

export async function getSaleByIdController(
  req: BusinessRequest,
  res: Response
) {
  try {
    if (!req.businessId) {
      return res.status(400).json({
        success: false,
        message: "Business context is required",
      });
    }

    const { id } = req.params;

    if (!id || Array.isArray(id)) {
      return res.status(400).json({
        success: false,
        message: "Sale ID is required",
      });
    }

    const sale = await getBusinessSaleById(
      req.businessId.toString(),
      id,
      req.user!.userId,
      req.permissions?.has("sales.view_all") ?? false
    );

    return res.status(200).json({
      success: true,
      message: "Sale retrieved successfully",
      data: sale,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    console.error("Get sale error:", error);

    if (
      error instanceof Error &&
      error.message === "Sale not found"
    ) {
      return res.status(404).json({
        success: false,
        message: "Sale not found",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve sale",
    });
  }
}

export async function createSaleController(
  req: BusinessRequest,
  res: Response
) {
  try {
    if (!req.businessId) {
      return res.status(400).json({
        success: false,
        message: "Business context is required",
      });
    }

    const {
      customerId,
      discount,
      tax,
      amountPaid,
      paymentMethod,
      paymentReference,
      mpesaPaymentRequestId,
      pesapalPaymentRequestId,
      offlineSoldAt,
      redeemPoints,
      ageConfirmed,
      empties,
      siteId,
      stylistId,
      tip,
      layby,
      laybyDueDate,
      channel,
      notes,
      dispensing,
      shaCover,
      items,
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "At least one sale item is required",
      });
    }

    const sale = await createBusinessSale(
      req.businessId.toString(),
      req.user!.userId,
      {
        ...(customerId !== undefined &&
          customerId !== null &&
          customerId !== "" && {
            customerId: String(customerId),
          }),

        ...(discount !== undefined && {
          discount: Number(discount),
        }),

        ...(tax !== undefined && {
          tax: Number(tax),
        }),

        ...(amountPaid !== undefined && {
          amountPaid: Number(amountPaid),
        }),

        ...(paymentMethod !== undefined && {
          paymentMethod: String(paymentMethod),
        }),

        ...(paymentReference !== undefined && {
          paymentReference: String(paymentReference),
        }),

        ...(mpesaPaymentRequestId !== undefined && mpesaPaymentRequestId !== null && {
          mpesaPaymentRequestId: String(mpesaPaymentRequestId),
        }),

        ...(pesapalPaymentRequestId !== undefined && pesapalPaymentRequestId !== null && {
          pesapalPaymentRequestId: String(pesapalPaymentRequestId),
        }),

        ...(offlineSoldAt !== undefined && offlineSoldAt !== null && { offlineSoldAt: parseOfflineSoldAt(offlineSoldAt) }),

        ...(redeemPoints !== undefined && redeemPoints !== null && { redeemPoints }),
        ...(layby === true && { layby: true }),
        ...(laybyDueDate !== undefined && laybyDueDate !== null && laybyDueDate !== "" && { laybyDueDate: String(laybyDueDate) }),

        ...(channel !== undefined && channel !== null && {
          channel: String(channel),
        }),

        ...(notes !== undefined && {
          notes: String(notes),
        }),

        items: items.map((item: {
          productId: string | number;
          quantity: string | number;
          unitPrice: string | number;
          discount?: string | number;
          tax?: string | number;
        }) => ({
          productId: String(item.productId),
          quantity: Number(item.quantity),
          unitPrice: Number(item.unitPrice),

          ...(item.discount !== undefined && {
            discount: Number(item.discount),
          }),

          ...(item.tax !== undefined && {
            tax: Number(item.tax),
          }),
        })),
      },
      {
        branchId: req.branchId,
        ...(typeof siteId === "string" && siteId !== "" && { siteId }),
        ...(typeof stylistId === "string" && stylistId !== "" && { stylist: { id: stylistId, tip } }),
        ...(Array.isArray(empties) && empties.length > 0 && { empties }),
        liquor: { ageConfirmed: ageConfirmed === true, canOverrideHours: req.permissions?.has("liquor.override_hours") ?? false },
        // A sale made offline has already happened, so the floor cannot be applied when it syncs.
        ...(!req.permissions?.has("sales.below_margin") && (offlineSoldAt === undefined || offlineSoldAt === null) && { enforceMargin: true }),
        ...(dispensing && typeof dispensing === "object" && { dispensing }),
        ...(shaCover !== undefined && shaCover !== null && Number(shaCover) > 0 && { shaCover: Number(shaCover) }),
        idempotencyKey: Array.isArray(req.headers["idempotency-key"])
          ? undefined
          : req.headers["idempotency-key"],
      }
    );

    return res.status(201).json({
      success: true,
      message: "Sale created successfully",
      data: sale,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }

    console.error("Create sale error:", error);

    if (
      error instanceof Error &&
      error.message === "Customer not found"
    ) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    if (
      error instanceof Error &&
      error.message.startsWith("Product not found:")
    ) {
      return res.status(404).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      error.message.startsWith("Insufficient stock for product:")
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      error.message.startsWith("Sale price does not match the saved selling price for:")
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      [
        "At least one sale item is required",
        "Quantity must be greater than zero",
        "Quantity must be a whole number",
        "Unit price cannot be negative",
        "Discount cannot be negative",
        "Tax cannot be negative",
        "Sale discount cannot be negative",
        "Sale tax cannot be negative",
        "Amount paid cannot be negative",
        "Payment method is required when an initial payment is made",
        "Sale total cannot be negative",
        "Amount paid cannot exceed sale total",
        "Item total cannot be negative",
        "Insufficient stock",
      ].includes(error.message)
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create sale",
    });
  }
}

export async function editSaleController(req: BusinessRequest, res: Response, next: NextFunction) {
  try {
    const { customerId, discount, tax, notes, items } = req.body ?? {};

    if (!Array.isArray(items)) {
      return res.status(400).json({ success: false, message: "Sale items are required" });
    }

    const sale = await editBusinessSale(
      req.businessId!.toString(),
      String(req.params.id),
      {
        items: items.map((item: Record<string, unknown>) => ({
          productId: String(item.productId),
          quantity: Number(item.quantity),
          unitPrice: Number(item.unitPrice),
          ...(item.discount !== undefined && { discount: Number(item.discount) }),
          ...(item.tax !== undefined && { tax: Number(item.tax) }),
        })),
        ...(customerId !== undefined && { customerId: customerId === "" ? null : customerId }),
        ...(discount !== undefined && { discount: Number(discount) }),
        ...(tax !== undefined && { tax: Number(tax) }),
        ...(notes !== undefined && { notes: notes === null ? null : String(notes) }),
      },
      {
        userId: req.user!.userId,
        onlyOwnSales: !req.permissions?.has("sales.view_all"),
      }
    );

    return res.json({ success: true, message: "Sale updated successfully", data: sale });
  } catch (error) {
    return next(error);
  }
}

export async function voidSaleController(req: BusinessRequest, res: Response, next: NextFunction) {
  try {
    const result = await voidBusinessSale(
      req.businessId!.toString(),
      String(req.params.id),
      req.body ?? {},
      {
        userId: req.user!.userId,
        onlyOwnSales: !req.permissions?.has("sales.view_all"),
      }
    );

    await restoreBatches(req.businessId!, String(req.params.id));
    // The credit note that cancels the receipt also goes to KRA (only when eTIMS is on and the sale had been sent).
    const [row] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${String(req.params.id)}::uuid and business_id = ${req.businessId!}`.catch(() => []);
    const etims = row ? await signDocument(req.businessId!, row.id, "NC") : null;
    return res.json({ success: true, message: "Sale voided", data: { ...result, etims: etims && etims.status !== "off" ? etims : null } });
  } catch (error) {
    return next(error);
  }
}

export async function previewSaleController(req: BusinessRequest, res: Response, next: NextFunction) {
  try {
    if (!req.businessId) throw new AppError(400, "Business context is required");
    const { items, discount, tax } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) throw new AppError(400, "At least one sale item is required");
    const data = await previewBusinessSale(req.businessId, { items, discount, tax });
    res.status(200).json({ success: true, message: "Sale preview", data });
  } catch (error) {
    next(error);
  }
}

/** The till's claim of when an offline sale happened: a real time, not in the future, not older than 14 days. */
function parseOfflineSoldAt(raw: unknown): Date {
  const t = new Date(String(raw));
  const now = Date.now();
  if (Number.isNaN(t.getTime()) || t.getTime() > now + 5 * 60_000 || t.getTime() < now - 14 * 86400_000) {
    throw new AppError(400, "offlineSoldAt must be a recent time (within the last 14 days)");
  }
  return t;
}
